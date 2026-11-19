package controller

import (
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
)

func GetTrialCreditStatus(c *gin.Context) {
	policy := operation_setting.GetTrialCreditPolicy()
	if !policy.Enabled {
		common.ApiSuccess(c, gin.H{"enabled": false})
		return
	}
	claim, sub, err := model.GetTrialCreditClaim(c.GetInt("id"))
	if err != nil {
		common.ApiErrorT(c, "Unable to load trial credit")
		return
	}
	common.OptionMapRWMutex.RLock()
	siteKey := common.TurnstileSiteKey
	common.OptionMapRWMutex.RUnlock()
	claimedDays, totalDays, nextQuota, nextAt := 0, len(policy.ClaimSchedule()), int64(policy.ClaimSchedule()[0]), int64(0)
	now := model.GetDBTimestamp()
	canClaim := true
	if claim != nil {
		claimedDays, totalDays, nextQuota, nextAt = claim.ClaimProgress()
		canClaim = nextQuota > 0 && now >= nextAt && sub != nil && sub.Status == "active" && sub.EndTime > now
	}
	common.ApiSuccess(c, gin.H{
		"enabled": policy.Enabled, "turnstile_enabled": policy.TurnstileEnabled,
		"site_key": siteKey, "quota": policy.Quota, "valid_days": policy.ValidDays,
		"claim": claim, "subscription": sub,
		"claimed_days": claimedDays, "total_days": totalDays, "next_quota": nextQuota,
		"next_claim_at": nextAt, "can_claim": canClaim, "server_time": now,
	})
}

func ClaimTrialCredit(c *gin.Context) {
	value, exists := c.Get("trial_credit_policy")
	policy, valid := value.(operation_setting.TrialCreditPolicy)
	if !exists || !valid {
		common.ApiErrorT(c, "Trial credit verification is unavailable or has expired")
		return
	}
	claim, err := model.ClaimTrialCredit(c.GetInt("id"), policy)
	if err != nil {
		switch err {
		case model.ErrTrialCreditDisabled, model.ErrTrialCreditClaimed, model.ErrTrialCreditBudget, model.ErrTrialCreditNotReady:
			common.ApiErrorT(c, err.Error())
		default:
			common.ApiErrorT(c, "Unable to claim trial credit, please try again")
		}
		return
	}
	model.RecordLog(c.GetInt("id"), model.LogTypeSystem, common.NewMessage("Trial credit claimed"))
	common.ApiSuccess(c, claim)
}
