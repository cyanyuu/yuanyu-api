package middleware

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
)

type turnstileCheckResponse struct {
	Success  bool   `json:"success"`
	Hostname string `json:"hostname"`
	Action   string `json:"action"`
}

// TrialCreditTurnstileCheck is independent of the login/registration switch.
// The challenge token is transported in a header, never in a logged URL.
func TrialCreditTurnstileCheck() gin.HandlerFunc {
	return func(c *gin.Context) {
		policy := operation_setting.GetTrialCreditPolicy()
		c.Set("trial_credit_policy", policy)
		if !policy.Enabled {
			common.ApiErrorT(c, "Trial credit is not available")
			c.Abort()
			return
		}
		if !policy.TurnstileEnabled {
			c.Next()
			return
		}
		common.OptionMapRWMutex.RLock()
		siteKey, secret := common.TurnstileSiteKey, common.TurnstileSecretKey
		common.OptionMapRWMutex.RUnlock()
		token := c.GetHeader("X-Turnstile-Token")
		if siteKey == "" || secret == "" || token == "" || len(token) > 2048 {
			common.ApiErrorT(c, "Trial credit verification is unavailable or has expired")
			c.Abort()
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		values := url.Values{"secret": {secret}, "response": {token}, "remoteip": {c.ClientIP()}}
		request, err := http.NewRequestWithContext(ctx, http.MethodPost,
			"https://challenges.cloudflare.com/turnstile/v0/siteverify", strings.NewReader(values.Encode()))
		if err != nil {
			c.AbortWithStatus(http.StatusInternalServerError)
			return
		}
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			common.ApiErrorT(c, "Trial credit verification failed, please try again")
			c.Abort()
			return
		}
		defer response.Body.Close()
		var result turnstileCheckResponse
		host := c.Request.Host
		if name, _, err := net.SplitHostPort(host); err == nil {
			host = name
		}
		if response.StatusCode != http.StatusOK || common.DecodeJson(io.LimitReader(response.Body, 16384), &result) != nil ||
			!result.Success || result.Action != "trial_credit" || !strings.EqualFold(result.Hostname, host) {
			common.ApiErrorT(c, "Trial credit verification failed, please try again")
			c.Abort()
			return
		}
		c.Next()
	}
}

func TurnstileCheck() gin.HandlerFunc {
	return func(c *gin.Context) {
		if common.TurnstileCheckEnabled {
			response := c.Query("turnstile")
			if response == "" {
				common.ApiErrorT(c, "Turnstile token is empty")
				c.Abort()
				return
			}
			rawRes, err := http.PostForm("https://challenges.cloudflare.com/turnstile/v0/siteverify", url.Values{
				"secret":   {common.TurnstileSecretKey},
				"response": {response},
				"remoteip": {c.ClientIP()},
			})
			if err != nil {
				common.SysLog(err.Error())
				c.JSON(http.StatusOK, gin.H{
					"success": false,
					"message": err.Error(),
				})
				c.Abort()
				return
			}
			defer rawRes.Body.Close()
			var res turnstileCheckResponse
			err = common.DecodeJson(rawRes.Body, &res)
			if err != nil {
				common.SysLog(err.Error())
				c.JSON(http.StatusOK, gin.H{
					"success": false,
					"message": err.Error(),
				})
				c.Abort()
				return
			}
			if !res.Success {
				common.ApiErrorT(c, "Turnstile verification failed, please refresh and try again!")
				c.Abort()
				return
			}
		}
		c.Next()
	}
}
