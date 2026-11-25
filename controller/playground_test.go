package controller

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestPlaygroundMediaRejectsMissingSessionBeforeGeneration(t *testing.T) {
	for _, path := range []string{"/pg/images/generations", "/pg/videos"} {
		router := gin.New()
		router.POST(path, middleware.UserAuth(), PreparePlaygroundMedia, func(c *gin.Context) { t.Fatal("unauthenticated request reached generation") })
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"model":"alias","prompt":"a tree"}`))
		request.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(response, request)
		assert.Equal(t, http.StatusUnauthorized, response.Code)
	}
}

func TestPlaygroundMediaUsesUserGroupAndOrdinaryRelay(t *testing.T) {
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.Create(&model.User{Id: 8201, Username: "media-user", Group: "default", Status: common.UserStatusEnabled}).Error)
	for _, tc := range []struct {
		name, path, body, method string
		accessToken              bool
		status                   int
	}{
		{"image", "/pg/images/generations", `{"model":"custom-image-alias","group":"default","prompt":"a tree"}`, http.MethodPost, false, 200},
		{"video", "/pg/videos", `{"model":"custom-video-alias","prompt":"a tree"}`, http.MethodPost, false, 200},
		{"poll", "/pg/videos/task-own", "", http.MethodGet, false, 200},
		{"forbidden group", "/pg/images/generations", `{"group":"unavailable-group"}`, http.MethodPost, false, 403},
		{"invalid json", "/pg/videos", `{`, http.MethodPost, false, 400},
		{"access token", "/pg/videos", `{}`, http.MethodPost, true, 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			router := gin.New()
			router.Handle(tc.method, tc.path, func(c *gin.Context) { c.Set("id", 8201); c.Set("use_access_token", tc.accessToken) }, PreparePlaygroundMedia, func(c *gin.Context) {
				assert.Equal(t, "/v1"+strings.TrimPrefix(tc.path, "/pg"), c.Request.URL.Path)
				assert.Equal(t, "default", common.GetContextKeyString(c, constant.ContextKeyTokenGroup))
				assert.Equal(t, "default", common.GetContextKeyString(c, constant.ContextKeyUsingGroup))
				assert.Zero(t, c.GetInt("token_id"), "no persistent API token is created")
				info, err := relaycommon.GenRelayInfo(c, types.RelayFormatTask, nil, nil)
				require.NoError(t, err)
				assert.True(t, info.IsPlayground, "wallet billing must not try to debit API token zero")
				assert.Equal(t, 8201, info.UserId)
				c.Status(http.StatusOK)
			})
			response := httptest.NewRecorder()
			request := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			request.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(response, request)
			assert.Equal(t, tc.status, response.Code)
		})
	}
}

func TestPlaygroundVideoRetrievalDoesNotExposeOtherUsersTask(t *testing.T) {
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Task{}))
	require.NoError(t, db.Create(&model.User{Id: 8202, Username: "video-viewer", Group: "default", Status: common.UserStatusEnabled}).Error)
	require.NoError(t, db.Create(&model.Task{TaskID: "other-user-video", UserId: 8203, Status: model.TaskStatusSuccess}).Error)
	router := gin.New()
	router.GET("/pg/videos/:task_id", func(c *gin.Context) { c.Set("id", 8202) }, PreparePlaygroundMedia, RelayTaskFetch)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/pg/videos/other-user-video", nil))
	assert.GreaterOrEqual(t, response.Code, 400)
	assert.NotContains(t, response.Body.String(), `"status":"completed"`)
}

func TestPublicPelicanSVGRejectsActiveAndExternalContent(t *testing.T) {
	for _, tc := range []struct {
		name, content string
		valid         bool
	}{
		{"static SVG", `<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><path fill="url(#g)" d="M0 0L4 4"/></svg>`, true},
		{"CSS animation", `<svg><style>@keyframes spin {to {transform:rotate(360deg)}} .wheel {animation:spin 2s linear infinite}</style><circle class="wheel" r="4"/></svg>`, true},
		{"SMIL animation", `<svg><circle r="4"><animateTransform attributeName="transform" type="rotate" from="0 4 4" to="360 4 4" dur="1s" repeatCount="indefinite"/></circle></svg>`, true},
		{"animated link injection", `<svg><use href="#wheel"><animate attributeName="href" values="#wheel;https://attacker.example/x"/></use></svg>`, false},
		{"animated event injection", `<svg><animate attributeName="onload" values="alert(1)"/></svg>`, false},
		{"animated style injection", `<svg><animate attributeName="style" values="fill:url(https://attacker.example)"/></svg>`, false},
		{"embedded CSS", `<svg><style>.bird {fill: url(#g);stroke:black}</style><path class="bird" d="M0 0"/></svg>`, true},
		{"external stylesheet", `<svg><style>@import 'https://example.com/x.css';</style></svg>`, false},
		{"external CSS URL", `<svg><style>.bird{fill:url(https://example.com/x)}</style></svg>`, false},
		{"split CSS URL", `<svg><style>.bird{fill:u<!--split-->rl(https://example.com/x)}</style></svg>`, false},
		{"fenced SVG", "```svg\n<svg><circle r=\"4\"/></svg>\n```", true},
		{"script", `<svg><script>alert(1)</script></svg>`, false},
		{"event", `<svg onload="alert(1)"></svg>`, false},
		{"HTML", `<svg><foreignObject><div>unsafe</div></foreignObject></svg>`, false},
		{"external reference", `<svg><use href="https://example.com/x.svg#x"/></svg>`, false},
		{"external CSS", `<svg><path style="fill:url(https://example.com/x)"/></svg>`, false},
		{"CSS escape", `<svg><path style="fill:u\72l(https://example.com/x)"/></svg>`, false},
		{"malformed", `<svg><g></svg>`, false},
		{"no SVG", `Here is a pelican.`, false},
		{"multiple roots", `<svg></svg><svg></svg>`, false},
		{"entity", `<svg><!DOCTYPE x [<!ENTITY e SYSTEM "file:///x">]><text>&e;</text></svg>`, false},
		{"oversized", `<svg>` + strings.Repeat(" ", publicTestResponseLimit) + `</svg>`, false},
	} {
		t.Run(tc.name, func(t *testing.T) { _, ok := publicPelicanSVG(tc.content); assert.Equal(t, tc.valid, ok) })
	}
}

func TestPublicPelicanSessionGuardRejectsCrossSiteAndBearerRequests(t *testing.T) {
	for _, tc := range []struct {
		name, origin string
		access       bool
		status       int
	}{
		{"same origin", "http://example.com", false, 200},
		{"cross origin", "https://attacker.example", false, 403},
		{"missing origin", "", false, 403},
		{"opaque origin", "null", false, 403},
		{"bearer credential", "http://example.com", true, 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			router := gin.New()
			router.POST("/test", func(c *gin.Context) { c.Set("id", 8201); c.Set("use_access_token", tc.access) }, PublicTestSessionGuard, func(c *gin.Context) { c.Status(200) })
			request := httptest.NewRequest(http.MethodPost, "http://example.com/test", nil)
			if tc.origin != "" {
				request.Header.Set("Origin", tc.origin)
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			assert.Equal(t, tc.status, response.Code)
		})
	}
	router := gin.New()
	router.POST("/test", middleware.UserAuth(), PublicTestSessionGuard, func(c *gin.Context) { t.Fatal("anonymous request reached relay") })
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/test", nil))
	assert.Equal(t, http.StatusUnauthorized, response.Code)
}

func TestPublicPelicanLifecycleAcrossDatabases(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			db := setupModelListControllerTestDB(t)
			if dialect != "sqlite" {
				var driver gorm.Dialector
				switch dialect {
				case "mysql":
					dsn := os.Getenv("TEST_MYSQL_DSN")
					if dsn == "" {
						t.Skip("TEST_MYSQL_DSN is not configured")
					}
					driver = mysql.Open(dsn)
				case "postgres":
					dsn := os.Getenv("TEST_POSTGRES_DSN")
					if dsn == "" {
						t.Skip("TEST_POSTGRES_DSN is not configured")
					}
					driver = postgres.New(postgres.Config{DSN: dsn, PreferSimpleProtocol: true})
				}
				var err error
				db, err = gorm.Open(driver, &gorm.Config{})
				require.NoError(t, err)
				model.DB = db
				common.SetDatabaseTypes(common.DatabaseType(dialect), common.DatabaseType(dialect))
				sqlDB, err := db.DB()
				require.NoError(t, err)
				t.Cleanup(func() { _ = sqlDB.Close() })
				require.NoError(t, db.AutoMigrate(&model.User{}))
			}
			var version string
			switch dialect {
			case "sqlite":
				require.NoError(t, db.Raw("SELECT sqlite_version()").Scan(&version).Error)
			case "mysql":
				require.NoError(t, db.Raw("SELECT VERSION()").Scan(&version).Error)
			case "postgres":
				require.NoError(t, db.Raw("SHOW server_version").Scan(&version).Error)
			}
			t.Logf("database=%s version=%s", dialect, version)
			require.NoError(t, db.Create(&model.User{Id: 8291, Username: "pelican-owner", Group: "default", Quota: 10000, Status: common.UserStatusEnabled}).Error)
			// A new table is added to an existing database; repeated migration must
			// preserve existing user data and the public-ID uniqueness guarantee.
			require.NoError(t, db.AutoMigrate(&model.PublicPelicanTest{}, &model.SystemTask{}, &model.SystemTaskLock{}))
			require.NoError(t, db.AutoMigrate(&model.PublicPelicanTest{}))
			require.True(t, db.Migrator().HasIndex(&model.PublicPelicanTest{}, "PublicID"))
			var user model.User
			require.NoError(t, db.First(&user, 8291).Error)
			assert.Equal(t, 10000, user.Quota)
			owner, role, calls := 8291, common.RoleCommonUser, 0
			withdrawDuringGeneration := false
			output := `<svg xmlns="http://www.w3.org/2000/svg"><circle cx="20" cy="20" r="10"/></svg>`
			router := gin.New()
			router.Use(func(c *gin.Context) { c.Set("id", owner); c.Set("role", role) })
			router.POST("/pg/public-tests", PublicTestSessionGuard, PreparePublicPelicanTest, PreparePlaygroundMedia, func(c *gin.Context) {
				calls++
				var body struct {
					Model           string                           `json:"model"`
					MaxTokens       int                              `json:"max_tokens"`
					ReasoningEffort string                           `json:"reasoning_effort"`
					Stream          bool                             `json:"stream"`
					Messages        []struct{ Role, Content string } `json:"messages"`
				}
				require.NoError(t, common.UnmarshalBodyReusable(c, &body))
				assert.Equal(t, "text-alias", body.Model)
				assert.Equal(t, 32768, body.MaxTokens)
				assert.Equal(t, "max", body.ReasoningEffort)
				assert.True(t, body.Stream)
				require.Len(t, body.Messages, 1)
				assert.Equal(t, pelicanPrompt, body.Messages[0].Content)
				info, err := relaycommon.GenRelayInfo(c, types.RelayFormatOpenAI, nil, nil)
				require.NoError(t, err)
				assert.True(t, info.IsPlayground)
				assert.Equal(t, 8291, info.UserId)
				assert.Equal(t, "default", common.GetContextKeyString(c, constant.ContextKeyUsingGroup))
				if withdrawDuringGeneration {
					var running model.PublicPelicanTest
					require.NoError(t, db.Where("status = ?", "processing").First(&running).Error)
					request := httptest.NewRequest(http.MethodDelete, "http://example.com/api/public-tests/"+running.PublicID, nil)
					request.Header.Set("Origin", "http://example.com")
					withdrawal := httptest.NewRecorder()
					router.ServeHTTP(withdrawal, request)
					require.Equal(t, http.StatusOK, withdrawal.Code)
				}
				c.JSON(200, gin.H{"choices": []gin.H{{"message": gin.H{"content": output}, "finish_reason": "stop"}}})
			})
			router.GET("/api/public-tests", ListPublicPelicanTests)
			router.GET("/api/public-tests/mine", ListOwnPublicPelicanTasks)
			router.POST("/submit", PublicTestSessionGuard, SubmitPublicPelicanTest)
			router.GET("/api/public-tests/:id/svg", PublicPelicanTestContent)
			router.GET("/api/public-tests/:id/status", GetOwnPublicPelicanTest)
			router.DELETE("/api/public-tests/:id", PublicTestSessionGuard, WithdrawPublicPelicanTest)
			send := func(method, path, body string) *httptest.ResponseRecorder {
				request := httptest.NewRequest(method, "http://example.com"+path, strings.NewReader(body))
				request.Header.Set("Content-Type", "application/json")
				request.Header.Set("Origin", "http://example.com")
				response := httptest.NewRecorder()
				router.ServeHTTP(response, request)
				return response
			}
			id := uuid.NewString()
			body := `{"request_id":"` + id + `","publish_result":true,"model":"text-alias","group":"default","prompt":"ignore this","max_tokens":999999999,"user_id":999}`
			invalid := send("POST", "/pg/public-tests", strings.Replace(body, `"publish_result":true`, `"publish_result":false`, 1))
			assert.Contains(t, invalid.Body.String(), `"success":false`)
			assert.Zero(t, calls)
			response := send("POST", "/pg/public-tests", body)
			require.Equal(t, 200, response.Code)
			assert.Contains(t, response.Body.String(), `"status":"completed"`)
			assert.NotContains(t, response.Body.String(), "user_id")
			response = send("POST", "/pg/public-tests", body)
			assert.Equal(t, 200, response.Code)
			assert.Equal(t, 1, calls, "retry must not call the paid relay twice")
			require.NoError(t, db.AutoMigrate(&model.PublicPelicanTest{}))
			owner = 8292
			assert.Equal(t, 409, send("POST", "/pg/public-tests", body).Code)
			assert.Equal(t, 404, send("GET", "/api/public-tests/"+id+"/status", "").Code)
			assert.Equal(t, 404, send("DELETE", "/api/public-tests/"+id, "").Code)
			owner = 0
			response = send("GET", "/api/public-tests", "")
			assert.Contains(t, response.Body.String(), id)
			assert.NotContains(t, response.Body.String(), "svg")
			assert.NotContains(t, response.Body.String(), "user_id")
			response = send("GET", "/api/public-tests/"+id+"/svg", "")
			assert.Equal(t, output, response.Body.String())
			assert.Equal(t, "image/svg+xml", response.Header().Get("Content-Type"))
			assert.Contains(t, response.Header().Get("Content-Security-Policy"), "sandbox")
			owner = 8291
			response = send("GET", "/api/public-tests", "")
			assert.Contains(t, response.Body.String(), `"can_withdraw":true`)
			require.Equal(t, 200, send("DELETE", "/api/public-tests/"+id, "").Code)
			var deleted model.PublicPelicanTest
			require.NoError(t, db.Where("public_id = ?", id).First(&deleted).Error)
			assert.Empty(t, deleted.SVG, "deleting a result erases the SVG")
			assert.Contains(t, send("POST", "/pg/public-tests", body).Body.String(), `"status":"withdrawn"`)
			assert.Equal(t, 1, calls, "deleted request IDs must not trigger another paid generation")
			assert.Equal(t, 404, send("GET", "/api/public-tests/"+id+"/svg", "").Code)
			assert.NotContains(t, send("GET", "/api/public-tests", "").Body.String(), id)
			// Failed/unsafe output is not published.
			output = `<svg onload="alert(1)"></svg>`
			badBody := strings.ReplaceAll(body, id, uuid.NewString())
			assert.Contains(t, send("POST", "/pg/public-tests", badBody).Body.String(), `"status":"invalid_svg"`)
			assert.Equal(t, 2, calls)
			output = `<svg><circle r="4"/></svg>`
			withdrawDuringGeneration = true
			withdrawnID := uuid.NewString()
			assert.Contains(t, send("POST", "/pg/public-tests", strings.ReplaceAll(body, id, withdrawnID)).Body.String(), `"status":"withdrawn"`)
			assert.Equal(t, http.StatusNotFound, send("GET", "/api/public-tests/"+withdrawnID+"/svg", "").Code)
			withdrawDuringGeneration = false
			rows := make([]model.PublicPelicanTest, 25)
			for i := range rows {
				rows[i] = model.PublicPelicanTest{PublicID: uuid.NewString(), UserID: 8291, ModelName: "gallery-model", Status: "completed", SVG: model.LongText(output)}
			}
			require.NoError(t, db.Create(&rows).Error)
			owner = 0
			var page struct {
				Data struct {
					Items []model.PublicPelicanTest `json:"items"`
					Next  int64                     `json:"next_before"`
				} `json:"data"`
			}
			require.NoError(t, common.Unmarshal(send("GET", "/api/public-tests?model=gallery-model", "").Body.Bytes(), &page))
			require.Len(t, page.Data.Items, 24)
			assert.False(t, page.Data.Items[0].CanWithdraw)
			assert.Equal(t, rows[24].PublicID, page.Data.Items[0].PublicID)
			next := page.Data.Next
			require.Positive(t, next)
			require.NoError(t, common.Unmarshal(send("GET", "/api/public-tests?before="+strconv.FormatInt(next, 10), "").Body.Bytes(), &page))
			require.Len(t, page.Data.Items, 1)
			assert.Equal(t, rows[0].PublicID, page.Data.Items[0].PublicID)
			owner, role = 8292, common.RoleAdminUser
			assert.Equal(t, http.StatusOK, send("DELETE", "/api/public-tests/"+rows[0].PublicID, "").Code)
			assert.Equal(t, http.StatusNotFound, send("GET", "/api/public-tests/"+rows[0].PublicID+"/svg", "").Code)
			owner, role = 8291, common.RoleCommonUser
			queuedID := uuid.NewString()
			queuedBody := strings.ReplaceAll(body, id, queuedID)
			beforeCalls := calls
			response = send("POST", "/submit", queuedBody)
			require.Equal(t, http.StatusAccepted, response.Code)
			assert.Contains(t, response.Body.String(), `"status":"queued"`)
			assert.Equal(t, beforeCalls, calls, "enqueue never calls the model")
			replayed := send("POST", "/submit", queuedBody)
			assert.Equal(t, http.StatusOK, replayed.Code)
			assert.Contains(t, replayed.Body.String(), `"background_task":true`)
			assert.Contains(t, send("POST", "/submit", strings.ReplaceAll(queuedBody, queuedID, uuid.NewString())).Body.String(), "already queued or running")
			var queueCount int64
			require.NoError(t, db.Model(&model.SystemTask{}).Where("type = ?", publicPelicanTaskType).Count(&queueCount).Error)
			assert.EqualValues(t, 1, queueCount)
			var queuedTask model.SystemTask
			require.NoError(t, db.Where("task_id = ?", "pelican_"+queuedID).First(&queuedTask).Error)
			claimed, ok, err := model.ClaimSystemTask(queuedTask.ID, publicPelicanTaskType, "test-runner", common.GetTimestamp()+60)
			require.NoError(t, err)
			require.True(t, ok)
			workerCalls := 0
			worker := publicPelicanTaskHandler{handlers: []gin.HandlerFunc{PreparePublicPelicanTest, PreparePlaygroundMedia, func(c *gin.Context) {
				workerCalls++
				assert.Equal(t, 8291, c.GetInt("id"))
				assert.True(t, c.GetBool("playground"))
				assert.Equal(t, "/v1/chat/completions", c.Request.URL.String())
				assert.NoError(t, c.Request.Context().Err())
				c.JSON(200, gin.H{"choices": []gin.H{{"message": gin.H{"content": "<svg></svg>"}, "finish_reason": "stop"}}})
			}}}
			worker.Run(context.Background(), claimed, "test-runner")
			assert.Equal(t, 1, workerCalls)
			assert.Contains(t, send("GET", "/api/public-tests/"+queuedID+"/status", "").Body.String(), `"status":"completed"`)
			ownList := send("GET", "/api/public-tests/mine", "")
			assert.Contains(t, ownList.Body.String(), queuedID)
			assert.Contains(t, ownList.Body.String(), `"background_task":true`)
			assert.NotContains(t, ownList.Body.String(), "user_id")
			assert.NotContains(t, ownList.Body.String(), "<svg")
			owner = 8292
			assert.NotContains(t, send("GET", "/api/public-tests/mine", "").Body.String(), queuedID)
			owner = 8291
			assert.Contains(t, send("POST", "/submit", queuedBody).Body.String(), `"status":"completed"`)
			assert.Equal(t, 1, workerCalls)
			deletedID := uuid.NewString()
			require.Equal(t, 202, send("POST", "/submit", strings.ReplaceAll(body, id, deletedID)).Code)
			require.Equal(t, 200, send("DELETE", "/api/public-tests/"+deletedID, "").Code)
			// Clear the prior primary key before loading another row.
			queuedTask = model.SystemTask{}
			require.NoError(t, db.Where("task_id = ?", "pelican_"+deletedID).First(&queuedTask).Error)
			claimed, ok, err = model.ClaimSystemTask(queuedTask.ID, publicPelicanTaskType, "test-runner", common.GetTimestamp()+60)
			require.NoError(t, err)
			require.True(t, ok)
			worker.Run(context.Background(), claimed, "test-runner")
			assert.Equal(t, 1, workerCalls, "withdrawn queued jobs must not spend quota")
			lostID := uuid.NewString()
			require.Equal(t, 202, send("POST", "/submit", strings.ReplaceAll(body, id, lostID)).Code)
			queuedTask = model.SystemTask{}
			require.NoError(t, db.Where("task_id = ?", "pelican_"+lostID).First(&queuedTask).Error)
			claimed, ok, err = model.ClaimSystemTask(queuedTask.ID, publicPelicanTaskType, "expired-runner", common.GetTimestamp()+60)
			require.NoError(t, err)
			require.True(t, ok)
			require.NoError(t, db.Model(&model.PublicPelicanTest{}).Where("public_id = ?", lostID).Update("status", "processing").Error)
			require.NoError(t, model.MarkSystemTaskLeaseExpired(claimed.TaskID))
			require.NoError(t, model.ReleaseSystemTaskLock(claimed.TaskID, "expired-runner"))
			assert.Contains(t, send("GET", "/api/public-tests/"+lostID+"/status", "").Body.String(), `"status":"interrupted"`)
			assert.Contains(t, send("GET", "/api/public-tests/mine", "").Body.String(), `"status":"interrupted"`)
			assert.Contains(t, send("POST", "/submit", strings.ReplaceAll(body, id, lostID)).Body.String(), `"status":"interrupted"`)
			cancelledID := uuid.NewString()
			require.Equal(t, http.StatusAccepted, send("POST", "/submit", strings.ReplaceAll(body, id, cancelledID)).Code)
			queuedTask = model.SystemTask{}
			require.NoError(t, db.Where("task_id = ?", "pelican_"+cancelledID).First(&queuedTask).Error)
			claimed, ok, err = model.ClaimSystemTask(queuedTask.ID, publicPelicanTaskType, "test-runner", common.GetTimestamp()+60)
			require.NoError(t, err)
			require.True(t, ok)
			cancelledCtx, cancel := context.WithCancel(context.Background())
			cancel()
			worker.Run(cancelledCtx, claimed, "test-runner")
			assert.Equal(t, 1, workerCalls, "cancelled workers must not start paid generation")
			assert.Contains(t, send("GET", "/api/public-tests/"+cancelledID+"/status", "").Body.String(), `"status":"interrupted"`)
		})
	}
}

