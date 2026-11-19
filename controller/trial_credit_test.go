package controller

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestTrialCreditLifecycle(t *testing.T) {
	for _, dialect := range []common.DatabaseType{common.DatabaseTypeSQLite, common.DatabaseTypeMySQL, common.DatabaseTypePostgreSQL} {
		t.Run(string(dialect), func(t *testing.T) {
			var driver gorm.Dialector
			switch dialect {
			case common.DatabaseTypeSQLite:
				driver = sqlite.Open(filepath.Join(t.TempDir(), "trial.db") + "?_pragma=busy_timeout(30000)&_pragma=journal_mode(WAL)&_txlock=immediate")
			case common.DatabaseTypeMySQL:
				if os.Getenv("TEST_MYSQL_DSN") == "" {
					t.Skip("TEST_MYSQL_DSN is not configured")
				}
				driver = mysql.Open(os.Getenv("TEST_MYSQL_DSN"))
			case common.DatabaseTypePostgreSQL:
				if os.Getenv("TEST_POSTGRES_DSN") == "" {
					t.Skip("TEST_POSTGRES_DSN is not configured")
				}
				driver = postgres.Open(os.Getenv("TEST_POSTGRES_DSN"))
			}
			db, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })
			previousDB, previousType, previousRedis := model.DB, common.MainDatabaseType(), common.RedisEnabled
			model.DB = db
			common.SetMainDatabaseType(dialect)
			common.RedisEnabled = false
			t.Cleanup(func() {
				model.DB = previousDB
				common.SetMainDatabaseType(previousType)
				common.RedisEnabled = previousRedis
			})
			var version string
			query := "SELECT version()"
			if dialect == common.DatabaseTypeSQLite {
				query = "SELECT sqlite_version()"
			}
			require.NoError(t, db.Raw(query).Scan(&version).Error)
			t.Logf("database version: %s", version)
			tables := []any{&model.User{}, &model.UserSubscription{}, &model.SubscriptionPlan{}, &model.SubscriptionPreConsumeRecord{}, &model.TrialCreditClaim{}, &model.TrialCreditBudget{}}
			for _, table := range tables {
				require.False(t, db.Migrator().HasTable(table), "use an empty dedicated test database")
				t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(table)) })
			}
			// Fresh installation and repeat startup, followed by the old schema
			// upgrade below, exercise both migration entry points on each engine.
			for range 2 {
				require.NoError(t, db.AutoMigrate(tables...))
			}
			for i := len(tables) - 1; i >= 0; i-- {
				require.NoError(t, db.Migrator().DropTable(tables[i]))
			}
			// Upgrade a pre-feature account and subscription, then repeat migration.
			require.NoError(t, db.AutoMigrate(tables[:4]...))
			user := model.User{Username: "trial-owner", AffCode: "trial-owner", Status: common.UserStatusEnabled, Quota: 900, Group: "default"}
			require.NoError(t, db.Create(&user).Error)
			// Upgrade the previous one-time ledger schema without losing its claim
			// or its unique user/subscription constraints.
			legacyOwner := model.User{Username: "legacy-owner", AffCode: "legacy-owner", Status: common.UserStatusEnabled}
			require.NoError(t, db.Create(&legacyOwner).Error)
			legacySub := model.UserSubscription{UserId: legacyOwner.Id, AmountTotal: 100, Source: model.SubscriptionSourceTrial, Status: "active"}
			require.NoError(t, db.Create(&legacySub).Error)
			legacyRow := struct {
				Id             int
				UserId         int   `gorm:"not null;uniqueIndex"`
				SubscriptionId int   `gorm:"not null;uniqueIndex"`
				Quota          int64 `gorm:"type:bigint;not null"`
				ClaimedAt      int64 `gorm:"type:bigint;not null"`
			}{UserId: legacyOwner.Id, SubscriptionId: legacySub.Id, Quota: 100, ClaimedAt: 1}
			require.NoError(t, db.Table("trial_credit_claims").AutoMigrate(&legacyRow))
			require.NoError(t, db.Table("trial_credit_claims").Create(&legacyRow).Error)
			for range 2 {
				require.NoError(t, db.AutoMigrate(tables...))
			}
			policy := operation_setting.TrialCreditPolicy{Enabled: true, Quota: 100, ValidDays: 3, DailyBudget: 300, TotalBudget: 500}
			_, err = model.ClaimTrialCredit(legacyOwner.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditClaimed)
			legacyRow.Id = 0
			assert.Error(t, db.Table("trial_credit_claims").Create(&legacyRow).Error)
			claim, err := model.ClaimTrialCredit(user.Id, policy)
			require.NoError(t, err)
			_, sub, err := model.GetTrialCreditClaim(user.Id)
			require.NoError(t, err)
			require.NotNil(t, sub)
			assert.Equal(t, model.SubscriptionSourceTrial, sub.Source)
			assert.EqualValues(t, 100, sub.AmountTotal)
			assert.EqualValues(t, 3*86400, sub.EndTime-claim.ClaimedAt)
			assert.Zero(t, sub.NextResetTime)
			info, err := model.GetSubscriptionPlanInfoByUserSubscriptionId(sub.Id)
			require.NoError(t, err)
			assert.Equal(t, "Trial credit", info.PlanTitle)
			_, err = model.ClaimTrialCredit(user.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditClaimed)
			reservation, err := model.PreConsumeUserSubscription("trial-request", user.Id, "test-model", 0, 60)
			require.NoError(t, err)
			assert.Equal(t, sub.Id, reservation.UserSubscriptionId)
			require.NoError(t, model.PostConsumeUserSubscriptionDelta(sub.Id, 10))
			assert.Error(t, model.PostConsumeUserSubscriptionDelta(sub.Id, 31))
			require.NoError(t, model.RefundSubscriptionPreConsume("trial-request"))
			require.NoError(t, model.RefundSubscriptionPreConsume("trial-request"))
			_, sub, err = model.GetTrialCreditClaim(user.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 10, sub.AmountUsed)
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, 900, user.Quota, "trial accounting must not change the wallet")
			assert.Equal(t, "default", user.Group)
			require.NoError(t, db.Model(sub).Update("end_time", claim.ClaimedAt-1).Error)
			_, err = model.PreConsumeUserSubscription("expired-request", user.Id, "test-model", 0, 1)
			assert.Error(t, err)
			require.NoError(t, db.Delete(sub).Error)
			_, err = model.ClaimTrialCredit(user.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditClaimed, "deleting or expiring a grant must not enable another claim")
			banned := model.User{Username: "trial-banned", AffCode: "trial-banned", Status: common.UserStatusDisabled}
			require.NoError(t, db.Create(&banned).Error)
			_, err = model.ClaimTrialCredit(banned.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditDisabled)
			var budget model.TrialCreditBudget
			require.NoError(t, db.Where("scope = ?", "total").First(&budget).Error)
			assert.EqualValues(t, 100, budget.Used, "failed claims roll back both counters")
			// Competing accounts may consume only the two remaining daily grants.
			users := make([]model.User, 4)
			for i := range users {
				users[i] = model.User{Username: fmt.Sprintf("trial-racer-%d", i), AffCode: fmt.Sprintf("trial-%d", i), Status: common.UserStatusEnabled}
				require.NoError(t, db.Create(&users[i]).Error)
			}
			results := make(chan error, len(users))
			var workers sync.WaitGroup
			for i := range users {
				workers.Go(func() { _, err := model.ClaimTrialCredit(users[i].Id, policy); results <- err })
			}
			workers.Wait()
			close(results)
			successes := 0
			for err := range results {
				if err == nil {
					successes++
				} else {
					assert.ErrorIs(t, err, model.ErrTrialCreditBudget)
				}
			}
			assert.Equal(t, 2, successes)
			require.NoError(t, db.Where("scope = ?", "total").First(&budget).Error)
			assert.EqualValues(t, 300, budget.Used)
			// The total cap still applies when the daily cap is raised.
			policy.DailyBudget = 1000
			policy.TotalBudget = 300
			capped := model.User{Username: "trial-capped", AffCode: "trial-capped", Status: common.UserStatusEnabled}
			require.NoError(t, db.Create(&capped).Error)
			_, err = model.ClaimTrialCredit(capped.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditBudget)
			policy.Enabled = false
			_, err = model.ClaimTrialCredit(users[0].Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditDisabled)

			// New participants lock their full schedule; existing one-time grants
			// cannot restart when the administrator enables staged payouts.
			policy.Enabled = true
			policy.DailyQuotas = []int{70, 10, 20}
			policy.DailyBudget, policy.TotalBudget = 10000, 10000
			_, err = model.ClaimTrialCredit(user.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditClaimed)
			participant := model.User{Username: "staged", AffCode: "staged", Status: common.UserStatusEnabled, Quota: 900}
			require.NoError(t, db.Create(&participant).Error)
			staged, err := model.ClaimTrialCredit(participant.Id, policy)
			require.NoError(t, err)
			assert.EqualValues(t, 70, staged.Quota)
			_, stagedSub, err := model.GetTrialCreditClaim(participant.Id)
			require.NoError(t, err)
			require.NotNil(t, stagedSub)
			assert.EqualValues(t, 5*86400, stagedSub.EndTime-staged.ClaimedAt)
			_, err = model.ClaimTrialCredit(participant.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditNotReady)
			// Simulate the exact eligibility boundary without sleeps.
			require.NoError(t, db.Model(staged).Update("last_claim_at", model.GetDBTimestamp()-86400).Error)
			policy.DailyQuotas = []int{999} // does not change the participant snapshot
			policy.DailyBudget = 5
			policy.Enabled = false
			_, err = model.ClaimTrialCredit(participant.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditDisabled)
			policy.Enabled = true
			policy.DailyQuotas = []int{1}
			_, err = model.ClaimTrialCredit(participant.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditBudget)
			policy.DailyBudget = 10000
			stageResults := make(chan error, 2)
			var stageWorkers sync.WaitGroup
			for range 2 {
				stageWorkers.Go(func() { _, e := model.ClaimTrialCredit(participant.Id, policy); stageResults <- e })
			}
			stageWorkers.Wait()
			close(stageResults)
			stageSuccesses := 0
			for e := range stageResults {
				if e == nil {
					stageSuccesses++
				} else {
					assert.ErrorIs(t, e, model.ErrTrialCreditNotReady)
				}
			}
			assert.Equal(t, 1, stageSuccesses)
			staged, stagedSub, err = model.GetTrialCreditClaim(participant.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 80, stagedSub.AmountTotal)
			assert.Equal(t, 2, staged.ClaimedDays)
			require.NoError(t, db.Model(staged).Update("last_claim_at", model.GetDBTimestamp()-86400).Error)
			staged, err = model.ClaimTrialCredit(participant.Id, policy)
			require.NoError(t, err)
			assert.EqualValues(t, 100, staged.Quota)
			_, err = model.ClaimTrialCredit(participant.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditClaimed)
			require.NoError(t, db.First(&participant, participant.Id).Error)
			assert.Equal(t, 900, participant.Quota)
			// Expiry or removal cannot revive an unfinished schedule.
			unfinished := model.User{Username: "unfinished", AffCode: "unfinished", Status: common.UserStatusEnabled}
			require.NoError(t, db.Create(&unfinished).Error)
			policy.DailyQuotas = []int{70, 10}
			unfinishedClaim, err := model.ClaimTrialCredit(unfinished.Id, policy)
			require.NoError(t, err)
			require.NoError(t, db.Model(unfinishedClaim).Update("last_claim_at", model.GetDBTimestamp()-86400).Error)
			require.NoError(t, db.Model(&model.UserSubscription{}).Where("id = ?", unfinishedClaim.SubscriptionId).Update("end_time", model.GetDBTimestamp()-1).Error)
			_, err = model.ClaimTrialCredit(unfinished.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditDisabled)
			require.NoError(t, db.Where("scope = ?", "total").First(&budget).Error)
			assert.EqualValues(t, 470, budget.Used, "only committed stage payouts consume campaign budget")
			require.NoError(t, db.Where("id = ?", unfinishedClaim.SubscriptionId).Delete(&model.UserSubscription{}).Error)
			_, err = model.ClaimTrialCredit(unfinished.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditDisabled)
			var legacy model.TrialCreditClaim
			require.NoError(t, db.Where("user_id = ?", user.Id).First(&legacy).Error)
			require.NoError(t, db.Model(&legacy).Updates(map[string]any{"schedule": "", "claimed_days": 0, "last_claim_at": 0}).Error)
			_, err = model.ClaimTrialCredit(user.Id, policy)
			assert.ErrorIs(t, err, model.ErrTrialCreditClaimed)
		})
	}
}

