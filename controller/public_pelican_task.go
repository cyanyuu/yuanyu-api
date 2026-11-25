package controller

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const publicPelicanTaskType = "public_pelican"

type publicPelicanTaskPayload struct {
	PublicID string `json:"request_id"`
	UserID   int    `json:"user_id"`
	Model    string `json:"model"`
	Group    string `json:"group"`
}

// SubmitPublicPelicanTest persists the receipt and queue entry atomically.
// One active queue entry per user bounds paid work, including across nodes.
func SubmitPublicPelicanTest(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if c.GetInt("id") <= 0 || c.GetBool("use_access_token") {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8192)
	var request struct {
		ID      string `json:"request_id"`
		Consent bool   `json:"publish_result"`
		Model   string `json:"model"`
		Group   string `json:"group"`
	}
	if c.ShouldBindJSON(&request) != nil || !request.Consent || strings.TrimSpace(request.Model) == "" || len(request.Model) > 191 || len(request.Group) > 64 {
		common.ApiErrorMsg(c, "Confirm public sharing and select a text model")
		return
	}
	id, err := uuid.Parse(request.ID)
	if err != nil || id.Version() != 4 {
		common.ApiErrorMsg(c, "Invalid public test request ID")
		return
	}
	user, err := model.GetUserById(c.GetInt("id"), false)
	if err != nil || user.Status != common.UserStatusEnabled {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	group := request.Group
	if group == "" {
		group = user.Group
	}
	if group != user.Group && !service.GroupInUserUsableGroups(user.Group, group) {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	entry := model.PublicPelicanTest{PublicID: id.String(), UserID: user.Id, ModelName: request.Model, Status: "queued", CreatedAt: common.GetTimestamp(), BackgroundTask: true}
	payload, err := common.Marshal(publicPelicanTaskPayload{PublicID: entry.PublicID, UserID: user.Id, Model: request.Model, Group: group})
	if err != nil {
		common.ApiErrorMsg(c, "Failed to save public test")
		return
	}
	activeKey := "pelican-user-" + strconv.Itoa(user.Id)
	task := model.SystemTask{TaskID: "pelican_" + entry.PublicID, Type: publicPelicanTaskType, Status: model.SystemTaskStatusPending, ActiveKey: &activeKey, Payload: string(payload)}
	err = model.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&entry).Error; err != nil {
			return err
		}
		return tx.Create(&task).Error
	})
	if err != nil {
		var existing model.PublicPelicanTest
		if model.DB.Select("public_id", "model_name", "status", "created_at", "duration_ms").Where("public_id = ? AND user_id = ?", id.String(), user.Id).First(&existing).Error == nil {
			items := []model.PublicPelicanTest{existing}
			if resolvePublicPelicanTaskStatuses(items) != nil {
				common.ApiErrorMsg(c, "Failed to load public tests")
				return
			}
			common.ApiSuccess(c, items[0])
			return
		}
		var active model.SystemTask
		if model.DB.Where("active_key = ?", activeKey).First(&active).Error == nil {
			common.ApiErrorMsg(c, "A pelican test is already queued or running for your account")
			return
		}
		common.ApiErrorMsg(c, "Failed to save public test")
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusAccepted, gin.H{"success": true, "data": entry})
}

type publicPelicanTaskHandler struct{ handlers []gin.HandlerFunc }

func (publicPelicanTaskHandler) Type() string { return publicPelicanTaskType }

// RegisterPublicPelicanWorker builds a private pipeline, never a public route
// that bypasses authentication. It receives identity only from the queue.
func RegisterPublicPelicanWorker(handlers ...gin.HandlerFunc) {
	service.RegisterSystemTaskHandler(publicPelicanTaskHandler{handlers: handlers})
}