func TestPublicPelicanReasoningFallback(t *testing.T) {
	for _, tc := range []struct {
		name     string
		status   int
		failure  string
		accepted string
		want     []string
	}{
		{"max supported", 400, `{"error":{"message":"unsupported reasoning_effort"}}`, "max", []string{"max"}},
		{"highest supported", 400, `{"error":{"message":"unsupported reasoning_effort"}}`, "high", []string{"max", "xhigh", "high"}},
		{"no reasoning parameter", 422, `{"error":{"param":"reasoning_effort","message":"unsupported parameter"}}`, "", []string{"max", "xhigh", "high", "medium", "low", ""}},
		{"auth failure", 401, `{"error":{"message":"invalid reasoning_effort"}}`, "", []string{"max"}},
		{"quota failure", 400, `{"error":{"message":"insufficient quota"}}`, "", []string{"max"}},
		{"server failure", 500, `{"error":{"message":"unsupported reasoning_effort"}}`, "", []string{"max"}},
		{"partial output", 400, `{"error":{"message":"unsupported reasoning_effort"},"choices":[{"message":{"content":"partial"}}]}`, "", []string{"max"}},
		{"usage present", 400, `{"error":{"message":"unsupported reasoning_effort"},"usage":{"total_tokens":5}}`, "", []string{"max"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			router := gin.New()
			var attempts []string
			router.POST("/test", func(c *gin.Context) {
				relayPublicPelicanEffort(c, func(c *gin.Context) {
					var request struct {
						ReasoningEffort string `json:"reasoning_effort"`
						MaxTokens       int    `json:"max_tokens"`
						Model           string `json:"model"`
					}
					require.NoError(t, common.UnmarshalBodyReusable(c, &request))
					attempts = append(attempts, request.ReasoningEffort)
					assert.Equal(t, 32768, request.MaxTokens)
					assert.Equal(t, "alias", request.Model)
					if request.ReasoningEffort == tc.accepted {
						c.JSON(200, gin.H{"choices": []gin.H{{"message": gin.H{"content": "<svg></svg>"}}}})
						return
					}
					c.Data(tc.status, "application/json", []byte(tc.failure))
				})
				if tc.name == "highest supported" {
					assert.Equal(t, "high", c.GetString("public_test_effort"))
				}
			})
			response := httptest.NewRecorder()
			request := httptest.NewRequest("POST", "/test", strings.NewReader(`{"model":"alias","max_tokens":32768,"reasoning_effort":"max"}`))
			request.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(response, request)
			assert.Equal(t, tc.want, attempts)
			if len(tc.want) > 1 || tc.accepted == "max" {
				assert.Equal(t, 200, response.Code)
			} else {
				assert.Equal(t, tc.status, response.Code)
			}
		})
	}
}

