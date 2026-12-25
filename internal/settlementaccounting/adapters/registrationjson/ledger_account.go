package registrationjson

import (
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type ledgerAccountDocument struct {
	TenantID         string `json:"tenantId"`
	AccountCode      string `json:"accountCode"`
	Name             string `json:"name"`
	Category         string `json:"category"`
	BalanceDirection string `json:"balanceDirection"`
	ParentCode       string `json:"parentCode,omitempty"`
	Inactive         bool   `json:"inactive,omitempty"`
	SeenRevision     *int   `json:"seenRevision,omitempty"`
}

// LedgerAccountFromJSON 译装会计科目的一次登记。没写上级即一级科目；停用写 inactive，不写即在用。seenRevision 是照着
// 哪一版登的，见 domain.SeenRevision。
func LedgerAccountFromJSON(raw []byte) (domain.TenantID, domain.LedgerAccountRegistration, error) {
	var document ledgerAccountDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, domain.LedgerAccountRegistration{}, fmt.Errorf("会计科目登记输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, domain.LedgerAccountRegistration{}, fmt.Errorf("tenantId：%w", err)
	}
	code, err := domain.NewLedgerAccountCode(document.AccountCode)
	if err != nil {
		return domain.TenantID{}, domain.LedgerAccountRegistration{}, fmt.Errorf("accountCode：%w", err)
	}
	category, err := domain.LedgerAccountCategoryFromName(document.Category)
	if err != nil {
		return domain.TenantID{}, domain.LedgerAccountRegistration{}, fmt.Errorf("category：%w", err)
	}
	direction, err := domain.BalanceDirectionFromName(document.BalanceDirection)
	if err != nil {
		return domain.TenantID{}, domain.LedgerAccountRegistration{}, fmt.Errorf("balanceDirection：%w", err)
	}
	var parent domain.LedgerAccountCode
	if strings.TrimSpace(document.ParentCode) != "" {
		if parent, err = domain.NewLedgerAccountCode(document.ParentCode); err != nil {
			return domain.TenantID{}, domain.LedgerAccountRegistration{}, fmt.Errorf("parentCode：%w", err)
		}
	}
	registration, err := domain.NewLedgerAccountRegistration(code, document.Name, category, direction, parent, !document.Inactive)
	if err != nil {
		return domain.TenantID{}, domain.LedgerAccountRegistration{}, fmt.Errorf("accountCode：%w", err)
	}
	seen, err := seenRevision(document.SeenRevision)
	if err != nil {
		return domain.TenantID{}, domain.LedgerAccountRegistration{}, err
	}
	return tenant, registration.Seeing(seen), nil
}

func seenRevision(stated *int) (domain.SeenRevision, error) {
	if stated == nil {
		return domain.SeenRevision{}, nil
	}
	seen, err := domain.NewSeenRevision(*stated)
	if err != nil {
		return domain.SeenRevision{}, fmt.Errorf("seenRevision：%w", err)
	}
	return seen, nil
}

type chargeCodeLedgerAccountDocument struct {
	TenantID          string `json:"tenantId"`
	PricingChargeCode string `json:"pricingChargeCode"`
	Side              string `json:"side"`
	LedgerAccount     string `json:"ledgerAccount"`
	SeenRevision      *int   `json:"seenRevision,omitempty"`
}

// ChargeCodeLedgerAccountFromJSON 译装费用代码一头的科目：side 是 INCOME（收入科目）或 COST（成本科目）。
func ChargeCodeLedgerAccountFromJSON(raw []byte) (domain.TenantID, domain.ChargeCodeLedgerAccount, error) {
	var document chargeCodeLedgerAccountDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, domain.ChargeCodeLedgerAccount{}, fmt.Errorf("费用代码科目登记输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, domain.ChargeCodeLedgerAccount{}, fmt.Errorf("tenantId：%w", err)
	}
	code, err := domain.NewPricingChargeCode(document.PricingChargeCode)
	if err != nil {
		return domain.TenantID{}, domain.ChargeCodeLedgerAccount{}, fmt.Errorf("pricingChargeCode：%w", err)
	}
	side, err := domain.LedgerSideFromName(document.Side)
	if err != nil {
		return domain.TenantID{}, domain.ChargeCodeLedgerAccount{}, fmt.Errorf("side：%w", err)
	}
	account, err := domain.NewLedgerAccountCode(document.LedgerAccount)
	if err != nil {
		return domain.TenantID{}, domain.ChargeCodeLedgerAccount{}, fmt.Errorf("ledgerAccount：%w", err)
	}
	mapping, err := domain.NewChargeCodeLedgerAccount(code, side, account)
	if err != nil {
		return domain.TenantID{}, domain.ChargeCodeLedgerAccount{}, err
	}
	seen, err := seenRevision(document.SeenRevision)
	if err != nil {
		return domain.TenantID{}, domain.ChargeCodeLedgerAccount{}, err
	}
	return tenant, mapping.Seeing(seen), nil
}
