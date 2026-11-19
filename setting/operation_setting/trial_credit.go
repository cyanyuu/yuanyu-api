package operation_setting

import (
	"errors"
	"sync/atomic"

	"github.com/QuantumNous/new-api/common"
)

const TrialCreditOptionKey = "TrialCreditSetting"

// TrialCreditPolicy is saved as one option so enabling a campaign and changing
// its limits never exposes a partially updated policy to claim requests.
type TrialCreditPolicy struct {
	Enabled          bool  `json:"enabled"`
	TurnstileEnabled bool  `json:"turnstile_enabled"`
	Quota            int   `json:"quota"`
	DailyQuotas      []int `json:"daily_quotas,omitempty"`
	ValidDays        int   `json:"valid_days"`
	DailyBudget      int64 `json:"daily_budget"`
	TotalBudget      int64 `json:"total_budget"`
}

var trialCreditPolicy atomic.Pointer[TrialCreditPolicy]

func GetTrialCreditPolicy() TrialCreditPolicy {
	if policy := trialCreditPolicy.Load(); policy != nil {
		copy := *policy
		copy.DailyQuotas = append([]int(nil), policy.DailyQuotas...)
		return copy
	}
	return TrialCreditPolicy{TurnstileEnabled: true, Quota: 50000, ValidDays: 3}
}

// ClaimSchedule preserves the original single-grant configuration format.
func (policy TrialCreditPolicy) ClaimSchedule() []int {
	if len(policy.DailyQuotas) != 0 {
		return append([]int(nil), policy.DailyQuotas...)
	}
	return []int{policy.Quota}
}

func ParseTrialCreditPolicy(value string) (TrialCreditPolicy, error) {
	var policy TrialCreditPolicy
	if err := common.UnmarshalJsonStr(value, &policy); err != nil {
		return policy, errors.New("Invalid trial credit settings")
	}
	if len(policy.DailyQuotas) > 30 || policy.ValidDays < 1 || policy.ValidDays > 365 ||
		policy.DailyBudget < 0 || policy.DailyBudget > common.MaxWalletQuota ||
		policy.TotalBudget < 0 || policy.TotalBudget > common.MaxWalletQuota {
		return policy, errors.New("Invalid trial credit settings")
	}
	var largest int64
	for _, quota := range policy.ClaimSchedule() {
		if quota <= 0 || quota > 2147483647 {
			return policy, errors.New("Invalid trial credit settings")
		}
		largest = max(largest, int64(quota))
	}
	if policy.DailyQuotas != nil && len(policy.DailyQuotas) == 0 {
		return policy, errors.New("Invalid trial credit settings")
	}
	if len(policy.DailyQuotas) > 0 {
		policy.Quota = policy.DailyQuotas[0]
	}
	if policy.Enabled && (policy.DailyBudget < largest || policy.TotalBudget < largest) {
		return policy, errors.New("Trial credit budgets must cover at least one claim")
	}
	return policy, nil
}

func UpdateTrialCreditPolicy(value string) error {
	policy, err := ParseTrialCreditPolicy(value)
	if err != nil {
		return err
	}
	trialCreditPolicy.Store(&policy)
	return nil
}