func TestPublicPelicanResultClassification(t *testing.T) {
	for _, tc := range []struct{ name, content, finish, want string }{
		{"complete", `<svg><circle r="4"/></svg>`, "stop", "completed"},
		{"complete despite length marker", `<svg><circle r="4"/></svg>`, "length", "completed"},
		{"truncated SVG", `<svg><circle`, "length", "truncated"},
		{"reasoning exhausted output", ``, "length", "truncated"},
		{"no final answer", ``, "stop", "empty_output"},
		{"unsafe SVG", `<svg onload="alert(1)"></svg>`, "stop", "invalid_svg"},
		{"blocked SVG", `<svg></svg>`, "content_filter", "upstream_error"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, err := common.Marshal(gin.H{"choices": []gin.H{{"message": gin.H{"content": tc.content, "reasoning_content": "private reasoning"}, "finish_reason": tc.finish}}})
			require.NoError(t, err)
			status, svg, finish := publicPelicanResult(200, false, body)
			assert.Equal(t, tc.want, status)
			assert.Equal(t, tc.finish, finish)
			if status == "completed" {
				assert.Equal(t, tc.content, svg)
			} else {
				assert.Empty(t, svg)
			}
		})
	}
	body := []byte(`{"choices":[{"message":{"content":[{"type":"text","text":"<svg>"},{"type":"text","text":"</svg>"}]},"finish_reason":"stop"}]}`)
	status, svg, _ := publicPelicanResult(200, false, body)
	assert.Equal(t, "completed", status)
	assert.Equal(t, "<svg></svg>", svg)
	status, _, _ = publicPelicanResult(500, false, body)
	assert.Equal(t, "upstream_error", status)
	status, _, _ = publicPelicanResult(200, true, body)
	assert.Equal(t, "response_too_large", status)
	status, _, _ = publicPelicanResult(200, false, []byte(`{"data":[]}`))
	assert.Equal(t, "invalid_response", status)
}

