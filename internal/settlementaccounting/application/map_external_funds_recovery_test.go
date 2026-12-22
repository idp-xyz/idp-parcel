package application_test

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// recoveryCollectionsDouble 记下编排为追偿认可多办的几件：锁了谁、问了哪几笔应付、交出了几封「收到多少」。
type recoveryCollectionsDouble struct {
	log      *[]string
	payables []string
	owedTo   map[string]string // 应付 → 供应商
	ackedBy  map[string]string // 追偿 → 供应商
	reported []string
	err      error
}

func newRecoveryCollections(log *[]string) *recoveryCollectionsDouble {
	return &recoveryCollectionsDouble{log: log, owedTo: map[string]string{}, ackedBy: map[string]string{}}
}

func (double *recoveryCollectionsDouble) LockRecoveryAcknowledgement(
	_ context.Context, _ domain.TenantID, target domain.SettlementTargetReference,
) error {
	if double.log != nil {
		*double.log = append(*double.log, "claim:RECOVERY_ACKNOWLEDGEMENT/"+target.String())
	}
	return double.err
}

func (double *recoveryCollectionsDouble) PayablesOwedToRecoveryCounterparty(
	_ context.Context, _ domain.TenantID, target domain.SettlementTargetReference, payables []domain.SettlementTargetReference,
) (bool, error) {
	same := len(payables) > 0
	for _, payable := range payables {
		double.payables = append(double.payables, payable.String())
		same = same && double.owedTo[payable.String()] == double.ackedBy[target.String()]
	}
	return same, double.err
}

func (double *recoveryCollectionsDouble) HandOffRecoveryCollected(
	_ context.Context, _ domain.TenantID, target domain.SettlementTargetReference, cause string, _ time.Time,
) error {
	double.reported = append(double.reported, target.String()+"@"+cause)
	return double.err
}

func offsetCommand(t *testing.T, payable string) application.ApplySettlementCommand {
	t.Helper()
	command := applyCommand(t)
	command.Application = "application-offset"
	command.MappingRefs = []string{"mapping-payable", "mapping-recovery"}
	command.Allocations = []application.AllocationDirective{
		{Mapping: "mapping-payable", TargetKind: domain.TargetPayable, Target: payable, Direction: domain.AllocationDebit, AmountMinor: 9000},
		{Mapping: "mapping-recovery", TargetKind: domain.TargetRecoveryAcknowledgement, Target: "RM-1", Direction: domain.AllocationCredit, AmountMinor: 4000},
	}
	return command
}

func offsetFixture(t *testing.T, payable string) *fundsFixture {
	t.Helper()
	fixture := newFundsFixture(t)
	fixture.claims.register("tenant-1", domain.TargetRecoveryAcknowledgement, "RM-1", "USD", 6000)
	fixture.claims.register("tenant-1", domain.TargetPayable, payable, "USD", 9000)
	fixture.recoveries.ackedBy["RM-1"] = "SYN-CARRIER-1"
	fixture.recoveries.owedTo["PAYABLE-1"] = "SYN-CARRIER-1"
	fixture.recoveries.owedTo["PAYABLE-OTHER"] = "SYN-CARRIER-2"
	if _, err := fixture.handler.AdoptFact(t.Context(), adoptCommand(t, domain.FundsPaymentConfirmed)); err != nil {
		t.Fatalf("adopt: %v", err)
	}
	for _, target := range []struct {
		mapping string
		kind    domain.SettlementTargetKind
		ref     string
	}{{"mapping-payable", domain.TargetPayable, payable}, {"mapping-recovery", domain.TargetRecoveryAcknowledgement, "RM-1"}} {
		result, err := fixture.handler.Map(t.Context(), claimMapCommand(t, target.mapping, target.kind, target.ref))
		mustFunds(t, result, err, application.FundsMapped, "映射 "+target.ref)
	}
	return fixture
}

