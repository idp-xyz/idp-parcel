package application_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var (
	billArrivedAt  = time.Date(2026, 8, 12, 9, 0, 0, 0, time.UTC)
	billRecordedAt = time.Date(2026, 8, 12, 9, 30, 0, 0, time.UTC)
)

func billValue[T interface{ String() string }](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	built, err := construct(raw)
	if err != nil {
		t.Fatalf("construct %q: %v", raw, err)
	}
	return built
}

type billStoreDouble struct {
	records map[string]ports.BillReceptionRecord
	// numbers 是账单号册：租户|供应商|号 → 主张。locks 记排队的调用，钉住「先排队、再查号」。
	numbers     map[string]domain.BillClaimID
	locks       []string
	findErr     error
	saveErr     error
	saveResult  ports.BillSaveOutcome
	forceResult bool
	missNext    bool
	saves       int
}

func newBillStore() *billStoreDouble {
	return &billStoreDouble{records: map[string]ports.BillReceptionRecord{}, numbers: map[string]domain.BillClaimID{}}
}

func billNumberKey(tenant domain.TenantID, supplier domain.SupplierPartyReference, number domain.SupplierBillNumber) string {
	return tenant.String() + "|" + supplier.String() + "|" + number.String()
}

func (double *billStoreDouble) LockBillNumber(
	_ context.Context,
	_ domain.TenantID,
	_ domain.SupplierPartyReference,
	number domain.SupplierBillNumber,
	claim domain.BillClaimID,
) error {
	double.locks = append(double.locks, claim.String()+"#"+number.String())
	return nil
}

func (double *billStoreDouble) FindBillNumberHolder(
	_ context.Context,
	tenant domain.TenantID,
	supplier domain.SupplierPartyReference,
	number domain.SupplierBillNumber,
) (domain.BillClaimID, bool, error) {
	if double.findErr != nil {
		return domain.BillClaimID{}, false, double.findErr
	}
	holder, found := double.numbers[billNumberKey(tenant, supplier, number)]
	return holder, found, nil
}

func (double *billStoreDouble) FindClaimSupplier(
	_ context.Context,
	tenant domain.TenantID,
	claim domain.BillClaimID,
) (domain.SupplierPartyReference, bool, error) {
	if double.findErr != nil {
		return domain.SupplierPartyReference{}, false, double.findErr
	}
	for _, record := range double.records {
		if record.Key.TenantID == tenant && record.Key.Claim == claim {
			return record.Claim.Supplier(), true, nil
		}
	}
	return domain.SupplierPartyReference{}, false, nil
}

func (double *billStoreDouble) FindClaimBillNumber(
	_ context.Context,
	tenant domain.TenantID,
	claim domain.BillClaimID,
) (domain.SupplierPartyReference, domain.SupplierBillNumber, bool, error) {
	if double.findErr != nil {
		return domain.SupplierPartyReference{}, domain.SupplierBillNumber{}, false, double.findErr
	}
	for key, holder := range double.numbers {
		parts := strings.SplitN(key, "|", 3)
		if parts[0] == tenant.String() && holder == claim {
			supplier, err := domain.NewSupplierPartyReference(parts[1])
			if err != nil {
				return domain.SupplierPartyReference{}, domain.SupplierBillNumber{}, false, err
			}
			number, err := domain.NewSupplierBillNumber(parts[2])
			return supplier, number, err == nil, err
		}
	}
	return domain.SupplierPartyReference{}, domain.SupplierBillNumber{}, false, nil
}

func billStoreKey(key ports.BillReceptionKey) string {
	return key.TenantID.String() + "|" + key.Claim.String() + "|" + key.Version.String()
}

func (double *billStoreDouble) FindByKey(
	_ context.Context,
	key ports.BillReceptionKey,
) (ports.BillReceptionRecord, bool, error) {
	if double.findErr != nil {
		return ports.BillReceptionRecord{}, false, double.findErr
	}
	if double.missNext {
		double.missNext = false
		return ports.BillReceptionRecord{}, false, nil
	}
	record, found := double.records[billStoreKey(key)]
	return record, found, nil
}