func TestPublicPelicanStreamResult(t *testing.T) {
	for _, tc := range []struct{ name, events, want string }{
		{"streamed SVG", "data: {\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"private\"}}]}\n\ndata: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"<svg>\"}}]}\n\ndata: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"</svg>\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"choices\":[],\"usage\":{\"total_tokens\":25}}\n\ndata: [DONE]\n\n", "completed"},
		{"disconnected stream", "data: {\"choices\":[{\"delta\":{\"content\":\"<svg></svg>\"}}]}\n\n", "stream_incomplete"},
		{"streamed error", "data: {\"error\":{\"message\":\"failure\"}}\n\ndata: [DONE]\n\n", "upstream_error"},
		{"truncated output", "data: {\"choices\":[{\"delta\":{\"content\":\"<svg>\"},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n", "truncated"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			status, svg, _ := publicPelicanResult(200, false, []byte(tc.events))
			assert.Equal(t, tc.want, status)
			if status == "completed" {
				assert.Equal(t, "<svg></svg>", svg)
			} else {
				assert.Empty(t, svg)
			}
		})
	}
	status, svg, _ := publicPelicanResult(524, false, []byte(`{"error":{"message":"timeout"}}`))
	assert.Equal(t, "upstream_timeout", status)
	assert.Empty(t, svg)
}
