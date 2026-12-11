package application_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 这个结算作用域还从没有过运营余额、信用状况时停在各自的`未登记`格，与读不回分开——恢复动作不同：读不回等依赖
// 回来，没登过要等钱进来、由余额上调那封信重驱。认法按端口哨兵（适配器可以包一层），不读成零余额、零额度。
func TestANeverRegisteredBalanceOrStandingStopsOnItsOwnReason(t *testing.T) {
	prepaid := newHandler(t, requiredPolicy(t),
		&balanceDouble{err: fmt.Errorf("load: %w", ports.ErrOperationalBalanceNotRegistered)},
		&ledgerDouble{ledger: domain.NewFreezeLedger()}, estimating(t, 4_000))
	result, err := prepaid.Handle(context.Background(), command(t))
	if err != nil || result.Outcome() != application.ControlNotFormed || result.NotFormedReason() != application.BalanceNotRegistered {
		t.Fatalf("余额从没登过：outcome/reason = %q/%q err = %v, want CONTROL_NOT_FORMED/BALANCE_NOT_REGISTERED",
			result.Outcome(), result.NotFormedReason(), err)
	}

	unavailable := newHandler(t, requiredPolicy(t), &balanceDouble{err: errors.New("balance view down")},
		&ledgerDouble{ledger: domain.NewFreezeLedger()}, estimating(t, 4_000))
	if result, _ := unavailable.Handle(context.Background(), command(t)); result.NotFormedReason() != application.BalanceUnavailable {
		t.Fatalf("余额读不回：reason = %q, want BALANCE_UNAVAILABLE", result.NotFormedReason())
	}

	terms := newTermsHandler(t, &policyDouble{policy: methodPolicy(t, domain.TermsSettlement)}, authorized(t, 10_000),
		&creditDouble{err: ports.ErrCreditStandingNotRegistered},
		&exposureLedgerDouble{ledger: domain.NewCreditExposureLedger()}, estimating(t, 4_000))
	result, err = terms.Handle(context.Background(), command(t))
	if err != nil || result.Outcome() != application.ControlNotFormed || result.NotFormedReason() != application.CreditStandingNotRegistered {
		t.Fatalf("信用状况从没登过：outcome/reason = %q/%q err = %v, want CONTROL_NOT_FORMED/CREDIT_STANDING_NOT_REGISTERED",
			result.Outcome(), result.NotFormedReason(), err)
	}

	for _, reason := range []application.NotFormedReason{application.BalanceNotRegistered, application.CreditStandingNotRegistered} {
		if reason.String() == "" || reason.String() == application.BalanceUnavailable.String() ||
			reason.String() == application.CreditStandingUnavailable.String() {
			t.Fatalf("reason %d 没有自己的名字", reason)
		}
	}
}
