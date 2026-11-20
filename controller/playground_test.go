package controller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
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
