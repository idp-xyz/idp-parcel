package registrationjson

import (
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type finalOutcomeChargeRateDocument struct {
	TenantID string `json:"tenantId"`
	FeeItem  string `json:"feeItem"`
	Outcome  string `json:"outcome"`
	RateBps  *int   `json:"rateBps"`
	Basis    string `json:"basis"`
}

// FinalOutcomeChargeRateFromJSON 译装一版「没有签收的终局按几成收」。比例必填：零是「不收」，与没填不是一回事。
func FinalOutcomeChargeRateFromJSON(raw []byte) (domain.TenantID, domain.FinalOutcomeChargeRate, error) {
	fail := func(err error) (domain.TenantID, domain.FinalOutcomeChargeRate, error) {
		return domain.TenantID{}, domain.FinalOutcomeChargeRate{}, err
	}
	var document finalOutcomeChargeRateDocument
	if err := decodeStrict(raw, &document); err != nil {
		return fail(fmt.Errorf("终局计收比例登记输入不是本入口的形状：%w", err))
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return fail(fmt.Errorf("tenantId：%w", err))
	}
	feeItem, err := domain.NewFeeItemReference(document.FeeItem)
	if err != nil {
		return fail(fmt.Errorf("feeItem：%w", err))
	}
	outcome, err := domain.UndeliveredFinalBasis(document.Outcome)
	if err != nil {
		return fail(fmt.Errorf("outcome：%w", err))
	}
	if document.RateBps == nil {
		return fail(fmt.Errorf("rateBps：没填计收比例"))
	}
	rate, err := domain.NewFinalOutcomeChargeRate(feeItem, outcome, *document.RateBps, document.Basis)
	if err != nil {
		return fail(fmt.Errorf("rateBps 要在 0 到 %d 之间，basis 必填：%w", domain.MaxFinalOutcomeRateBps, err))
	}
	return tenant, rate, nil
}