func TestTrialCreditDisabledStatusDoesNotRequireDatabase(t *testing.T) {
	previous := operation_setting.GetTrialCreditPolicy()
	encoded, err := common.Marshal(previous)
	require.NoError(t, err)
	previousDB := model.DB
	t.Cleanup(func() {
		model.DB = previousDB
		require.NoError(t, operation_setting.UpdateTrialCreditPolicy(string(encoded)))
	})
	require.NoError(t, operation_setting.UpdateTrialCreditPolicy(`{"enabled":false,"quota":100,"valid_days":3}`))
	model.DB = nil
	response := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(response)
	context.Set("id", 1)
	require.NotPanics(t, func() { GetTrialCreditStatus(context) })
	assert.JSONEq(t, `{"success":true,"message":"","data":{"enabled":false}}`, response.Body.String())
}

type trialVerificationTransport struct {
	body string
	err  error
}

func (transport trialVerificationTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if transport.err != nil {
		return nil, transport.err
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(transport.body)), Header: make(http.Header)}, nil
}

func TestTrialCreditVerification(t *testing.T) {
	previous := operation_setting.GetTrialCreditPolicy()
	encoded, err := common.Marshal(previous)
	require.NoError(t, err)
	previousClient, site, secret, global := http.DefaultClient, common.TurnstileSiteKey, common.TurnstileSecretKey, common.TurnstileCheckEnabled
	t.Cleanup(func() {
		http.DefaultClient = previousClient
		common.TurnstileSiteKey, common.TurnstileSecretKey, common.TurnstileCheckEnabled = site, secret, global
		require.NoError(t, operation_setting.UpdateTrialCreditPolicy(string(encoded)))
	})
	common.TurnstileSiteKey, common.TurnstileSecretKey = "site", "secret"
	for _, tc := range []struct {
		name, body, token             string
		bot, global, enabled, allowed bool
		transportErr                  error
	}{
		{name: "independent of registration", body: `{"success":true,"hostname":"example.com","action":"trial_credit"}`, token: "single-use-token", bot: true, enabled: true, allowed: true},
		{name: "missing token", body: `{"success":true}`, bot: true, enabled: true},
		{name: "wrong action", body: `{"success":true,"hostname":"example.com","action":"register"}`, token: "token", bot: true, enabled: true},
		{name: "wrong host", body: `{"success":true,"hostname":"attacker.test","action":"trial_credit"}`, token: "token", bot: true, enabled: true},
		{name: "replayed or expired", body: `{"success":false}`, token: "token", bot: true, enabled: true},
		{name: "provider failure", token: "token", bot: true, enabled: true, transportErr: errors.New("provider offline")},
		{name: "verification off with registration on", global: true, enabled: true, allowed: true},
		{name: "campaign off", allowed: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			policy := operation_setting.TrialCreditPolicy{Enabled: tc.enabled, TurnstileEnabled: tc.bot, Quota: 100, ValidDays: 3, DailyBudget: 100, TotalBudget: 100}
			value, err := common.Marshal(policy)
			require.NoError(t, err)
			require.NoError(t, operation_setting.UpdateTrialCreditPolicy(string(value)))
			common.TurnstileCheckEnabled = tc.global
			http.DefaultClient = &http.Client{Transport: trialVerificationTransport{body: tc.body, err: tc.transportErr}}
			called := false
			router := gin.New()
			router.POST("/claim", middleware.TrialCreditTurnstileCheck(), func(c *gin.Context) {
				called = true
				snapshot, exists := c.Get("trial_credit_policy")
				assert.True(t, exists)
				assert.Equal(t, policy, snapshot)
				c.Status(http.StatusNoContent)
			})
			request := httptest.NewRequest(http.MethodPost, "https://example.com/claim", nil)
			request.Header.Set("X-Turnstile-Token", tc.token)
			router.ServeHTTP(httptest.NewRecorder(), request)
			assert.Equal(t, tc.allowed, called)
		})
	}
}

