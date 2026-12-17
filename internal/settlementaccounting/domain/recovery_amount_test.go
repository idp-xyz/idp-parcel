package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

var recoveryAt = time.Date(2026, 8, 12, 14, 0, 0, 0, time.UTC)

// recoveryOf 是照条款算出货损 8000、退运费 1200，并照着核定的一份。
func recoveryOf(t *testing.T, change func(*domain.RecoveryAmountDecision)) domain.RecoveryAmountDecision {
	t.Helper()
	computation := compute(t, domain.CompensationInput{
		Terms:           &domain.CompensationTerms{RuleVersion: "SYN-AGREEMENT-01/v2", Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 8000, FreightRefundBasisPoints: 10000},
		Loss:            domain.CompensationMoney{Currency: "CNY", AmountMinor: 10000},
		LossSource:      domain.CompensationLossDeclared,
		AccountCurrency: "CNY",
		Freight:         []domain.FreightCharge{{Charge: "SYN-COST-1", Currency: "CNY", NetMinor: 1200, Confirmed: true, SharedCount: 1}},
	})
	if !computation.Complete() || computation.GoodsMinor != 8000 || computation.FreightMinor != 1200 {
		t.Fatalf("夹具算出 %d + %d（%v）", computation.GoodsMinor, computation.FreightMinor, computation.Blocks)
	}
	decision := domain.RecoveryAmountDecision{
		Matter: settlementValue(t, domain.NewRecoveryMatterReference, "RM-1"), Parcel: settlementValue(t, domain.NewParcelReference, "SYN-PARCEL-1"),
		Counterparty: settlementValue(t, domain.NewRecoveryCounterpartyReference, "SYN-CARRIER-1"), Basis: "SYN-AGREEMENT-01/v2",
		LegalEntity: settlementValue(t, domain.NewLegalEntityReference, "SYN-LE-01"), Currency: settlementValue(t, domain.NewCurrencyCode, "CNY"),
		GoodsMinor: 8000, FreightMinor: 1200, Computation: computation, DecidedBy: "SYN-OPERATOR-1", DecidedAt: recoveryAt,
	}
	if change != nil {
		change(&decision)
	}
	return decision
}

// Covers: 照算出来的数核定不用写依据；货损是填的、与算的不同、改定都要；追零与原样再定不成立。
func TestARecoveryAmountNeedsAReasonOnceItLeavesTheTerms(t *testing.T) {
	first, err := domain.DecideRecoveryAmount(recoveryOf(t, nil), nil)
	if err != nil || first.Sequence() != 1 || first.TotalMinor() != 9200 {
		t.Fatalf("照算的核定 = 第 %d 次 %d（%v）", first.Sequence(), first.TotalMinor(), err)
	}
	withReason := func(goods int64) func(*domain.RecoveryAmountDecision) {
		return func(decision *domain.RecoveryAmountDecision) {
			decision.GoodsMinor, decision.Reason = goods, " 承运商只认一半 "
		}
	}
	for name, probe := range map[string]struct {
		change  func(*domain.RecoveryAmountDecision)
		earlier []domain.RecoveryAmount
		want    error
	}{
		"与算的不同没写依据": {func(decision *domain.RecoveryAmountDecision) { decision.GoodsMinor = 4000 }, nil, domain.ErrRecoveryAmountReasonMissing},
		"货损是填的没写依据": {func(decision *domain.RecoveryAmountDecision) {
			decision.Computation.LossSource = domain.CompensationLossEntered
		}, nil, domain.ErrRecoveryAmountReasonMissing},
		"改定没写依据": {func(decision *domain.RecoveryAmountDecision) { decision.FreightMinor = 0 }, []domain.RecoveryAmount{first}, domain.ErrRecoveryAmountReasonMissing},
		"原样再定一次": {withReason(8000), []domain.RecoveryAmount{first}, domain.ErrRecoveryAmountUnchanged},
		"定成零": {func(decision *domain.RecoveryAmountDecision) {
			decision.GoodsMinor, decision.FreightMinor, decision.Reason = 0, 0, "不追了"
		}, nil, domain.ErrRecoveryAmountNothing},
		"负数":    {withReason(-1), nil, domain.ErrInvalidRecoveryAmount},
		"没说凭什么": {func(decision *domain.RecoveryAmountDecision) { decision.Basis = " " }, nil, domain.ErrInvalidRecoveryAmount},
		"算的是别的币种": {func(decision *domain.RecoveryAmountDecision) {
			decision.Currency = settlementValue(t, domain.NewCurrencyCode, "USD")
		}, nil, domain.ErrInvalidRecoveryAmount},
		"接在别一项后面": {func(decision *domain.RecoveryAmountDecision) {
			decision.Matter, decision.GoodsMinor, decision.Reason = settlementValue(t, domain.NewRecoveryMatterReference, "RM-2"), 1, "依据"
		}, []domain.RecoveryAmount{first}, domain.ErrInvalidRecoveryAmount},
	} {
		if _, err := domain.DecideRecoveryAmount(recoveryOf(t, probe.change), probe.earlier); !errors.Is(err, probe.want) {
			t.Errorf("%s：err = %v，要 %v", name, err, probe.want)
		}
	}
	second, err := domain.DecideRecoveryAmount(recoveryOf(t, withReason(4000)), []domain.RecoveryAmount{first})
	if err != nil || second.Sequence() != 2 || second.TotalMinor() != 5200 || second.Reason() != "承运商只认一半" {
		t.Fatalf("改定 = 第 %d 次 %d %q（%v）", second.Sequence(), second.TotalMinor(), second.Reason(), err)
	}
}

// Covers: 收回认可归零仍立得住，它要留着先前认可时的币种与哪一次核定；缺了对方来函在哪、没说第几次答复的立不住。
func TestAWithdrawnAcknowledgementStillSaysWhatItWasAbout(t *testing.T) {
	decision := recoveryOf(t, nil)
	acknowledgement := domain.RecoveryAcknowledgement{
		Matter: decision.Matter, Response: 2, Parcel: decision.Parcel, Counterparty: decision.Counterparty, LegalEntity: decision.LegalEntity,
		Currency: decision.Currency, AmountSequence: 1, Reference: "SYN-LETTER-2", RespondedAt: recoveryAt,
	}
	if !acknowledgement.Valid() {
		t.Fatal("收回了认可的那一条立不住")
	}
	for name, change := range map[string]func(*domain.RecoveryAcknowledgement){
		"负数":      func(broken *domain.RecoveryAcknowledgement) { broken.AcknowledgedMinor = -1 },
		"没有来函":    func(broken *domain.RecoveryAcknowledgement) { broken.Reference = " " },
		"没说第几次答复": func(broken *domain.RecoveryAcknowledgement) { broken.Response = 0 },
		"没说哪次核定":  func(broken *domain.RecoveryAcknowledgement) { broken.AmountSequence = 0 },
	} {
		broken := acknowledgement
		change(&broken)
		if broken.Valid() {
			t.Errorf("%s 也立住了", name)
		}
	}
}
