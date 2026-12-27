package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件证启用范围管住新登记（用户 2026-12-03 定）在本上下文的三处：结算账户、供应商应付账户、越权升级上限。门只拦登记册答
// `已登记`的那一笔——重放与冲突不问；被拒时交回 *CurrencyNotEnabledError，由进程级入口的事务壳回滚（真库那一层在
// cmd/parcel-settlement-register 证行确实没留）。

// enabledCurrenciesDouble 是 ports.EnabledCurrencies 的替身：列在 enabled 里的币种答启用着，其余答一句理由。
type enabledCurrenciesDouble struct {
	enabled map[string]bool
	err     error
	asked   []string
}

func (double *enabledCurrenciesDouble) CurrencyRefusal(_ context.Context, tenant domain.TenantID, currency domain.CurrencyCode) (string, error) {
	double.asked = append(double.asked, tenant.String()+"/"+currency.String())
	if double.err != nil {
		return "", double.err
	}
	if double.enabled[currency.String()] {
		return "", nil
	}
	return "币种 " + currency.String() + " 本公司还没有启用", nil
}

// catalogueRegisterDouble 一只替身顶四本读口登记册与越权上限册的写口：各口都答同一个落点。
type catalogueRegisterDouble struct {
	effect ports.CatalogueRegistrationEffect
}

func (double catalogueRegisterDouble) SaveSupplierAuditAuthority(context.Context, domain.TenantID, domain.SupplierAuditAuthorityRegistration, time.Time) (ports.CatalogueRegistrationEffect, error) {
	return double.effect, nil
}

func (double catalogueRegisterDouble) SaveSupplierPayableAccount(context.Context, domain.TenantID, domain.SupplierPayableAccountRegistration, time.Time) (ports.CatalogueRegistrationEffect, error) {
	return double.effect, nil
}

func (double catalogueRegisterDouble) SaveChargeConfirmationFacts(context.Context, domain.TenantID, domain.ChargeConfirmationFactRegistration, time.Time) (ports.CatalogueRegistrationEffect, error) {
	return double.effect, nil
}

func (double catalogueRegisterDouble) SaveAuditEscalationCeiling(context.Context, domain.TenantID, domain.AuditEscalationCeilingRegistration, time.Time) (ports.CatalogueRegistrationEffect, error) {
	return double.effect, nil
}

func expectCurrencyNotEnabled(t *testing.T, err error, mentions string) {
	t.Helper()
	var notEnabled *application.CurrencyNotEnabledError
	if !errors.As(err, &notEnabled) || notEnabled.Error() != mentions {
		t.Fatalf("err = %v，要 *CurrencyNotEnabledError 且说 %q", err, mentions)
	}
}

// Covers: 结算账户新登记的币种没启用即交回 *CurrencyNotEnabledError、不交信封；启用着的照常登记并交信封。重放与冲突不问门
// ——币种后来停用了，册上已有的账户照样答已存在、照样补它那一封信。读册失败是普通错误，不答成没启用。
func TestANewSettlementAccountNeedsItsCurrencyEnabled(t *testing.T) {
	enabled := &enabledCurrenciesDouble{enabled: map[string]bool{}}
	register := func(effect ports.SettlementAccountRegistrationEffect) (ports.SettlementAccountRegistrationEffect, int, error) {
		handoff := &accountHandoffDouble{}
		handler := newAccountHandler(t, accountRegisterDouble{effect: effect}, handoff).WithEnabledCurrencies(enabled)
		got, err := handler.Register(t.Context(), accountCommand(t))
		return got, len(handoff.intents), err
	}

	_, hands, err := register(ports.SettlementAccountRegistered)
	expectCurrencyNotEnabled(t, err, "币种 XTS 本公司还没有启用")
	if hands != 0 {
		t.Fatalf("被拒的登记交了 %d 份信封", hands)
	}
	if len(enabled.asked) != 1 || enabled.asked[0] != "tenant-a/XTS" {
		t.Fatalf("问门问的是 %v，要命令上的租户与账户的币种", enabled.asked)
	}

	enabled.asked = nil
	if effect, hands, err := register(ports.SettlementAccountReplay); err != nil || effect != ports.SettlementAccountReplay || hands != 1 {
		t.Fatalf("重放 = (%d, %d 封, %v)，要已存在并照常交信封", effect, hands, err)
	}
	if effect, _, err := register(ports.SettlementAccountConflict); err != nil || effect != ports.SettlementAccountConflict {
		t.Fatalf("冲突 = (%d, %v)，要照常答冲突", effect, err)
	}
	if len(enabled.asked) != 0 {
		t.Fatalf("重放与冲突不该问门，实问 %v", enabled.asked)
	}

	enabled.enabled["XTS"] = true
	if effect, hands, err := register(ports.SettlementAccountRegistered); err != nil || effect != ports.SettlementAccountRegistered || hands != 1 {
		t.Fatalf("启用之后 = (%d, %d 封, %v)，要已登记并交信封", effect, hands, err)
	}

	enabled.err = errors.New("registry unavailable")
	_, _, err = register(ports.SettlementAccountRegistered)
	var notEnabled *application.CurrencyNotEnabledError
	if err == nil || errors.As(err, &notEnabled) {
		t.Fatalf("读册失败 = %v，要普通错误而不是没启用", err)
	}
}

