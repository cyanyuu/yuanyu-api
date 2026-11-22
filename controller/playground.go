package controller

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"

	"github.com/gin-gonic/gin"
)

// PreparePlaygroundMedia reuses the dashboard session and the user's allowed
// groups without creating or exposing a persistent API token. Normalize only
// explicitly registered /pg routes before the ordinary protocol dispatcher.
func PreparePlaygroundMedia(c *gin.Context) {
	if c.GetBool("use_access_token") {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "A dashboard login session is required"}})
		return
	}
	user, err := model.GetUserCache(c.GetInt("id"))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": gin.H{"message": "Failed to load user configuration"}})
		return
	}
	group := user.Group
	if c.Request.Method == http.MethodPost {
		var request struct {
			Group string `json:"group"`
		}
		if err := common.UnmarshalBodyReusable(c, &request); err != nil {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": gin.H{"message": "Invalid playground request"}})
			return
		}
		if request.Group != "" {
			if request.Group != user.Group && !service.GroupInUserUsableGroups(user.Group, request.Group) {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Group access denied"}})
				return
			}
			group = request.Group
		}
	}
	user.WriteContext(c)
	common.SetContextKey(c, constant.ContextKeyUsingGroup, group)
	if err := middleware.SetupContextForToken(c, &model.Token{UserId: user.Id, Name: "playground-" + group, Group: group}); err != nil {
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	c.Set("playground", true)
	c.Request.URL.Path = "/v1" + strings.TrimPrefix(c.Request.URL.Path, "/pg")
	c.Request.RequestURI = c.Request.URL.RequestURI()
	c.Header("Cache-Control", "private, no-store")
	if c.Request.Method == http.MethodGet {
		c.Set("relay_mode", relayconstant.RelayModeVideoFetchByID)
	}
	c.Next()
}

func Playground(c *gin.Context) {
	var newAPIError *types.NewAPIError

	defer func() {
		if newAPIError != nil {
			c.JSON(newAPIError.StatusCode, gin.H{
				"error": newAPIError.ToOpenAIError(common.UpstreamAddresses(c)...),
			})
		}
	}()

	useAccessToken := c.GetBool("use_access_token")
	if useAccessToken {
		newAPIError = types.NewError(errors.New(i18n.T(c, i18n.MsgRelayAccessTokenUnsupported)), types.ErrorCodeAccessDenied, types.ErrOptionWithSkipRetry())
		return
	}

	relayInfo, err := relaycommon.GenRelayInfo(c, types.RelayFormatOpenAI, nil, nil)
	if err != nil {
		newAPIError = types.NewError(err, types.ErrorCodeInvalidRequest, types.ErrOptionWithSkipRetry())
		return
	}

	userId := c.GetInt("id")

	// Write user context to ensure acceptUnsetRatio is available
	userCache, err := model.GetUserCache(userId)
	if err != nil {
		newAPIError = types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
		return
	}
	userCache.WriteContext(c)

	tempToken := &model.Token{
		UserId: userId,
		Name:   fmt.Sprintf("playground-%s", relayInfo.UsingGroup),
		Group:  relayInfo.UsingGroup,
	}
	_ = middleware.SetupContextForToken(c, tempToken)

	Relay(c, types.RelayFormatOpenAI)
}