func (double *billStoreDouble) Save(
	_ context.Context,
	record ports.BillReceptionRecord,
) (ports.BillSaveOutcome, error) {
	double.saves++
	if double.saveErr != nil {
		return ports.BillSaveOutcomeInvalid, double.saveErr
	}
	if double.forceResult {
		return double.saveResult, nil
	}
	if _, exists := double.records[billStoreKey(record.Key)]; exists {
		return ports.BillAlreadyRecorded, nil
	}
	double.records[billStoreKey(record.Key)] = record
	if number, numbered := record.Claim.BillNumber(); numbered {
		double.numbers[billNumberKey(record.Key.TenantID, record.Claim.Supplier(), number)] = record.Claim.Claim()
	}
	return ports.BillSaved, nil
}

type costViewDouble struct {
	costs map[string]domain.SupplierExpectedCost
	err   error
}

func (double *costViewDouble) LoadExpectedCost(
	_ context.Context,
	_ domain.TenantID,
	version domain.SupplierCostVersionID,
) (domain.SupplierExpectedCost, bool, error) {
	if double.err != nil {
		return domain.SupplierExpectedCost{}, false, double.err
	}
	cost, found := double.costs[version.String()]
	return cost, found, nil
}

// LoadExpectedCostSuccessor 照真册：回指这一版的那一版就是它的后继。
func (double *costViewDouble) LoadExpectedCostSuccessor(
	_ context.Context,
	_ domain.TenantID,
	version domain.SupplierCostVersionID,
) (domain.SupplierCostVersionID, bool, error) {
	for _, cost := range double.costs {
		if prior, corrects := cost.PriorVersion(); corrects && prior == version {
			return cost.Version(), true, nil
		}
	}
	return domain.SupplierCostVersionID{}, false, nil
}

// testAuditor 是夹具在审核授权册上登的那位操作者；审核命令默认由他提交。
const testAuditor = "issuer-1#auditor-1"

type authorityViewDouble struct {
	configured bool
	err        error
	// auditor 为空时答 testAuditor；给了就答它，用来看早先登的非操作者那一行。
	auditor string
	// approver 为空即没登升级审批人。
	approver string
}

func (double *authorityViewDouble) LoadSupplierAuditAuthority(
	_ context.Context,
	_ domain.TenantID,
	_ domain.SupplierPartyReference,
	_ domain.LegalEntityReference,
) (domain.SupplierAuditAuthority, bool, error) {
	if double.err != nil {
		return domain.SupplierAuditAuthority{}, false, double.err
	}
	if !double.configured {
		return domain.SupplierAuditAuthority{}, false, nil
	}
	value := double.auditor
	if value == "" {
		value = testAuditor
	}
	auditor, err := domain.NewAuditorReference(value)
	if err != nil {
		return domain.SupplierAuditAuthority{}, false, err
	}
	var approver domain.AuditorReference
	if double.approver != "" {
		if approver, err = domain.NewAuditorReference(double.approver); err != nil {
			return domain.SupplierAuditAuthority{}, false, err
		}
	}
	authority, err := domain.NewSupplierAuditAuthority(auditor, approver)
	return authority, true, err
}

// escalationCeilingDouble 在夹具里登记上限 12000，等于已匹配行的金额。等于上限仍在权限内。
// 这是测试替这一组供应商填的租户取值，生产代码没有这份默认。
type escalationCeilingDouble struct {
	configured bool
	ceiling    domain.AuditEscalationCeiling
	err        error
}

func (double *escalationCeilingDouble) LoadAuditEscalationCeiling(
	_ context.Context,
	_ domain.TenantID,
	_ domain.SupplierPartyReference,
	_ domain.LegalEntityReference,
	_ domain.CurrencyCode,
) (domain.AuditEscalationCeiling, bool, error) {
	if double.err != nil {
		return domain.AuditEscalationCeiling{}, false, double.err
	}
	if !double.configured {
		return domain.AuditEscalationCeiling{}, false, nil
	}
	return double.ceiling, true, nil
}

func fixtureEscalationCeiling(t *testing.T) domain.AuditEscalationCeiling {
	t.Helper()
	ceiling, err := domain.NewAuditEscalationCeiling(12_000)
	if err != nil {
		t.Fatalf("ceiling: %v", err)
	}
	return ceiling
}

type billHandoffDouble struct {
	intents []ports.SupplierBillHandoffIntent
	err     error
}

func (double *billHandoffDouble) HandOffSupplierBill(
	_ context.Context,
	intent ports.SupplierBillHandoffIntent,
) error {
	if double.err != nil {
		return double.err
	}
	double.intents = append(double.intents, intent)
	return nil
}

