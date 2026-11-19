package model

import (
	"errors"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const SubscriptionSourceTrial = "trial_credit"

var (
	ErrTrialCreditDisabled = errors.New("Trial credit is not available")
	ErrTrialCreditClaimed  = errors.New("Trial credit has already been claimed")
	ErrTrialCreditBudget   = errors.New("Trial credit budget has been reached")
	ErrTrialCreditNotReady = errors.New("The next trial credit claim is not available yet")
)

// Claims intentionally have no soft-delete field. Removing or expiring a grant
// must never make the same account eligible again.
type TrialCreditClaim struct {
	Id             int    `json:"id"`
	UserId         int    `json:"-" gorm:"not null;uniqueIndex"`
	SubscriptionId int    `json:"-" gorm:"not null;uniqueIndex"`
	Quota          int64  `json:"quota" gorm:"type:bigint;not null"`
	ClaimedAt      int64  `json:"claimed_at" gorm:"type:bigint;not null"`
	Schedule       string `json:"-" gorm:"type:text"`
	ClaimedDays    int    `json:"claimed_days"`
	LastClaimAt    int64  `json:"last_claim_at" gorm:"type:bigint"`
}

// Empty snapshots belong to the original one-time campaign and stay complete.
func (claim TrialCreditClaim) ClaimProgress() (claimedDays, totalDays int, nextQuota int64, nextClaimAt int64) {
	var schedule []int
	if claim.Schedule == "" || common.UnmarshalJsonStr(claim.Schedule, &schedule) != nil ||
		len(schedule) == 0 || len(schedule) > 30 || claim.ClaimedDays < 1 || claim.ClaimedDays > len(schedule) {
		return 1, 1, 0, 0
	}
	for _, quota := range schedule {
		if quota <= 0 || quota > 2147483647 {
			return 1, 1, 0, 0
		}
	}
	if claim.ClaimedDays == len(schedule) {
		return claim.ClaimedDays, len(schedule), 0, 0
	}
	return claim.ClaimedDays, len(schedule), int64(schedule[claim.ClaimedDays]), claim.LastClaimAt + 86400
}

// Budget entries count awarded quota, including unused and expired grants.
// UTC dates give every application instance the same daily boundary.
type TrialCreditBudget struct {
	Scope string `gorm:"primaryKey;type:varchar(32)"`
	Used  int64  `gorm:"type:bigint;not null"`
}

func GetTrialCreditClaim(userId int) (*TrialCreditClaim, *UserSubscription, error) {
	var claim TrialCreditClaim
	result := DB.Where("user_id = ?", userId).Limit(1).Find(&claim)
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, nil, result.Error
	}
	var sub UserSubscription
	result = DB.Where("id = ? AND user_id = ? AND source = ?", claim.SubscriptionId, userId, SubscriptionSourceTrial).Limit(1).Find(&sub)
	if result.Error != nil || result.RowsAffected == 0 {
		return &claim, nil, result.Error
	}
	return &claim, &sub, nil
}

func ClaimTrialCredit(userId int, policy operation_setting.TrialCreditPolicy) (*TrialCreditClaim, error) {
	if !policy.Enabled {
		return nil, ErrTrialCreditDisabled
	}
	// Revalidate runtime settings as well as administrator writes.
	encoded, err := common.Marshal(policy)
	if err != nil {
		return nil, err
	}
	if _, err := operation_setting.ParseTrialCreditPolicy(string(encoded)); err != nil {
		return nil, ErrTrialCreditDisabled
	}
	now := GetDBTimestamp()
	claim := &TrialCreditClaim{}
	err = DB.Transaction(func(tx *gorm.DB) error {
		// Always acquire campaign counters in the same order. Conditional UPDATE
		// serializes claims even on SQLite, where SELECT FOR UPDATE is unavailable.
		// Lock the total budget before reading progress, including on SQLite.
		// This ordering matches every stage and avoids concurrent double payouts.
		row := TrialCreditBudget{Scope: "total"}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
			return err
		}
		if err := tx.Model(&TrialCreditBudget{}).Where("scope = ?", "total").UpdateColumn("used", gorm.Expr("used + 0")).Error; err != nil {
			return err
		}
		var user User
		if err := lockForUpdate(tx).Select("id", "status").Where("id = ?", userId).First(&user).Error; err != nil {
			return err
		}
		if user.Status != common.UserStatusEnabled {
			return ErrTrialCreditDisabled
		}
		if err := tx.Where("user_id = ?", userId).Limit(1).Find(claim).Error; err != nil {
			return err
		}
		quota := int64(policy.ClaimSchedule()[0])
		var sub UserSubscription
		if claim.Id != 0 {
			_, _, nextQuota, nextAt := claim.ClaimProgress()
			if nextQuota == 0 {
				return ErrTrialCreditClaimed
			}
			if now < nextAt {
				return ErrTrialCreditNotReady
			}
			if err := lockForUpdate(tx).Where("id = ? AND user_id = ? AND source = ?", claim.SubscriptionId, userId, SubscriptionSourceTrial).Limit(1).Find(&sub).Error; err != nil {
				return err
			}
			if sub.Id == 0 || sub.Status != "active" || sub.EndTime <= now {
				return ErrTrialCreditDisabled
			}
			quota = nextQuota
		}
		for _, budget := range []struct {
			scope string
			limit int64
		}{{"total", policy.TotalBudget}, {time.Unix(now, 0).UTC().Format("2006-01-02"), policy.DailyBudget}} {
			row := TrialCreditBudget{Scope: budget.scope}
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
				return err
			}
			result := tx.Model(&TrialCreditBudget{}).
				Where("scope = ? AND used <= ?", budget.scope, budget.limit-quota).
				UpdateColumn("used", gorm.Expr("used + ?", quota))
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return ErrTrialCreditBudget
			}
		}
		if claim.Id != 0 {
			if err := tx.Model(&sub).UpdateColumn("amount_total", gorm.Expr("amount_total + ?", quota)).Error; err != nil {
				return err
			}
			claim.Quota += quota
			claim.ClaimedDays++
			claim.LastClaimAt = now
			return tx.Save(claim).Error
		}
		// A non-renewing subscription reuses the established reserve/settle/refund
		// lifecycle. It never credits the wallet or changes the user's group.
		schedule := policy.ClaimSchedule()
		snapshot, err := common.Marshal(schedule)
		if err != nil {
			return err
		}
		*claim = TrialCreditClaim{UserId: userId, Quota: quota, ClaimedAt: now, LastClaimAt: now, ClaimedDays: 1, Schedule: string(snapshot)}
		sub = UserSubscription{
			UserId: userId, AmountTotal: quota, StartTime: now,
			EndTime: now + int64(len(schedule)-1+policy.ValidDays)*86400, Status: "active",
			Source: SubscriptionSourceTrial, AllowWalletOverflow: true,
		}
		if err := tx.Create(&sub).Error; err != nil {
			return err
		}
		claim.SubscriptionId = sub.Id
		return tx.Create(claim).Error
	})
	if err != nil {
		return nil, err
	}
	return claim, nil
}