func TestTrialCreditPolicyValidation(t *testing.T) {
	for _, value := range []string{
		`{"enabled":true,"quota":0,"valid_days":3,"daily_budget":100,"total_budget":100}`,
		`{"enabled":true,"quota":2147483648,"valid_days":3,"daily_budget":9007199254740991,"total_budget":9007199254740991}`,
		`{"enabled":true,"quota":100,"valid_days":0,"daily_budget":100,"total_budget":100}`,
		`{"enabled":true,"quota":100,"valid_days":3,"daily_budget":99,"total_budget":100}`,
		`{"enabled":true,"quota":100,"valid_days":3,"daily_budget":100,"total_budget":9007199254740992}`,
		`{"enabled":true,"quota":100,"daily_quotas":[],"valid_days":3,"daily_budget":100,"total_budget":100}`,
		`{"enabled":true,"daily_quotas":[70,0,20],"valid_days":3,"daily_budget":100,"total_budget":100}`,
		`{"enabled":true,"daily_quotas":[70,200],"valid_days":3,"daily_budget":100,"total_budget":100}`,
	} {
		_, err := operation_setting.ParseTrialCreditPolicy(value)
		assert.Error(t, err, value)
	}
	_, err := operation_setting.ParseTrialCreditPolicy(`{"enabled":false,"quota":100,"valid_days":3,"daily_budget":0,"total_budget":0}`)
	require.NoError(t, err)
}
