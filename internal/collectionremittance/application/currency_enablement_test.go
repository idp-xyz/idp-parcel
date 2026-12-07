package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/collectionremittance/application"
	"go.idp.xyz/idp-parcel/internal/collectionremittance/domain"
)

// enabledCurrenciesDouble 是 ports.EnabledCurrencies 的替身：enabled 为真答启用着，否则答一句理由。
type enabledCurrenciesDouble struct {
	enabled bool
	err     error
	asked   []string
}

func (double *enabledCurrenciesDouble) CurrencyRefusal(_ context.Context, tenant domain.TenantID, currency domain.CurrencyCode) (string, error) {
	double.asked = append(double.asked, tenant.String()+"/"+currency.String())
	if double.err != nil {
		return "", double.err
	}
	if double.enabled {
		return "", nil
	}
	return "币种 " + currency.String() + " 本公司还没有启用", nil
}

// Covers: 启用范围管住新登记（用户 2026-12-03 定）——接上门之后，新开的分户账币种租户没启用即交回 *CurrencyNotEnabledError、
// 账不落；启用之后开得出。册上已有这一本时不问门：币种后来停用了，重放照答已有结果。读册失败是未决，不答成没启用。
func TestANewSubledgerNeedsItsCurrencyEnabled(t *testing.T) {
	store := newStore()
	enabled := &enabledCurrenciesDouble{}
	deps := store.deps()
	deps.EnabledCurrencies = enabled
	handler := application.NewHandler(deps)
	command := application.OpenSubledgerCommand{Tenant: tenantID(t), Ledger: testSubledger(t)}
	currency := command.Ledger.Key().Currency().String()

	_, err := handler.OpenSubledger(t.Context(), command)
	var notEnabled *application.CurrencyNotEnabledError
	if !errors.As(err, &notEnabled) || notEnabled.Error() != "币种 "+currency+" 本公司还没有启用" {
		t.Fatalf("币种没启用 err = %v，要 *CurrencyNotEnabledError 并说币种 %s 还没有启用", err, currency)
	}
	if len(store.subledgers) != 0 {
		t.Fatalf("被拒的开立落了 %d 本账", len(store.subledgers))
	}
	if len(enabled.asked) != 1 || enabled.asked[0] != "SYN-T1/"+currency {
		t.Fatalf("问门问的是 %v，要命令上的租户与这本账的币种", enabled.asked)
	}

	enabled.err = errors.New("registry unavailable")
	if outcome, err := handler.OpenSubledger(t.Context(), command); outcome != application.OutcomeUndecided || err != nil {
		t.Fatalf("读册失败 = %s (%v)，要 UNDECIDED", outcome, err)
	}

	enabled.err, enabled.enabled = nil, true
	if outcome, err := handler.OpenSubledger(t.Context(), command); outcome != application.OutcomeRegistered || err != nil {
		t.Fatalf("启用之后 = %s (%v)，要 REGISTERED", outcome, err)
	}

	enabled.enabled, enabled.asked = false, nil
	if outcome, err := handler.OpenSubledger(t.Context(), command); outcome != application.OutcomeExisting || err != nil {
		t.Fatalf("币种停用后重放 = %s (%v)，要 EXISTING——门不拦已在册的账", outcome, err)
	}
	if len(enabled.asked) != 0 {
		t.Fatalf("已在册的账不该问门，实问 %v", enabled.asked)
	}
}