func (h publicPelicanTaskHandler) Run(ctx context.Context, task *model.SystemTask, runnerID string) {
	var payload publicPelicanTaskPayload
	status := model.SystemTaskStatusFailed
	result := "interrupted"
	defer func() {
		if recover() != nil {
			result = "interrupted"
			status = model.SystemTaskStatusFailed
		}
		// Interrupted/lease-lost work is never regenerated automatically.
		if payload.PublicID != "" {
			if err := model.DB.Model(&model.PublicPelicanTest{}).Where("public_id = ? AND user_id = ? AND status IN ?", payload.PublicID, payload.UserID, []string{"queued", "processing"}).Update("status", result).Error; err != nil {
				common.SysError("failed to finalize public pelican task")
			}
		}
		finishSystemTaskHandler(task, runnerID, status, gin.H{"public_id": payload.PublicID, "status": result}, nil)
	}()
	if task.DecodePayload(&payload) != nil || payload.UserID <= 0 {
		return
	}
	var entry model.PublicPelicanTest
	if model.DB.Where("public_id = ? AND user_id = ?", payload.PublicID, payload.UserID).First(&entry).Error != nil {
		return
	}
	if entry.Status != "queued" {
		result = entry.Status
		status = model.SystemTaskStatusSucceeded
		return
	}
	if ctx.Err() != nil {
		return
	}
	user, err := model.GetUserById(payload.UserID, false)
	if err != nil || user.Status != common.UserStatusEnabled {
		result = "upstream_error"
		return
	}
	requestBody, err := common.Marshal(gin.H{"request_id": payload.PublicID, "publish_result": true, "model": payload.Model, "group": payload.Group})
	if err != nil {
		return
	}
	workCtx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	// Match an incoming HTTP request so the relay appends only the path to the upstream base URL.
	request := httptest.NewRequest(http.MethodPost, "/pg/public-tests", bytes.NewReader(requestBody)).WithContext(workCtx)
	request.Header.Set("Content-Type", "application/json")
	engine := gin.New()
	pipeline := []gin.HandlerFunc{middleware.RequestId(), middleware.BodyStorageCleanup(), func(c *gin.Context) { c.Set("id", payload.UserID); c.Set("public_test_background", true) }}
	pipeline = append(pipeline, h.handlers...)
	engine.POST("/pg/public-tests", pipeline...)
	response := httptest.NewRecorder()
	engine.ServeHTTP(response, request)
	var receipt struct {
		Data model.PublicPelicanTest `json:"data"`
	}
	if common.Unmarshal(response.Body.Bytes(), &receipt) != nil || receipt.Data.PublicID != payload.PublicID {
		return
	}
	result = receipt.Data.Status
	if result == "completed" || result == "withdrawn" {
		status = model.SystemTaskStatusSucceeded
	}
}

// Own task state derives interrupted execution from the existing queue lease
// state, including after a process restart. No private queue payload is public.
func resolvePublicPelicanTaskStatuses(items []model.PublicPelicanTest) error {
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, "pelican_"+item.PublicID)
	}
	if len(ids) == 0 {
		return nil
	}
	var tasks []model.SystemTask
	if err := model.DB.Select("task_id", "status").Where("task_id IN ?", ids).Find(&tasks).Error; err != nil {
		return err
	}
	states := make(map[string]model.SystemTaskStatus, len(tasks))
	for _, task := range tasks {
		states[task.TaskID] = task.Status
	}
	for i := range items {
		state, exists := states["pelican_"+items[i].PublicID]
		items[i].BackgroundTask = exists
		if (items[i].Status == "queued" || items[i].Status == "processing") && state == model.SystemTaskStatusFailed {
			items[i].Status = "interrupted"
		}
	}
	return nil
}

func ListOwnPublicPelicanTasks(c *gin.Context) {
	if c.GetBool("use_access_token") {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	items := []model.PublicPelicanTest{}
	if err := model.DB.Select("id", "public_id", "user_id", "model_name", "status", "created_at", "duration_ms").Where("user_id = ?", c.GetInt("id")).Order("id DESC").Limit(100).Find(&items).Error; err != nil {
		common.ApiErrorMsg(c, "Failed to load public tests")
		return
	}
	if err := resolvePublicPelicanTaskStatuses(items); err != nil {
		common.ApiErrorMsg(c, "Failed to load public tests")
		return
	}
	for i := range items {
		items[i].CanWithdraw = true
	}
	c.Header("Cache-Control", "no-store")
	common.ApiSuccess(c, items)
}