type billClock struct{ at time.Time }

func (clock billClock) Now() time.Time { return clock.at }

type billFixture struct {
	store        *billStoreDouble
	costs        *costViewDouble
	authority    *authorityViewDouble
	accounts     *accountViewDouble
	escalation   *escalationCeilingDouble
	payables     *payableStoreDouble
	decisions    *decisionStoreDouble
	creditNotes  *creditNoteStoreDouble
	numbers      *documentNumbersDouble
	arrangements *arrangementsDouble
	handoff      *billHandoffDouble
	handler      *application.ReceiveSupplierBillHandler
}

func newBillFixture(t *testing.T) *billFixture {
	t.Helper()
	fixture := &billFixture{
		store:        newBillStore(),
		costs:        &costViewDouble{costs: map[string]domain.SupplierExpectedCost{}},
		authority:    &authorityViewDouble{configured: true},
		accounts:     &accountViewDouble{configured: true},
		escalation:   &escalationCeilingDouble{configured: true, ceiling: fixtureEscalationCeiling(t)},
		payables:     newPayableStore(),
		decisions:    newDecisionStore(),
		creditNotes:  newCreditNoteStore(),
		numbers:      newDocumentNumbers(),
		arrangements: newArrangementsDouble(),
		handoff:      &billHandoffDouble{},
	}
	fixture.handler = application.NewReceiveSupplierBillHandler(application.ReceiveSupplierBillDeps{
		Receptions:   fixture.store,
		Costs:        fixture.costs,
		Successions:  fixture.costs,
		Authority:    fixture.authority,
		Accounts:     fixture.accounts,
		Escalation:   fixture.escalation,
		Payables:     fixture.payables,
		Decisions:    fixture.decisions,
		CreditNotes:  fixture.creditNotes,
		Numbers:      fixture.numbers,
		Arrangements: fixture.arrangements,
		Downstream:   fixture.handoff,
		Clock:        billClock{at: billRecordedAt},
	})
	fixture.costs.costs["cost/v1"] = fixtureExpectedCost(t, "cost/v1", 12000)
	fixture.costs.costs["cost/v2"] = fixtureExpectedCost(t, "cost/v2", 2500)
	return fixture
}

func fixtureExpectedCost(t *testing.T, version string, settlementMinor int64) domain.SupplierExpectedCost {
	t.Helper()
	return fixtureExpectedCostOf(t, version, settlementMinor, "partner-1")
}

// fixtureExpectedCostOf 照 fixtureExpectedCost 形成一份，供应商另给：证匹配门核供应商的用例要一份别家的成本（ADR-0358 决定二）。
func fixtureExpectedCostOf(t *testing.T, version string, settlementMinor int64, supplier string) domain.SupplierExpectedCost {
	t.Helper()
	occurrence, err := domain.NewTransportChargeOccurrence(
		billValue(t, domain.NewChargeOccurrenceID, "occurrence-1"),
		billValue(t, domain.NewOccurrenceReasonReference, "ACTUAL_FULFILLMENT"),
		billValue(t, domain.NewOccurrenceVersion, "occurrence/v1"),
		billArrivedAt.Add(-24*time.Hour),
	)
	if err != nil {
		t.Fatalf("new occurrence: %v", err)
	}
	cost, err := domain.FormSupplierExpectedCost(domain.SupplierExpectedCostSpec{
		Version:            billValue(t, domain.NewSupplierCostVersionID, version),
		Occurrence:         occurrence,
		FeeItem:            billValue(t, domain.NewFeeItemReference, "fee-linehaul"),
		RuleVersion:        billValue(t, domain.NewPurchaseRuleVersionReference, "purchase-rule/v1"),
		Agreement:          billValue(t, domain.NewSupplierAgreementReference, "agreement-1"),
		Supplier:           billValue(t, domain.NewSupplierPartyReference, supplier),
		Evaluation:         billValue(t, domain.NewBuyEvaluationReference, "buy-evaluation-1"),
		OriginalCurrency:   billValue(t, domain.NewCurrencyCode, "USD"),
		OriginalMinor:      settlementMinor,
		SettlementCurrency: billValue(t, domain.NewCurrencyCode, "USD"),
		SettlementMinor:    settlementMinor,
	})
	if err != nil {
		t.Fatalf("form expected cost: %v", err)
	}
	return cost
}

