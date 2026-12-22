package domain_test

import (
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: `AT-SA-116`、`AT-SA-117` 的目标面——客户赔付与追偿认可两格是可映射目标，名字与库面 CHECK、批文词表同字；
// 账户与费用之外的既有四格不动。
func TestClaimAmountTargetsAreMappableKinds(t *testing.T) {
	for kind, expected := range map[domain.SettlementTargetKind]struct {
		name  string
		funds domain.FundsFactKind
	}{
		domain.TargetCustomerCompensation:    {"CUSTOMER_COMPENSATION", domain.FundsPaymentConfirmed},
		domain.TargetRecoveryAcknowledgement: {"RECOVERY_ACKNOWLEDGEMENT", domain.FundsReceiptConfirmed},
	} {
		name := expected.name
		if kind.String() != name {
			t.Fatalf("%d.String() = %q，要 %q", kind, kind.String(), name)
		}
		if !kind.PointsAtClaimAmount() {
			t.Fatalf("%s 没被认成指向金额本体的一格", name)
		}
		fact := adoptedFact(t, expected.funds, 10000)
		if _, err := domain.MapFundsToTarget(fact,
			settlementValue(t, domain.NewMappingReference, "mapping-"+name), kind,
			settlementValue(t, domain.NewSettlementTargetReference, "amount-1"),
			settlementValue(t, domain.NewMappingBasisReference, "payment-instruction-1"),
			fundsAppliedAt); err != nil {
			t.Fatalf("映射到 %s 被拒：%v", name, err)
		}
	}
	for _, kind := range []domain.SettlementTargetKind{
		domain.TargetStatement, domain.TargetPayable, domain.TargetCreditNote, domain.TargetAccount,
		domain.TargetCollectedPrincipal,
	} {
		if kind.PointsAtClaimAmount() {
			t.Fatalf("%s 被认成了金额本体", kind)
		}
	}
	if domain.SettlementTargetKind(domain.TargetCollectedPrincipal+1).String() != "" {
		t.Fatal("封闭集合外多出一格带名字的目标")
	}
}

// Covers: UC-SA-005「默认不做应收应付净额抵销」在两格金额本体上的落法——指向它们的分配只能是借向；贷向（拿这条金额
// 去抵别的账）在形成门与读回门都立不成。
func TestAClaimAmountTargetTakesOnlyDebitAllocations(t *testing.T) {
	fact := adoptedFact(t, domain.FundsPaymentConfirmed, 10000)
	payable := mappingFor(t, fact, "mapping-payable", domain.TargetPayable, "payable-1")
	compensation := mappingFor(t, fact, "mapping-compensation", domain.TargetCustomerCompensation, "compensation-1")
	_, err := domain.ApplySettlement(fact,
		[]domain.FundsMapping{payable, compensation},
		[]domain.SettlementAllocation{
			{Mapping: payable.Mapping(), TargetKind: domain.TargetPayable, Target: payable.Target(),
				Direction: domain.AllocationDebit, AmountMinor: 9000},
			{Mapping: compensation.Mapping(), TargetKind: domain.TargetCustomerCompensation, Target: compensation.Target(),
				Direction: domain.AllocationCredit, AmountMinor: 3000},
		},
		settlementValue(t, domain.NewApplicationReference, "application-net"),
		settlementValue(t, domain.NewApplicationBasisReference, "offset-instruction-1"),
		fundsAppliedAt)
	if !errors.Is(err, domain.ErrInvalidApplication) {
		t.Fatalf("赔付贷向抵应付：err = %v，要 ErrInvalidApplication", err)
	}

	_, err = domain.RehydrateSettlementApplication(domain.RehydrateSettlementApplicationSpec{
		Application:  settlementValue(t, domain.NewApplicationReference, "application-net"),
		Fact:         fact.Fact(),
		Currency:     settlementValue(t, domain.NewCurrencyCode, "USD"),
		FactMinor:    10000,
		AppliedMinor: 6000,
		Allocations: []domain.SettlementAllocation{
			{Mapping: payable.Mapping(), TargetKind: domain.TargetPayable, Target: payable.Target(),
				Direction: domain.AllocationDebit, AmountMinor: 9000},
			{Mapping: compensation.Mapping(), TargetKind: domain.TargetCustomerCompensation, Target: compensation.Target(),
				Direction: domain.AllocationCredit, AmountMinor: 3000},
		},
		Basis:     settlementValue(t, domain.NewApplicationBasisReference, "offset-instruction-1"),
		AppliedAt: fundsAppliedAt,
	})
	if !errors.Is(err, domain.ErrInvalidApplication) {
		t.Fatalf("读回门放过了指向金额本体的贷向分配：err = %v", err)
	}
}

// Covers: 「核销余额按目标各自算」——一次核销分给同一条金额本体的多片按目标合计，按（格、引用）排序交回：锁按这个
// 顺序取，两笔并发核销不会互等成环；应付有上限，也在其中，借减贷。
func TestClaimTargetDemandsAreSummedPerTargetInLockOrder(t *testing.T) {
	fact := adoptedFact(t, domain.FundsPaymentConfirmed, 10000)
	compensationB := mappingFor(t, fact, "mapping-compensation-b", domain.TargetCustomerCompensation, "compensation-b")
	compensationA := mappingFor(t, fact, "mapping-compensation-a", domain.TargetCustomerCompensation, "compensation-a")
	payable := mappingFor(t, fact, "mapping-payable", domain.TargetPayable, "payable-1")
	debit := func(mapping domain.FundsMapping, amount int64) domain.SettlementAllocation {
		return domain.SettlementAllocation{Mapping: mapping.Mapping(), TargetKind: mapping.TargetKind(),
			Target: mapping.Target(), Direction: domain.AllocationDebit, AmountMinor: amount}
	}
	application, err := domain.ApplySettlement(fact,
		[]domain.FundsMapping{compensationB, compensationA, payable},
		[]domain.SettlementAllocation{
			debit(compensationB, 2000), debit(payable, 500),
			{Mapping: payable.Mapping(), TargetKind: domain.TargetPayable, Target: payable.Target(),
				Direction: domain.AllocationCredit, AmountMinor: 100},
			debit(compensationA, 1500), debit(compensationB, 700),
		},
		settlementValue(t, domain.NewApplicationReference, "application-1"),
		settlementValue(t, domain.NewApplicationBasisReference, "payment-instruction-1"),
		fundsAppliedAt)
	if err != nil {
		t.Fatalf("核销：%v", err)
	}

	demands := application.ClaimTargetDemands()
	want := []struct {
		kind   domain.SettlementTargetKind
		target string
		amount int64
	}{
		{domain.TargetPayable, "payable-1", 400},
		{domain.TargetCustomerCompensation, "compensation-a", 1500},
		{domain.TargetCustomerCompensation, "compensation-b", 2700},
	}
	if len(demands) != len(want) {
		t.Fatalf("demands = %+v，要 %d 条", demands, len(want))
	}
	for index, expected := range want {
		got := demands[index]
		if got.Key.Kind != expected.kind || got.Key.Target.String() != expected.target || got.AmountMinor != expected.amount {
			t.Fatalf("demands[%d] = %s/%s %d，要 %s/%s %d", index,
				got.Key.Kind, got.Key.Target, got.AmountMinor, expected.kind, expected.target, expected.amount)
		}
	}
}

// Covers: `AT-SA-108`、`AT-SA-109`、`AT-SA-110` 落在金额本体目标上——未核销是这条金额本体减去指向它、尚未撤销的
// 核销分配净额；本次分配不超过它即可落，超出即失衡（超额保持未分配，不吞进金额）；币种与付款不同停在待判断。
func TestAClaimTargetStandingAdmitsOnlyWithinItsOwnRemainder(t *testing.T) {
	usd := settlementValue(t, domain.NewCurrencyCode, "USD")
	eur := settlementValue(t, domain.NewCurrencyCode, "EUR")
	standing, err := domain.NewClaimTargetStanding(domain.TargetCustomerCompensation, usd, 5000, 3000)
	if err != nil {
		t.Fatalf("构造未核销面：%v", err)
	}
	if standing.RemainingMinor() != 2000 {
		t.Fatalf("remaining = %d，要 2000", standing.RemainingMinor())
	}
	if err := standing.Admit(usd, 2000); err != nil {
		t.Fatalf("恰好核完被拒：%v", err)
	}
	if err := standing.Admit(usd, 2001); !errors.Is(err, domain.ErrApplicationImbalance) {
		t.Fatalf("超出未核销：err = %v，要 ErrApplicationImbalance", err)
	}
	if err := standing.Admit(eur, 100); !errors.Is(err, domain.ErrCrossCurrencyApplication) {
		t.Fatalf("币种不同：err = %v，要 ErrCrossCurrencyApplication", err)
	}

	for name, build := range map[string]func() error{
		"金额本体非正": func() error {
			_, err := domain.NewClaimTargetStanding(domain.TargetCustomerCompensation, usd, 0, 0)
			return err
		},
		"已核销为负": func() error {
			_, err := domain.NewClaimTargetStanding(domain.TargetCustomerCompensation, usd, 5000, -1)
			return err
		},
		"已核销超过金额本体": func() error {
			_, err := domain.NewClaimTargetStanding(domain.TargetCustomerCompensation, usd, 5000, 5001)
			return err
		},
		"这一格没有上限": func() error {
			_, err := domain.NewClaimTargetStanding(domain.TargetStatement, usd, 5000, 0)
			return err
		},
		"币种缺席": func() error {
			_, err := domain.NewClaimTargetStanding(domain.TargetCustomerCompensation, domain.CurrencyCode{}, 5000, 0)
			return err
		},
	} {
		if err := build(); !errors.Is(err, domain.ErrInvalidClaimTargetStanding) {
			t.Fatalf("%s：err = %v，要 ErrInvalidClaimTargetStanding", name, err)
		}
	}
}

// Covers: 追偿认可会随对方改口往下降，降到已经收到的数以下时不算账不平：多收的是真收到的钱，这一条只是不再收新的核销。
func TestARecoveryAcknowledgementLoweredBelowWhatWasCollectedJustStopsTakingMore(t *testing.T) {
	usd := settlementValue(t, domain.NewCurrencyCode, "USD")
	standing, err := domain.NewClaimTargetStanding(domain.TargetRecoveryAcknowledgement, usd, 3000, 5000)
	if err != nil {
		t.Fatalf("认可降到已收以下：%v", err)
	}
	if standing.RemainingMinor() != 0 {
		t.Fatalf("remaining = %d，要 0", standing.RemainingMinor())
	}
	if err := standing.Admit(usd, 1); !errors.Is(err, domain.ErrApplicationImbalance) {
		t.Fatalf("收够了还收：err = %v，要 ErrApplicationImbalance", err)
	}
}

func recoveryAllocation(mapping domain.FundsMapping, direction domain.AllocationDirection, amount int64) domain.SettlementAllocation {
	return domain.SettlementAllocation{
		Mapping: mapping.Mapping(), TargetKind: mapping.TargetKind(), Target: mapping.Target(), Direction: direction, AmountMinor: amount,
	}
}

// Covers: 供应商认的追偿款有两条结法——它汇来的钱记借方，从付给它的款里扣下的记贷方；方向反了就不成立。扣下的那一条与被抵的应付
// 一起交回，供编排核对是不是同一家。
func TestARecoveryIsSettledByItsReceiptOrTakenOffASupplierPayment(t *testing.T) {
	receipt := adoptedFact(t, domain.FundsReceiptConfirmed, 3000)
	received := mappingFor(t, receipt, "mapping-received", domain.TargetRecoveryAcknowledgement, "RM-1")
	if _, err := applied(t, receipt, []domain.FundsMapping{received},
		recoveryAllocation(received, domain.AllocationDebit, 3000)); err != nil {
		t.Fatalf("对方汇来：%v", err)
	}
	if _, err := applied(t, receipt, []domain.FundsMapping{received},
		recoveryAllocation(received, domain.AllocationCredit, 3000)); !errors.Is(err, domain.ErrAllocationDirection) {
		t.Fatalf("汇来的记成贷方：err = %v", err)
	}

	payment := adoptedFact(t, domain.FundsPaymentConfirmed, 7000)
	payableB := mappingFor(t, payment, "mapping-payable-b", domain.TargetPayable, "PAYABLE-B")
	payableA := mappingFor(t, payment, "mapping-payable-a", domain.TargetPayable, "PAYABLE-A")
	deducted := mappingFor(t, payment, "mapping-deducted", domain.TargetRecoveryAcknowledgement, "RM-1")
	net, err := applied(t, payment, []domain.FundsMapping{payableB, payableA, deducted},
		recoveryAllocation(payableB, domain.AllocationDebit, 4000),
		recoveryAllocation(payableA, domain.AllocationDebit, 6000),
		recoveryAllocation(deducted, domain.AllocationCredit, 3000))
	if err != nil {
		t.Fatalf("从付款里扣：%v", err)
	}
	if net.AppliedMinor() != 7000 {
		t.Fatalf("付出去的净额 = %d，要 7000", net.AppliedMinor())
	}
	recoveries, payables := net.RecoveryDeductions()
	if len(recoveries) != 1 || recoveries[0].String() != "RM-1" || len(payables) != 2 || payables[0].String() != "PAYABLE-A" || payables[1].String() != "PAYABLE-B" {
		t.Fatalf("扣下的 = %v，被抵的应付 = %v", recoveries, payables)
	}
	if targets := net.RecoveryTargets(); len(targets) != 1 || targets[0].String() != "RM-1" {
		t.Fatalf("碰到的认可 = %v", targets)
	}
	if _, err := applied(t, payment, []domain.FundsMapping{payableA, deducted},
		recoveryAllocation(payableA, domain.AllocationDebit, 6000),
		recoveryAllocation(deducted, domain.AllocationDebit, 1000)); !errors.Is(err, domain.ErrAllocationDirection) {
		t.Fatalf("付款里把认可记成借方：err = %v", err)
	}
}

// Covers: 「不与客户赔付净额抵销」——供应商认的追偿款不能拿去少付客户的赔付：供应商赔不赔都不改变该给客户的数。
func TestARecoveryNeverReducesWhatACustomerIsPaid(t *testing.T) {
	payment := adoptedFact(t, domain.FundsPaymentConfirmed, 2000)
	compensation := mappingFor(t, payment, "mapping-compensation", domain.TargetCustomerCompensation, "compensation-1")
	recovery := mappingFor(t, payment, "mapping-recovery", domain.TargetRecoveryAcknowledgement, "RM-1")
	if _, err := applied(t, payment, []domain.FundsMapping{compensation, recovery},
		recoveryAllocation(compensation, domain.AllocationDebit, 5000),
		recoveryAllocation(recovery, domain.AllocationCredit, 3000)); !errors.Is(err, domain.ErrRecoveryOffAgainstCustomer) {
		t.Fatalf("拿供应商的赔款少付客户：err = %v，要 ErrRecoveryOffAgainstCustomer", err)
	}
}

func applied(
	t *testing.T, fact domain.ExternalFundsFact, mappings []domain.FundsMapping, allocations ...domain.SettlementAllocation,
) (domain.SettlementApplication, error) {
	t.Helper()
	return domain.ApplySettlement(fact, mappings, allocations,
		settlementValue(t, domain.NewApplicationReference, "application-recovery"),
		settlementValue(t, domain.NewApplicationBasisReference, "offset-instruction-1"), fundsAppliedAt)
}
