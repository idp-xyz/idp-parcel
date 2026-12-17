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

// unbilledCompensationsDouble 记下问的是哪一户：带错了户，别的客户的赔付就上了这张单。
type unbilledCompensationsDouble struct {
	owed  []domain.ClaimCompensation
	asked []string
	err   error
}

func (double *unbilledCompensationsDouble) ListUnbilledCompensations(
	_ context.Context, _ domain.TenantID, account domain.SettlementAccountID, currency domain.CurrencyCode,
) ([]domain.ClaimCompensation, error) {
	double.asked = append(double.asked, account.String()+"/"+currency.String())
	return double.owed, double.err
}

// owedCompensation 是一笔记进对账单的赔付，记在 publishCommand 那一户上。
func owedCompensation(t *testing.T, account, currency string, amount int64) domain.ClaimCompensation {
	t.Helper()
	claim, err := domain.NewCompensatedClaim("batch-1", "item-1")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := domain.NewSettlementScope(billValue(t, domain.NewLegalEntityReference, "legal-1"),
		billValue(t, domain.NewSettlementAccountID, account), billValue(t, domain.NewCurrencyCode, currency))
	if err != nil {
		t.Fatal(err)
	}
	compensation, _, err := domain.DecideClaimCompensation(domain.ClaimCompensationDecision{
		ID: billValue(t, domain.NewClaimCompensationID, "COMP-1"), Claim: claim, Reference: "CLM-1", Customer: "customer-1", Parcel: billValue(t, domain.NewParcelReference, "parcel-1"),
		ConclusionVersion: 1, Liability: domain.ClaimLiabilityEstablished, Scope: scope, GoodsMinor: amount, Method: domain.CompensationOffset,
		Computation: domain.CompensationComputation{Currency: currency}, Reason: "照凭据核定", DecidedBy: "syn-operator",
		DecidedAt: time.Date(2026, 9, 10, 0, 0, 0, 0, time.UTC),
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return compensation
}

// Covers: 还没出账的赔付随到点截单带走、抵减总额；这一期一笔费用都没有时照样出单，净额为负。手工点名的截单不带它。
func TestACycleCutCarriesTheCompensationsStillOwed(t *testing.T) {
	fixture := carryFixture(t)
	fixture.adjustments.unbilled = nil
	command := nextPeriodCommand(t)
	fixture.owed.owed = []domain.ClaimCompensation{owedCompensation(t, command.Account, command.Currency, 1200)}

	if result, err := fixture.handler.Publish(context.Background(), command); err != nil || result.Outcome() != application.StatementPublished {
		t.Fatalf("不要求随单带走：%v %q", err, result.Outcome())
	} else if record, _ := result.Statement(); len(record.Statement.CompensationLines()) != 0 || record.Statement.TotalMinor() != 3000 {
		t.Fatalf("不要求随单带走却带了赔付：%+v", record.Statement.CompensationLines())
	}
	if len(fixture.owed.asked) != 0 {
		t.Fatalf("不要求随单带走却去锁了赔付：%v", fixture.owed.asked)
	}

	fixture = carryFixture(t)
	fixture.adjustments.unbilled = nil
	fixture.owed.owed = []domain.ClaimCompensation{owedCompensation(t, command.Account, command.Currency, 1200)}
	command.CarryUnbilledAdjustments = true
	result, err := fixture.handler.Publish(context.Background(), command)
	if err != nil || result.Outcome() != application.StatementPublished {
		t.Fatalf("随单带走：%v %q", err, result.Outcome())
	}
	record, _ := result.Statement()
	if record.Statement.TotalMinor() != 1800 || len(record.Statement.CompensationLines()) != 1 ||
		record.Statement.CompensationLines()[0].Compensation.String() != "COMP-1" {
		t.Fatalf("总额 = %d，赔付行 = %+v，want 3000 − 1200", record.Statement.TotalMinor(), record.Statement.CompensationLines())
	}
	if len(fixture.owed.asked) != 1 || fixture.owed.asked[0] != command.Account+"/"+command.Currency {
		t.Fatalf("问的是 %v", fixture.owed.asked)
	}
}

func TestACutThatCannotReadTheCompensationsStaysUndecided(t *testing.T) {
	fixture := carryFixture(t)
	fixture.owed.err = errors.New("store down")
	command := nextPeriodCommand(t)
	command.CarryUnbilledAdjustments = true
	result, err := fixture.handler.Publish(context.Background(), command)
	if err == nil && result.Outcome() == application.StatementPublished {
		t.Fatal("读不出还欠客户的赔付，却照样出了单")
	}
}

// Covers: 本期没有费用也没有调整，只有还欠客户的赔付，到点照样截单。
func TestAClosingWithOnlyACompensationStillCuts(t *testing.T) {
	fixture := newCycleFixture(t, map[string][]ports.CycleCutCandidate{}, application.SettlementMomentAdmitted)
	fixture.ledger.last, _ = domain.ParseAttributionDate("2026-10-30")
	fixture.ledger.hasLast = true
	fixture.owed.owed = []domain.ClaimCompensation{owedCompensation(t, "SYN-ACCT-1", "CNY", 1200)}
	if _, err := fixture.handler.CutAccount(t.Context(), fixture.record); err == nil {
		t.Fatal("截单器替身答了未名的结果却没交回错误")
	}
	if len(fixture.cutter.commands) != 1 || !fixture.cutter.commands[0].CarryUnbilledAdjustments || fixture.cutter.commands[0].DeclaredTotalMinor != 0 {
		t.Fatalf("截单命令 = %+v，want 一份、随单带走、申报费用合计为零", fixture.cutter.commands)
	}
}