func billCommand(t *testing.T, claimID string) application.ReceiveSupplierBillCommand {
	t.Helper()
	return application.ReceiveSupplierBillCommand{
		TenantID: billValue(t, domain.NewTenantID, "tenant-1"),
		Claim: domain.SupplierBillClaimSpec{
			Claim:       billValue(t, domain.NewBillClaimID, claimID),
			Version:     billValue(t, domain.NewBillClaimVersion, claimID+"/v1"),
			Supplier:    billValue(t, domain.NewSupplierPartyReference, "partner-1"),
			LegalEntity: billValue(t, domain.NewLegalEntityReference, "legal-1"),
			Period:      billValue(t, domain.NewBillingPeriodReference, "period-2026-08"),
			Currency:    billValue(t, domain.NewCurrencyCode, "USD"),
			Lines: []domain.BillLine{
				{
					Line:         billValue(t, domain.NewBillLineReference, "line-1"),
					FeeItem:      billValue(t, domain.NewFeeItemReference, "fee-linehaul"),
					ClaimedMinor: 12000,
				},
				{
					Line:         billValue(t, domain.NewBillLineReference, "line-2"),
					FeeItem:      billValue(t, domain.NewFeeItemReference, "fee-fuel"),
					ClaimedMinor: 3000,
				},
			},
			ReceivedAt: billArrivedAt,
		},
		Directives: []application.LineMatchDirective{
			{
				Line:            billValue(t, domain.NewBillLineReference, "line-1"),
				Classification:  domain.LineMatched,
				ExpectedVersion: billValue(t, domain.NewSupplierCostVersionID, "cost/v1"),
			},
			{
				Line:            billValue(t, domain.NewBillLineReference, "line-2"),
				Classification:  domain.PriceVariance,
				ExpectedVersion: billValue(t, domain.NewSupplierCostVersionID, "cost/v2"),
				Basis:           billValue(t, domain.NewMatchBasisReference, "price-evidence-1"),
			},
		},
	}
}

// Covers: `AT-SA-082`/`AT-SA-083`/`AT-SA-087`——接收提交后逐行匹配并存（已匹配与价差
// 分开保留，争议不吞并无争议行）；记录形状上没有应付字段（匹配完成≠应付，审核另步）；
// 意图交出一份。
func TestABillIsReceivedWithPerLineMatches(t *testing.T) {
	recordType := reflect.TypeOf(ports.BillReceptionRecord{})
	for index := 0; index < recordType.NumField(); index++ {
		name := strings.ToLower(recordType.Field(index).Name)
		if strings.Contains(name, "payable") || strings.Contains(name, "payment") {
			t.Fatalf("BillReceptionRecord 携带 %q——接收记录就能被读成应付", recordType.Field(index).Name)
		}
	}

	fixture := newBillFixture(t)
	result, err := fixture.handler.Handle(context.Background(), billCommand(t, "bill-1"))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.Outcome() != application.BillReceived {
		t.Fatalf("outcome = %q, want BILL_RECEIVED", result.Outcome())
	}
	record, present := result.Record()
	if !present {
		t.Fatal("no record returned")
	}
	// 计数锚定本夹具：两行（12000 已匹配 + 3000 对 2500 价差，USD，账期 2026-08）。
	if len(record.Matches) != 2 {
		t.Fatalf("matches = %d, want 2", len(record.Matches))
	}
	if record.Matches[0].Classification() != domain.LineMatched ||
		record.Matches[1].Classification() != domain.PriceVariance {
		t.Fatalf("classifications = %q/%q", record.Matches[0].Classification(), record.Matches[1].Classification())
	}
	if record.Matches[1].VarianceMinor() != 500 {
		t.Fatalf("variance = %d, want +500", record.Matches[1].VarianceMinor())
	}
	if !record.AuditAuthorityConfigured || result.AuditUndecided() {
		t.Fatal("授权已配置却被读成审核未决")
	}
	if len(fixture.handoff.intents) != 1 {
		t.Fatalf("intents = %d, want 1", len(fixture.handoff.intents))
	}
}