// Covers: 供应商认的赔付从付给它的款里扣——应付记借方、认可记贷方，付出去的是净额；核完告诉追偿那一侧收到多少，撤销再告诉一次。
func TestARecoveryDeductedFromASupplierPaymentIsAppliedAndReported(t *testing.T) {
	fixture := offsetFixture(t, "PAYABLE-1")
	result, err := fixture.handler.Apply(t.Context(), offsetCommand(t, "PAYABLE-1"))
	mustFunds(t, result, err, application.SettlementApplied, "付 9000 扣 4000")
	record, _ := result.Application()
	if record.Application.AppliedMinor() != 5000 {
		t.Fatalf("付出去的净额 = %d，要 5000", record.Application.AppliedMinor())
	}
	if !slices.Equal(fixture.recoveries.payables, []string{"PAYABLE-1"}) {
		t.Fatalf("核对过的应付 = %v", fixture.recoveries.payables)
	}
	if _, err := fixture.handler.Reverse(t.Context(), application.ReverseApplicationCommand{
		TenantID: offsetCommand(t, "PAYABLE-1").TenantID, Application: "application-offset", Basis: "payment-returned-1",
		ReversedAt: fundsAppliedAt.Add(time.Hour),
	}); err != nil {
		t.Fatalf("撤销：%v", err)
	}
	want := []string{"RM-1@application-offset/applied", "RM-1@application-offset/reversed"}
	if !reflect.DeepEqual(fixture.recoveries.reported, want) {
		t.Fatalf("告诉追偿那一侧的 = %v，要 %v", fixture.recoveries.reported, want)
	}
}

// Covers: 甲认的赔付不能拿去少付乙——核销不成立，什么都不落，也不告诉追偿那一侧。
func TestARecoveryIsNeverDeductedFromAnotherSuppliersPayable(t *testing.T) {
	fixture := offsetFixture(t, "PAYABLE-OTHER")
	result, err := fixture.handler.Apply(t.Context(), offsetCommand(t, "PAYABLE-OTHER"))
	mustFunds(t, result, err, application.FundsNotAccepted, "从别家的应付里扣")
	if len(fixture.applications.records) != 0 || len(fixture.recoveries.reported) != 0 {
		t.Fatalf("没成立的核销落了 %d 行、交了 %v", len(fixture.applications.records), fixture.recoveries.reported)
	}
}

// Covers: 付给客户赔付的那笔钱里扣供应商的追偿款，答不受理并说清能抵什么。
func TestARecoveryDeductedFromACustomerCompensationIsNotAccepted(t *testing.T) {
	fixture := offsetFixture(t, "PAYABLE-1")
	fixture.claims.register("tenant-1", domain.TargetCustomerCompensation, "compensation-1", "USD", 9000)
	mapped, err := fixture.handler.Map(t.Context(), claimMapCommand(t, "mapping-compensation", domain.TargetCustomerCompensation, "compensation-1"))
	mustFunds(t, mapped, err, application.FundsMapped, "映射赔付")
	command := offsetCommand(t, "PAYABLE-1")
	command.MappingRefs = []string{"mapping-compensation", "mapping-recovery"}
	command.Allocations[0] = application.AllocationDirective{
		Mapping: "mapping-compensation", TargetKind: domain.TargetCustomerCompensation, Target: "compensation-1",
		Direction: domain.AllocationDebit, AmountMinor: 9000,
	}
	result, err := fixture.handler.Apply(t.Context(), command)
	mustFunds(t, result, err, application.FundsNotAccepted, "拿供应商的赔款少付客户")
	if len(fixture.applications.records) != 0 {
		t.Fatal("没成立的核销落了行")
	}
}

// Covers: 告诉追偿那一侧没写成，整笔退回：核了钱而那边不知道收到，那一项就永远停在等收款。
func TestAFailedCollectionReportRollsTheApplicationBack(t *testing.T) {
	fixture := newFundsFixture(t)
	fixture.claims.register("tenant-1", domain.TargetRecoveryAcknowledgement, "RM-1", "USD", 6000)
	if _, err := fixture.handler.AdoptFact(t.Context(), adoptCommand(t, domain.FundsReceiptConfirmed)); err != nil {
		t.Fatalf("adopt: %v", err)
	}
	mapped, err := fixture.handler.Map(t.Context(), claimMapCommand(t, "mapping-recovery", domain.TargetRecoveryAcknowledgement, "RM-1"))
	mustFunds(t, mapped, err, application.FundsMapped, "映射认可")
	fixture.recoveries.err = errors.New("outbox down")
	if _, err := fixture.handler.Apply(t.Context(), claimApplyCommand(t, "application-r", "mapping-recovery",
		domain.TargetRecoveryAcknowledgement, "RM-1", 1000)); err == nil {
		t.Fatal("交不出去却答已核销")
	}
}