// Covers: 供应商应付账户与越权升级上限同一道门——新登记的币种没启用即交回 *CurrencyNotEnabledError，重放与冲突不问，启用之后登得上；
// 改一条已有的上限不问门。上限冲突交回 *StaleRegistrationError。
func TestNewPayableAccountsAndEscalationCeilingsNeedTheirCurrencyEnabled(t *testing.T) {
	tenant := mustAccountValue(t, domain.NewTenantID, "tenant-a")
	supplier := mustAccountValue(t, domain.NewSupplierPartyReference, "SUP-1")
	legalEntity := mustAccountValue(t, domain.NewLegalEntityReference, "LE-1")
	currency := mustAccountValue(t, domain.NewCurrencyCode, "XTS")
	payable, err := domain.NewSupplierPayableAccountRegistration(
		supplier, legalEntity, currency, mustAccountValue(t, domain.NewSettlementAccountID, "ACCT-1"))
	if err != nil {
		t.Fatalf("应付账户登记值：%v", err)
	}
	limit, err := domain.NewAuditEscalationCeiling(100_00)
	if err != nil {
		t.Fatalf("上限：%v", err)
	}
	ceiling, err := domain.NewAuditEscalationCeilingRegistration(supplier, legalEntity, currency, limit)
	if err != nil {
		t.Fatalf("上限登记值：%v", err)
	}

	enabled := &enabledCurrenciesDouble{enabled: map[string]bool{}}
	registrations := map[string]func(effect ports.CatalogueRegistrationEffect) (ports.CatalogueRegistrationEffect, error){
		"供应商应付账户": func(effect ports.CatalogueRegistrationEffect) (ports.CatalogueRegistrationEffect, error) {
			double := catalogueRegisterDouble{effect: effect}
			handler, err := application.NewRegisterSettlementCatalogueHandler(double, double, double, accountClock{at: accountRegisteredAt})
			if err != nil {
				t.Fatalf("handler: %v", err)
			}
			return handler.WithEnabledCurrencies(enabled).RegisterSupplierPayableAccount(t.Context(), tenant, payable)
		},
		"越权升级上限": func(effect ports.CatalogueRegistrationEffect) (ports.CatalogueRegistrationEffect, error) {
			handler, err := application.NewRegisterAuditEscalationCeilingHandler(
				catalogueRegisterDouble{effect: effect}, accountClock{at: accountRegisteredAt})
			if err != nil {
				t.Fatalf("handler: %v", err)
			}
			return handler.WithEnabledCurrencies(enabled).RegisterAuditEscalationCeiling(t.Context(), tenant, ceiling)
		},
	}
	for name, register := range registrations {
		t.Run(name, func(t *testing.T) {
			enabled.enabled, enabled.asked = map[string]bool{}, nil

			_, err := register(ports.CatalogueRegistered)
			expectCurrencyNotEnabled(t, err, "币种 XTS 本公司还没有启用")

			enabled.asked = nil
			for _, effect := range []ports.CatalogueRegistrationEffect{ports.CatalogueReplay, ports.CatalogueConflict} {
				got, err := register(effect)
				var stale *application.StaleRegistrationError
				if name == "越权升级上限" && effect == ports.CatalogueConflict {
					if !errors.As(err, &stale) {
						t.Fatalf("上限冲突 = (%d, %v)，要 *StaleRegistrationError", got, err)
					}
					continue
				}
				if err != nil || got != effect {
					t.Fatalf("落点 %d = (%d, %v)，要原样交回", effect, got, err)
				}
			}
			if len(enabled.asked) != 0 {
				t.Fatalf("重放与冲突不该问门，实问 %v", enabled.asked)
			}

			enabled.enabled["XTS"] = true
			if got, err := register(ports.CatalogueRegistered); err != nil || got != ports.CatalogueRegistered {
				t.Fatalf("启用之后 = (%d, %v)，要已登记", got, err)
			}
		})
	}

	seen, err := domain.NewSeenRevision(1)
	if err != nil {
		t.Fatal(err)
	}
	ceiling = ceiling.Seeing(seen)
	enabled.enabled, enabled.asked = map[string]bool{}, nil
	if got, err := registrations["越权升级上限"](ports.CatalogueRegistered); err != nil || got != ports.CatalogueRegistered || len(enabled.asked) != 0 {
		t.Fatalf("改停用币种的上限 = (%d, %v)，问了门 %v", got, err, enabled.asked)
	}
}