// Covers: `AT-SA-092`「同一主张重复到达 → 返回原结果，不重复匹配或审核」与 `AT-SA-093`
// 「同一身份携带不同金额 → 版本冲突，不按最后到达覆盖」；投递失败不翻结果、重放重发
// 同一份（AT-SA-098 接收半程）。
func TestReplayConflictAndIntentRecovery(t *testing.T) {
	fixture := newBillFixture(t)
	fixture.handoff.err = errors.New("downstream unavailable")
	command := billCommand(t, "bill-1")

	first, err := fixture.handler.Handle(context.Background(), command)
	if err != nil {
		t.Fatalf("first handle: %v", err)
	}
	if first.Outcome() != application.BillReceived {
		t.Fatalf("outcome = %q（投递失败不翻结果）", first.Outcome())
	}
	if first.BillHandoffReference() == "" {
		t.Fatal("投递失败没有留下续办引用")
	}

	fixture.handoff.err = nil
	replay, err := fixture.handler.Handle(context.Background(), command)
	if err != nil {
		t.Fatalf("replay handle: %v", err)
	}
	if replay.Outcome() != application.BillExistingResult {
		t.Fatalf("outcome = %q, want EXISTING_RESULT", replay.Outcome())
	}
	if replay.BillHandoffReference() != "" || len(fixture.handoff.intents) != 1 {
		t.Fatalf("intents = %d handoff = %q（重放重发同一份）", len(fixture.handoff.intents), replay.BillHandoffReference())
	}
	if fixture.store.saves != 1 {
		t.Fatalf("saves = %d, want 1（重放不重复提交）", fixture.store.saves)
	}

	t.Run("a different content under the same identity is a version conflict", func(t *testing.T) {
		flipped := billCommand(t, "bill-1")
		flipped.Claim.Lines[0].ClaimedMinor = 99999
		result, err := fixture.handler.Handle(context.Background(), flipped)
		if err != nil {
			t.Fatalf("conflict handle: %v", err)
		}
		if result.Outcome() != application.BillVersionConflict {
			t.Fatalf("outcome = %q, want VERSION_CONFLICT", result.Outcome())
		}
		kept := fixture.store.records[billStoreKey(ports.BillReceptionKey{
			TenantID: flipped.TenantID, Claim: flipped.Claim.Claim, Version: flipped.Claim.Version,
		})]
		if kept.Claim.TotalClaimedMinor() != 15000 {
			t.Fatal("冲突覆盖了原主张")
		}
	})

	t.Run("a concurrent loser reads back the winner", func(t *testing.T) {
		fixture.store.missNext = true
		fixture.store.forceResult = true
		fixture.store.saveResult = ports.BillAlreadyRecorded
		loser, err := fixture.handler.Handle(context.Background(), command)
		if err != nil {
			t.Fatalf("loser handle: %v", err)
		}
		fixture.store.forceResult = false
		if loser.Outcome() != application.BillExistingResult {
			t.Fatalf("outcome = %q, want EXISTING_RESULT", loser.Outcome())
		}
	})
}

// Covers: 实例半边纪律「审核授权未配置即未决」——接收与匹配照常成立（机制半边），
// AuditUndecided 为真且记录上授权未配置；不虚构授权人、不默认放行、不铸应付。
func TestUnconfiguredAuditAuthorityLeavesAuditUndecided(t *testing.T) {
	fixture := newBillFixture(t)
	fixture.authority.configured = false

	result, err := fixture.handler.Handle(context.Background(), billCommand(t, "bill-1"))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.Outcome() != application.BillReceived {
		t.Fatalf("outcome = %q（接收是机制半边，照常成立）", result.Outcome())
	}
	if !result.AuditUndecided() {
		t.Fatal("授权未配置没有被读成审核未决——默认放行正是被禁止的那条路")
	}
	record, _ := result.Record()
	if record.AuditAuthorityConfigured {
		t.Fatal("记录把未配置写成了已配置")
	}
	if len(record.Matches) != 2 {
		t.Fatalf("matches = %d, want 2（匹配不因授权缺席而丢）", len(record.Matches))
	}
}

// Covers: `AT-SA-096`「答未配置（`BILL_UNDECIDED`，原因 `CONVERSION_UNCONFIGURED`）」与提交矛盾/依赖故障分格
// （ADR-0029）：跨币种 → 未决(CONVERSION_UNCONFIGURED)；指错预期成本版本 → 未受理；
// 预期成本视图故障 → 未决(EXPECTED_COST_UNAVAILABLE)；漏行裁决 → 未受理。都不落库。
func TestUndecidedAndNotAcceptedSplitByRecovery(t *testing.T) {
	t.Run("cross-currency stays undecided for configuration", func(t *testing.T) {
		fixture := newBillFixture(t)
		command := billCommand(t, "bill-1")
		command.Claim.Currency = billValue(t, domain.NewCurrencyCode, "EUR")
		result, err := fixture.handler.Handle(context.Background(), command)
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.BillUndecided {
			t.Fatalf("outcome = %q, want BILL_UNDECIDED", result.Outcome())
		}
		if result.UndecidedReason() != application.BillConversionUnconfigured {
			t.Fatalf("reason = %q, want CONVERSION_UNCONFIGURED", result.UndecidedReason())
		}
		if len(fixture.store.records) != 0 {
			t.Fatal("待判断的提交落了库")
		}
	})

	t.Run("a missing expected cost version is not accepted", func(t *testing.T) {
		fixture := newBillFixture(t)
		command := billCommand(t, "bill-1")
		command.Directives[0].ExpectedVersion = billValue(t, domain.NewSupplierCostVersionID, "cost/v9")
		result, err := fixture.handler.Handle(context.Background(), command)
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.BillNotAccepted {
			t.Fatalf("outcome = %q, want SOURCE_NOT_ACCEPTED", result.Outcome())
		}
	})

	t.Run("an unavailable cost view is undecided", func(t *testing.T) {
		fixture := newBillFixture(t)
		fixture.costs.err = errors.New("view down")
		result, err := fixture.handler.Handle(context.Background(), billCommand(t, "bill-1"))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.BillUndecided || result.UndecidedReason() != application.BillExpectedCostUnavailable {
			t.Fatalf("outcome = %q reason = %q", result.Outcome(), result.UndecidedReason())
		}
	})

	// Covers: AT-SA-225——同一行两条裁决：条数对得上也不收，否则另一行没有匹配、事后审核它只答未受理。
	t.Run("two directives on one line are not accepted", func(t *testing.T) {
		fixture := newBillFixture(t)
		command := billCommand(t, "bill-1")
		command.Directives[1] = command.Directives[0]
		result, err := fixture.handler.Handle(context.Background(), command)
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.BillNotAccepted || len(fixture.store.records) != 0 {
			t.Fatalf("outcome = %q 落库 %d，want 未受理、不落库", result.Outcome(), len(fixture.store.records))
		}
	})

	t.Run("a line without a directive is not accepted", func(t *testing.T) {
		fixture := newBillFixture(t)
		command := billCommand(t, "bill-1")
		command.Directives = command.Directives[:1]
		result, err := fixture.handler.Handle(context.Background(), command)
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.BillNotAccepted {
			t.Fatalf("outcome = %q; 漏行会让未匹配金额凭空消失", result.Outcome())
		}
		if len(fixture.store.records) != 0 || len(fixture.handoff.intents) != 0 {
			t.Fatal("未受理的提交落了库或交了意图")
		}
	})

	t.Run("a store failure is undecided with its reason", func(t *testing.T) {
		fixture := newBillFixture(t)
		fixture.store.findErr = errors.New("store down")
		result, err := fixture.handler.Handle(context.Background(), billCommand(t, "bill-1"))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.BillUndecided || result.UndecidedReason() != application.BillStoreUnavailable {
			t.Fatalf("outcome = %q reason = %q", result.Outcome(), result.UndecidedReason())
		}
	})

	t.Run("an unexpected save outcome is a programming error", func(t *testing.T) {
		fixture := newBillFixture(t)
		fixture.store.forceResult = true
		fixture.store.saveResult = ports.BillSaveOutcome(99)
		if _, err := fixture.handler.Handle(context.Background(), billCommand(t, "bill-1")); !errors.Is(err, application.ErrUnexpectedBillSave) {
			t.Fatalf("error = %v, want ErrUnexpectedBillSave", err)
		}
	})

	t.Run("the undecided reason set is closed", func(t *testing.T) {
		labels := map[string]struct{}{}
		for _, reason := range []application.BillUndecidedReason{
			application.BillStoreUnavailable, application.BillExpectedCostUnavailable, application.BillConversionUnconfigured,
		} {
			label := reason.String()
			if label == "" {
				t.Fatalf("reason %d has no label", reason)
			}
			labels[label] = struct{}{}
		}
		if len(labels) != 3 {
			t.Fatalf("labels collapsed into %d", len(labels))
		}
		if application.BillUndecidedReason(len(labels)+1).String() != "" {
			t.Fatal("第四个未决原因带了标签——封闭集合被悄悄放开")
		}
	})
}
