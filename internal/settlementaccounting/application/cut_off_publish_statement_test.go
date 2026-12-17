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
	statementCutOffAt  = time.Date(2026, 8, 31, 23, 59, 0, 0, time.UTC)
	statementPublishAt = time.Date(2026, 9, 1, 9, 0, 0, 0, time.UTC)
	statementNowAt     = time.Date(2026, 9, 1, 10, 0, 0, 0, time.UTC)
)

type statementStoreDouble struct {
	records map[string]ports.StatementRecord
	findErr error
	// calls 依次记下锁意图与按意图查的调用，钉住「先排队、再查重」的次序。
	calls []string
	// raceSaved 为真时下一次 Save 答已发布：模拟有人没在意图锁上排队就先写了库。
	raceSaved bool
}

func newStatementStore() *statementStoreDouble {
	return &statementStoreDouble{records: map[string]ports.StatementRecord{}}
}

func statementKey(key ports.StatementKey) string {
	return key.TenantID.String() + "|" + key.Number.String()
}

func (double *statementStoreDouble) FindOpenStatementCarryingCharge(
	_ context.Context,
	_ domain.TenantID,
	account domain.SettlementAccountID,
	charge domain.CustomerChargeID,
) (ports.StatementRecord, bool, error) {
	for _, record := range double.records {
		if record.Statement.Account() != account {
			continue
		}
		if _, _, voided := record.Statement.Voided(); voided {
			continue
		}
		if _, found := record.Statement.LineFor(charge); found {
			return record, true, nil
		}
	}
	return ports.StatementRecord{}, false, nil
}

func (double *statementStoreDouble) FindByKey(
	_ context.Context,
	key ports.StatementKey,
) (ports.StatementRecord, bool, error) {
	if double.findErr != nil {
		return ports.StatementRecord{}, false, double.findErr
	}
	record, found := double.records[statementKey(key)]
	return record, found, nil
}

func (double *statementStoreDouble) LockPublicationIntent(_ context.Context, intent ports.StatementPublicationIntent) error {
	double.calls = append(double.calls, "lock "+intent.Version.String())
	return nil
}

func sameIntent(record ports.StatementRecord, intent ports.StatementPublicationIntent) bool {
	return record.Key.TenantID == intent.TenantID && record.Statement.Account() == intent.Account &&
		record.Statement.Period() == intent.Period && record.DraftVersion == intent.Version
}

func (double *statementStoreDouble) FindByIntent(
	_ context.Context,
	intent ports.StatementPublicationIntent,
) (ports.StatementRecord, bool, error) {
	double.calls = append(double.calls, "find "+intent.Version.String())
	if double.findErr != nil {
		return ports.StatementRecord{}, false, double.findErr
	}
	for _, record := range double.records {
		if sameIntent(record, intent) {
			return record, true, nil
		}
	}
	return ports.StatementRecord{}, false, nil
}

func (double *statementStoreDouble) FindUnversionedInPeriod(
	_ context.Context,
	tenant domain.TenantID,
	account domain.SettlementAccountID,
	period domain.BillingPeriodReference,
) ([]ports.StatementRecord, error) {
	var legacy []ports.StatementRecord
	for _, record := range double.records {
		if record.Key.TenantID == tenant && record.Statement.Account() == account && record.Statement.Period() == period &&
			record.DraftVersion.String() == "" {
			legacy = append(legacy, record)
		}
	}
	return legacy, nil
}

func (double *statementStoreDouble) StatementNumberUsed(_ context.Context, tenant domain.TenantID, number string) (bool, error) {
	for _, record := range double.records {
		if record.Key.TenantID == tenant && record.Key.Number.String() == number {
			return true, nil
		}
	}
	return false, nil
}

// billingLockDouble 照 ports.ChargeBillingLock 读同一份对账单册：费用在一张未作废的已发布单上就算已出账。
type billingLockDouble struct {
	statements *statementStoreDouble
	err        error
	locks      []string
}

func (double *billingLockDouble) LockChargeBilling(
	_ context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
) (domain.StatementNumber, bool, error) {
	if double.err != nil {
		return domain.StatementNumber{}, false, double.err
	}
	double.locks = append(double.locks, charge.String())
	for _, record := range double.statements.records {
		if record.Key.TenantID != tenant {
			continue
		}
		if _, _, voided := record.Statement.Voided(); voided {
			continue
		}
		for _, line := range record.Statement.Lines() {
			if line.Charge == charge {
				return record.Key.Number, true, nil
			}
		}
	}
	return domain.StatementNumber{}, false, nil
}

func (double *statementStoreDouble) Save(
	_ context.Context,
	record ports.StatementRecord,
) (ports.StatementSaveOutcome, error) {
	if double.raceSaved {
		double.raceSaved = false
		return ports.StatementAlreadyPublished, nil
	}
	if _, exists := double.records[statementKey(record.Key)]; exists {
		return ports.StatementAlreadyPublished, nil
	}
	for _, existing := range double.records {
		if sameIntent(existing, ports.StatementPublicationIntent{
			TenantID: record.Key.TenantID, Account: record.Statement.Account(), Period: record.Statement.Period(), Version: record.DraftVersion,
		}) {
			return ports.StatementAlreadyPublished, nil
		}
	}
	double.records[statementKey(record.Key)] = record
	return ports.StatementSaved, nil
}

func (double *statementStoreDouble) Replace(
	_ context.Context,
	record ports.StatementRecord,
) (bool, error) {
	if _, exists := double.records[statementKey(record.Key)]; !exists {
		return false, nil
	}
	double.records[statementKey(record.Key)] = record
	return true, nil
}

type inclusionStoreDouble struct {
	records map[string]ports.InclusionRecord
	// withdrawn 按纳入键记下撤回的依据。照真册：撤回的那一行还在，只是不再占着「一笔调整只纳入一次」。
	withdrawn map[string]string
	findErr   error
}

func newInclusionStore() *inclusionStoreDouble {
	return &inclusionStoreDouble{records: map[string]ports.InclusionRecord{}, withdrawn: map[string]string{}}
}

func (double *inclusionStoreDouble) Withdraw(_ context.Context, key ports.InclusionKey, basis string, _ time.Time) (bool, error) {
	index := inclusionKey(key)
	if _, exists := double.records[index]; !exists {
		return false, nil
	}
	if _, already := double.withdrawn[index]; already {
		return false, nil
	}
	double.withdrawn[index] = basis
	return true, nil
}

// carries 答这笔调整有没有一笔没撤回的后续纳入。
func (double *inclusionStoreDouble) carries(adjustment domain.ChargeAdjustmentID) bool {
	for index, record := range double.records {
		if _, withdrawn := double.withdrawn[index]; withdrawn {
			continue
		}
		if included, has := record.Inclusion.Adjustment(); has && included == adjustment {
			return true
		}
	}
	return false
}

func inclusionKey(key ports.InclusionKey) string {
	return key.TenantID.String() + "|" + key.Inclusion.String()
}

func (double *inclusionStoreDouble) FindByKey(
	_ context.Context,
	key ports.InclusionKey,
) (ports.InclusionRecord, bool, error) {
	if double.findErr != nil {
		return ports.InclusionRecord{}, false, double.findErr
	}
	record, found := double.records[inclusionKey(key)]
	return record, found, nil
}

func (double *inclusionStoreDouble) Save(
	_ context.Context,
	record ports.InclusionRecord,
) (ports.InclusionSaveOutcome, error) {
	if _, exists := double.records[inclusionKey(record.Key)]; exists {
		return ports.InclusionAlreadyRecorded, nil
	}
	double.records[inclusionKey(record.Key)] = record
	return ports.InclusionSaved, nil
}

type disputeStoreDouble struct {
	records map[string]ports.DisputeRecord
	findErr error
	locked  []string
	// raceWinner 不为空时，下一次 Replace 先把它落成库上的那一份再答 false：读与写之间另一人先落了终局。
	raceWinner *ports.DisputeRecord
	// raceOpened 不为空时，下一次 Save 先把它落成库上的那一份再答已开立：读与写之间另一份同编号的登记先落了库。
	raceOpened *ports.DisputeRecord
}

func newDisputeStore() *disputeStoreDouble {
	return &disputeStoreDouble{records: map[string]ports.DisputeRecord{}}
}

func disputeKey(key ports.DisputeKey) string {
	return key.TenantID.String() + "|" + key.Dispute.String()
}

func (double *disputeStoreDouble) FindByKey(
	_ context.Context,
	key ports.DisputeKey,
) (ports.DisputeRecord, bool, error) {
	if double.findErr != nil {
		return ports.DisputeRecord{}, false, double.findErr
	}
	record, found := double.records[disputeKey(key)]
	return record, found, nil
}

func (double *disputeStoreDouble) LockRegistration(_ context.Context, key ports.DisputeKey) error {
	double.locked = append(double.locked, key.Dispute.String())
	return nil
}

func (double *disputeStoreDouble) DocumentNumberUsed(_ context.Context, tenant domain.TenantID, number string) (bool, error) {
	for _, record := range double.records {
		if issued, numbered := record.Numbering.Number(); record.Key.TenantID == tenant && numbered && issued.String() == number {
			return true, nil
		}
	}
	return false, nil
}

func (double *disputeStoreDouble) Save(
	_ context.Context,
	record ports.DisputeRecord,
) (ports.DisputeSaveOutcome, error) {
	if winner := double.raceOpened; winner != nil {
		double.raceOpened = nil
		double.records[disputeKey(record.Key)] = *winner
		return ports.DisputeAlreadyOpened, nil
	}
	if _, exists := double.records[disputeKey(record.Key)]; exists {
		return ports.DisputeAlreadyOpened, nil
	}
	double.records[disputeKey(record.Key)] = record
	return ports.DisputeSaved, nil
}

func (double *disputeStoreDouble) Replace(
	_ context.Context,
	record ports.DisputeRecord,
) (bool, error) {
	if _, exists := double.records[disputeKey(record.Key)]; !exists {
		return false, nil
	}
	if winner := double.raceWinner; winner != nil {
		double.raceWinner = nil
		double.records[disputeKey(record.Key)] = *winner
		return false, nil
	}
	double.records[disputeKey(record.Key)] = record
	return true, nil
}

type statementHandoffDouble struct {
	intents []ports.StatementIntent
	err     error
}

func (double *statementHandoffDouble) HandOffStatement(
	_ context.Context,
	intent ports.StatementIntent,
) error {
	if double.err != nil {
		return double.err
	}
	double.intents = append(double.intents, intent)
	return nil
}

type statementClock struct{ at time.Time }

func (clock statementClock) Now() time.Time { return clock.at }

type statementFixture struct {
	statements   *statementStoreDouble
	billing      *billingLockDouble
	forms        *attributionFormsDouble
	arrangements *arrangementsDouble
	charges      *chargeStoreDouble
	adjustments  *adjustmentViewDouble
	owed         *unbilledCompensationsDouble
	inclusions   *inclusionStoreDouble
	disputes     *disputeStoreDouble
	numbers      *documentNumbersDouble
	handoff      *statementHandoffDouble
	// clock 是编排读的那只时钟；用例可以往后拨（如客户提出异议在发布之后一天，登记只能更晚）。
	clock   *statementClock
	handler *application.CutOffPublishStatementHandler
}

func newStatementFixture(t *testing.T) *statementFixture {
	t.Helper()
	fixture := &statementFixture{
		statements:   newStatementStore(),
		forms:        newAttributionFormsDouble(),
		arrangements: newArrangementsDouble(),
		charges:      newChargeStore(),
		adjustments:  newAdjustmentView(),
		owed:         &unbilledCompensationsDouble{},
		inclusions:   newInclusionStore(),
		disputes:     newDisputeStore(),
		numbers:      newDocumentNumbers(),
		handoff:      &statementHandoffDouble{},
		clock:        &statementClock{at: statementNowAt},
	}
	fixture.billing = &billingLockDouble{statements: fixture.statements}
	handler, err := application.NewCutOffPublishStatementHandler(application.CutOffPublishStatementDeps{
		Statements:       fixture.statements,
		Charges:          fixture.charges,
		Billing:          fixture.billing,
		Attributions:     newAttributionJudge(t, fixture.forms, fixture.arrangements),
		AttributionDates: fixture.charges,
		Adjustments:      fixture.adjustments,
		Compensations:    fixture.owed,
		Inclusions:       fixture.inclusions,
		Disputes:         fixture.disputes,
		Numbers:          fixture.numbers,
		Arrangements:     fixture.arrangements,
		Downstream:       fixture.handoff,
		Clock:            fixture.clock,
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler = handler
	fixture.charges.charges["charge-A"] = confirmedStatementCharge(t, "charge-A", 12000)
	fixture.charges.charges["charge-B"] = confirmedStatementCharge(t, "charge-B", 8000)
	fixture.charges.charges["charge-late"] = confirmedStatementCharge(t, "charge-late", 3000)
	fixture.charges.charges["charge-estimated"] = estimatedOnlyCharge(t, "charge-estimated", 500)
	return fixture
}

// confirmedStatementCharge 是已确认、归属日 2026-08-30 的费用：落在 publishCommand 点名的本期里。
func confirmedStatementCharge(t *testing.T, id string, amount int64) domain.CustomerCharge {
	t.Helper()
	attributed, err := unattributedStatementCharge(t, id, amount).WithAttributionDate(
		domain.AttributionDate{Year: 2026, Month: time.August, Day: 30})
	if err != nil {
		t.Fatalf("attribute charge: %v", err)
	}
	return attributed
}

// unattributedStatementCharge 是确认时没判出归属日的已确认费用。来源发生时点 2026-08-31T17:30Z：在 UTC 是 8 月
// 31 日，在 Asia/Shanghai 已是 9 月 1 日。
func unattributedStatementCharge(t *testing.T, id string, amount int64) domain.CustomerCharge {
	t.Helper()
	charge, err := domain.FormCustomerCharge(domain.CustomerChargeSpec{
		ID:                 billValue(t, domain.NewCustomerChargeID, id),
		FeeItem:            billValue(t, domain.NewFeeItemReference, "fee-freight"),
		Evaluation:         billValue(t, domain.NewSellEvaluationReference, "sell-evaluation-1"),
		OriginalCurrency:   billValue(t, domain.NewCurrencyCode, "USD"),
		OriginalMinor:      amount,
		SettlementCurrency: billValue(t, domain.NewCurrencyCode, "USD"),
		SettlementMinor:    amount,
		Stage:              domain.ChargeProvisional,
		FormedAt:           statementCutOffAt.Add(-72 * time.Hour),
		SourceOccurredAt:   time.Date(2026, 8, 31, 17, 30, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("form charge: %v", err)
	}
	confirmed, err := charge.Confirm(
		registeredFacts(t),
		billValue(t, domain.NewConfirmationBasisReference, "delivery-confirmed-"+id),
		statementCutOffAt.Add(-24*time.Hour))
	if err != nil {
		t.Fatalf("confirm charge: %v", err)
	}
	return confirmed
}

func estimatedOnlyCharge(t *testing.T, id string, amount int64) domain.CustomerCharge {
	t.Helper()
	charge, err := domain.FormCustomerCharge(domain.CustomerChargeSpec{
		ID:                 billValue(t, domain.NewCustomerChargeID, id),
		FeeItem:            billValue(t, domain.NewFeeItemReference, "fee-freight"),
		Evaluation:         billValue(t, domain.NewSellEvaluationReference, "sell-evaluation-1"),
		OriginalCurrency:   billValue(t, domain.NewCurrencyCode, "USD"),
		OriginalMinor:      amount,
		SettlementCurrency: billValue(t, domain.NewCurrencyCode, "USD"),
		SettlementMinor:    amount,
		Stage:              domain.ChargeEstimated,
		FormedAt:           statementCutOffAt.Add(-72 * time.Hour),
	})
	if err != nil {
		t.Fatalf("form estimated charge: %v", err)
	}
	return charge
}

func publishCommand(t *testing.T) application.PublishStatementCommand {
	t.Helper()
	tenant, err := domain.NewTenantID("tenant-1")
	if err != nil {
		t.Fatalf("tenant: %v", err)
	}
	return application.PublishStatementCommand{
		TenantID:            tenant,
		Account:             "ACCOUNT/syn-1",
		Period:              "2026-08",
		Version:             "draft/v1",
		Currency:            "USD",
		ChargeIDs:           []string{"charge-A", "charge-B"},
		LastAttributionDate: "2026-08-31",
		DeclaredTotalMinor:  20000,
		CutOffAt:            statementCutOffAt,
		PublishedAt:         statementPublishAt,
	}
}

// Covers: `AT-SA-065`「申报总额与行勾稽不平即阻断，不修正为约等于」与 UC-SA-003
// 「截单快照只纳已确认费用」的编排面——费用从库读回（未确认 → CHARGE_NOT_CONFIRMED
// 业务负向）；`AT-SA-068`、`AT-SA-222` 编排半边：同一发布意图只发布一次，单号在发布时
// 取（ADR-0355 决定九），重放返原单原号、异集合答发布意图冲突（替代走作废+新意图）。
func TestAStatementPublishesOnlyConfirmedCharges(t *testing.T) {
	fixture := newStatementFixture(t)
	command := publishCommand(t)

	first, err := fixture.handler.Publish(context.Background(), command)
	if err != nil {
		t.Fatalf("publish: %v", err)
	}
	if first.Outcome() != application.StatementPublished {
		t.Fatalf("outcome = %q, want STATEMENT_PUBLISHED", first.Outcome())
	}
	record, _ := first.Statement()
	// 总额锚定本夹具：12000+8000（USD）。
	if record.Statement.TotalMinor() != 20000 {
		t.Fatalf("total = %d, want 20000", record.Statement.TotalMinor())
	}
	if len(fixture.handoff.intents) != 1 {
		t.Fatalf("intents = %d, want 1", len(fixture.handoff.intents))
	}

	t.Run("an imbalance blocks the publication", func(t *testing.T) {
		// 另起一套夹具：同一批费用已出账在 STMT-2026-08-001 上，再截就成了本期无费用。
		fresh := newStatementFixture(t)
		imbalanced := publishCommand(t)
		imbalanced.DeclaredTotalMinor = 19999
		result, err := fresh.handler.Publish(context.Background(), imbalanced)
		if err != nil {
			t.Fatalf("publish: %v", err)
		}
		if result.Outcome() != application.StatementImbalanceOutcome {
			t.Fatalf("outcome = %q, want STATEMENT_IMBALANCE（不修正为约等于）", result.Outcome())
		}
	})

	t.Run("an estimated charge cannot enter the cut-off", func(t *testing.T) {
		estimated := publishCommand(t)
		estimated.Version = "draft/v3"
		estimated.ChargeIDs = []string{"charge-A", "charge-estimated"}
		estimated.DeclaredTotalMinor = 12500
		result, err := fixture.handler.Publish(context.Background(), estimated)
		if err != nil {
			t.Fatalf("publish: %v", err)
		}
		if result.Outcome() != application.StatementChargeNotConfirmed {
			t.Fatalf("outcome = %q, want CHARGE_NOT_CONFIRMED（先确认再截单）", result.Outcome())
		}
	})

	t.Run("a replay returns the original statement", func(t *testing.T) {
		taken := len(fixture.numbers.requests)
		replay, err := fixture.handler.Publish(context.Background(), command)
		if err != nil {
			t.Fatalf("replay: %v", err)
		}
		if replay.Outcome() != application.StatementExistingResult {
			t.Fatalf("outcome = %q", replay.Outcome())
		}
		if again, _ := replay.Statement(); again.Key.Number != record.Key.Number || len(fixture.numbers.requests) != taken {
			t.Fatalf("重放答 %s、又取了 %d 次号：同一发布意图不得生成两个单号", again.Key.Number, len(fixture.numbers.requests)-taken)
		}
		if len(fixture.handoff.intents) != 2 {
			t.Fatalf("intents = %d（重放重发同一份）", len(fixture.handoff.intents))
		}
	})

	t.Run("a different cut-off set under the same intent is a conflict", func(t *testing.T) {
		taken := len(fixture.numbers.requests)
		flipped := publishCommand(t)
		flipped.ChargeIDs = []string{"charge-A"}
		flipped.DeclaredTotalMinor = 12000
		result, err := fixture.handler.Publish(context.Background(), flipped)
		if err != nil {
			t.Fatalf("conflict publish: %v", err)
		}
		if result.Outcome() != application.StatementPublicationIntentConflict || result.Outcome().String() != "PUBLICATION_INTENT_CONFLICT" {
			t.Fatalf("outcome = %q（替代走作废+新单号，不顶替快照）", result.Outcome())
		}
		if len(fixture.numbers.requests) != taken {
			t.Fatal("发布意图冲突不落单，却取了号")
		}
	})
}

// Covers: 发布口的`未受理`说出哪一格不成立——填单的人凭它改，而不是对着「内容不成立」一个词猜。
func TestARefusedPublicationSaysWhichFieldToFix(t *testing.T) {
	cases := map[string]struct {
		edit func(*application.PublishStatementCommand)
		want string
	}{
		"截单时间填了将来": {
			edit: func(command *application.PublishStatementCommand) {
				command.CutOffAt = command.PublishedAt.Add(time.Minute)
			},
			want: "截单时间晚于现在",
		},
		"费用不在册上": {
			edit: func(command *application.PublishStatementCommand) { command.ChargeIDs = []string{"charge-unknown"} },
			want: "charge-unknown 不在本公司的费用册上",
		},
		"归属日写错": {
			edit: func(command *application.PublishStatementCommand) { command.LastAttributionDate = "2026/08/31" },
			want: "YYYY-MM-DD",
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := newStatementFixture(t)
			command := publishCommand(t)
			tc.edit(&command)
			result, err := fixture.handler.Publish(context.Background(), command)
			if err != nil {
				t.Fatalf("publish: %v", err)
			}
			if result.Outcome() != application.StatementNotAccepted || !strings.Contains(result.Refusal(), tc.want) {
				t.Fatalf("outcome = %q refusal = %q, want SOURCE_NOT_ACCEPTED naming %q", result.Outcome(), result.Refusal(), tc.want)
			}
		})
	}
}

// Covers: `AT-SA-069`「依据作废整单：原单保留、依据必备、只作废一次；替代单用新身份」
// 的编排面——已作废重放返原不二废；无单可废未受理。
func TestVoidKeepsTheOriginalOnce(t *testing.T) {
	fixture := newStatementFixture(t)
	if _, err := fixture.handler.Publish(context.Background(), publishCommand(t)); err != nil {
		t.Fatalf("publish: %v", err)
	}
	tenant, _ := domain.NewTenantID("tenant-1")

	voided, err := fixture.handler.Void(context.Background(), application.VoidStatementCommand{
		TenantID: tenant,
		Number:   "STMT-2026-08-001",
		Basis:    "void-basis-1",
		VoidedAt: statementPublishAt.Add(time.Hour),
	})
	if err != nil {
		t.Fatalf("void: %v", err)
	}
	if voided.Outcome() != application.StatementVoidedOutcome {
		t.Fatalf("outcome = %q, want STATEMENT_VOIDED", voided.Outcome())
	}
	record, _ := voided.Statement()
	if _, _, isVoided := record.Statement.Voided(); !isVoided {
		t.Fatal("作废没有落在快照上")
	}

	t.Run("a second void replays to the original", func(t *testing.T) {
		again, err := fixture.handler.Void(context.Background(), application.VoidStatementCommand{
			TenantID: tenant,
			Number:   "STMT-2026-08-001",
			Basis:    "void-basis-2",
			VoidedAt: statementPublishAt.Add(2 * time.Hour),
		})
		if err != nil {
			t.Fatalf("second void: %v", err)
		}
		if again.Outcome() != application.StatementAlreadyVoided {
			t.Fatalf("outcome = %q, want ALREADY_VOIDED（只作废一次）", again.Outcome())
		}
		record, _ := again.Statement()
		basis, _, _ := record.Statement.Voided()
		if basis.String() != "void-basis-1" {
			t.Fatal("二废顶替了原作废依据")
		}
	})

	t.Run("voiding an absent statement is not accepted", func(t *testing.T) {
		result, err := fixture.handler.Void(context.Background(), application.VoidStatementCommand{
			TenantID: tenant,
			Number:   "STMT-2026-08-009",
			Basis:    "void-basis-1",
			VoidedAt: statementPublishAt.Add(time.Hour),
		})
		if err != nil {
			t.Fatalf("void absent: %v", err)
		}
		if result.Outcome() != application.StatementNotAccepted {
			t.Fatalf("outcome = %q", result.Outcome())
		}
	})
}

// Covers: `AT-SA-055` 后半「已发布对账单不改写，后到费用归后续账期并关联原账单」的
// 编排面——纳入原周期 → INCLUSION_BACKFILLS_PERIOD 业务负向；未确认的后到费用 →
// CHARGE_NOT_CONFIRMED；纳入幂等分重放/冲突并交意图。
func TestLateChargesGoToSubsequentPeriods(t *testing.T) {
	fixture := newStatementFixture(t)
	if _, err := fixture.handler.Publish(context.Background(), publishCommand(t)); err != nil {
		t.Fatalf("publish: %v", err)
	}
	tenant, _ := domain.NewTenantID("tenant-1")
	include := application.IncludeLateChargeCommand{
		TenantID:         tenant,
		Inclusion:        "inclusion-1",
		Number:           "STMT-2026-08-001",
		ChargeID:         "charge-late",
		SubsequentPeriod: "2026-09",
		IncludedAt:       statementPublishAt.Add(48 * time.Hour),
	}

	included, err := fixture.handler.IncludeLateCharge(context.Background(), include)
	if err != nil {
		t.Fatalf("include: %v", err)
	}
	if included.Outcome() != application.LateChargeIncluded {
		t.Fatalf("outcome = %q, want LATE_CHARGE_INCLUDED", included.Outcome())
	}
	if len(fixture.handoff.intents) != 2 {
		t.Fatalf("intents = %d, want 2（纳入也交下游）", len(fixture.handoff.intents))
	}

	t.Run("backfilling the original period is refused", func(t *testing.T) {
		backfill := include
		backfill.Inclusion = "inclusion-2"
		backfill.SubsequentPeriod = "2026-08"
		result, err := fixture.handler.IncludeLateCharge(context.Background(), backfill)
		if err != nil {
			t.Fatalf("backfill: %v", err)
		}
		if result.Outcome() != application.InclusionBackfillsOutcome {
			t.Fatalf("outcome = %q, want INCLUSION_BACKFILLS_PERIOD（已发布快照不回填）", result.Outcome())
		}
	})

	t.Run("an estimated late charge cannot be included", func(t *testing.T) {
		estimated := include
		estimated.Inclusion = "inclusion-3"
		estimated.ChargeID = "charge-estimated"
		result, err := fixture.handler.IncludeLateCharge(context.Background(), estimated)
		if err != nil {
			t.Fatalf("include estimated: %v", err)
		}
		if result.Outcome() != application.StatementChargeNotConfirmed {
			t.Fatalf("outcome = %q", result.Outcome())
		}
	})

	t.Run("a replay returns the original inclusion", func(t *testing.T) {
		replay, err := fixture.handler.IncludeLateCharge(context.Background(), include)
		if err != nil {
			t.Fatalf("replay: %v", err)
		}
		if replay.Outcome() != application.InclusionExistingResult {
			t.Fatalf("outcome = %q", replay.Outcome())
		}
	})
}

// Covers: UC-SA-003「客户异议是独立对象不改写对账单」的编排面——异议限单内行、金额
// 不越行（领域把门）；终局裁定不二裁（ErrDisputeResolved 哨兵分格）、待审可再裁。
func TestDisputesAreIndependentAndResolvedOnce(t *testing.T) {
	fixture := newStatementFixture(t)
	if _, err := fixture.handler.Publish(context.Background(), publishCommand(t)); err != nil {
		t.Fatalf("publish: %v", err)
	}
	tenant, _ := domain.NewTenantID("tenant-1")
	open := application.OpenDisputeCommand{
		TenantID:      tenant,
		Dispute:       "dispute-1",
		Number:        "STMT-2026-08-001",
		ChargeID:      "charge-A",
		DisputedMinor: 5000,
		Reason:        "service-not-rendered",
		OpenedAt:      statementPublishAt.Add(24 * time.Hour),
	}
	// 登记在客户提出之后：提出时刻不得晚于登记时刻（ADR-0354 决定一）。
	fixture.clock.at = statementPublishAt.Add(25 * time.Hour)

	opened, err := fixture.handler.OpenDispute(context.Background(), open)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if opened.Outcome() != application.DisputeOpened {
		t.Fatalf("outcome = %q, want DISPUTE_OPENED", opened.Outcome())
	}

	t.Run("a dispute cannot exceed the line amount", func(t *testing.T) {
		over := open
		over.Dispute = "dispute-2"
		over.DisputedMinor = 12001
		result, err := fixture.handler.OpenDispute(context.Background(), over)
		if err != nil {
			t.Fatalf("open over: %v", err)
		}
		if result.Outcome() != application.StatementNotAccepted {
			t.Fatalf("outcome = %q（异议金额不越行）", result.Outcome())
		}
	})

	t.Run("a pending review can be re-resolved but a final cannot", func(t *testing.T) {
		pending, err := fixture.handler.ResolveDispute(context.Background(), application.ResolveDisputeCommand{
			TenantID:   tenant,
			Dispute:    "dispute-1",
			Kind:       domain.DisputePendingReview,
			Basis:      "first-look",
			ResolvedAt: statementPublishAt.Add(48 * time.Hour),
		})
		if err != nil {
			t.Fatalf("resolve pending: %v", err)
		}
		if pending.Outcome() != application.DisputeResolvedOutcome {
			t.Fatalf("outcome = %q", pending.Outcome())
		}

		final, err := fixture.handler.ResolveDispute(context.Background(), application.ResolveDisputeCommand{
			TenantID:   tenant,
			Dispute:    "dispute-1",
			Kind:       domain.DisputeAccepted,
			Basis:      "evidence-verified",
			ResolvedAt: statementPublishAt.Add(72 * time.Hour),
		})
		if err != nil {
			t.Fatalf("resolve final: %v", err)
		}
		if final.Outcome() != application.DisputeResolvedOutcome {
			t.Fatalf("outcome = %q（待审可再裁）", final.Outcome())
		}

		again, err := fixture.handler.ResolveDispute(context.Background(), application.ResolveDisputeCommand{
			TenantID:   tenant,
			Dispute:    "dispute-1",
			Kind:       domain.DisputeRejected,
			Basis:      "second-thoughts",
			ResolvedAt: statementPublishAt.Add(96 * time.Hour),
		})
		if err != nil {
			t.Fatalf("resolve again: %v", err)
		}
		if again.Outcome() != application.DisputeAlreadyResolved {
			t.Fatalf("outcome = %q, want DISPUTE_ALREADY_RESOLVED（终局不二裁）", again.Outcome())
		}
	})
}

// Covers: AT-SA-228（编排半边）——同一争议标识的登记先在 LockRegistration 上排队再按标识查重（真库上的并发见 cmd/parcel-api
// 的 TestConcurrentRegistrationsOfOneDisputeAreJudgedByContent）。排了队仍在落库时撞上另一份：没取到号（时区未配置）时内容不同
// 答冲突、不带回对方那一份，内容相同答已存在；取到了号就交回错误让事务回滚，号随之释放（ADR-0355 决定三）。
func TestARegistrationLosingTheRaceIsJudgedByContent(t *testing.T) {
	fixture := newStatementFixture(t)
	if _, err := fixture.handler.Publish(context.Background(), publishCommand(t)); err != nil {
		t.Fatalf("publish: %v", err)
	}
	fixture.numbers.outcome = ports.DocumentNumberTimeZoneUnconfigured
	tenant, _ := domain.NewTenantID("tenant-1")
	command := func(id string, amount int64) application.OpenDisputeCommand {
		return application.OpenDisputeCommand{
			TenantID: tenant, Dispute: id, Number: "STMT-2026-08-001", ChargeID: "charge-A",
			DisputedMinor: amount, Reason: "weight", OpenedAt: statementPublishAt.Add(time.Hour),
		}
	}
	// 先在另一个夹具里开出「赢家」那一份，取它的记录（含内容摘要）当作并发先落库的那一份。
	winnerFixture := newStatementFixture(t)
	if _, err := winnerFixture.handler.Publish(context.Background(), publishCommand(t)); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name          string
		winnerAmount  int64
		loserAmount   int64
		want          application.StatementOutcome
		wantHasRecord bool
	}{
		{"不同金额", 100, 200, application.DisputeConflict, false},
		{"同内容", 300, 300, application.DisputeExistingResult, true},
	} {
		id := "dispute-race-" + tc.name
		won, err := winnerFixture.handler.OpenDispute(context.Background(), command(id, tc.winnerAmount))
		if err != nil || won.Outcome() != application.DisputeOpened {
			t.Fatalf("%s 赢家：%v %q", tc.name, err, won.Outcome())
		}
		winner, _ := won.Dispute()
		fixture.disputes.raceOpened = &winner
		lost, err := fixture.handler.OpenDispute(context.Background(), command(id, tc.loserAmount))
		if err != nil {
			t.Fatal(err)
		}
		if _, has := lost.Dispute(); lost.Outcome() != tc.want || has != tc.wantHasRecord {
			t.Fatalf("%s：outcome = %q，带回记录 %v", tc.name, lost.Outcome(), has)
		}
	}
	if !reflect.DeepEqual(fixture.disputes.locked, []string{"dispute-race-不同金额", "dispute-race-同内容"}) {
		t.Fatalf("登记前没有排队：%v", fixture.disputes.locked)
	}

	t.Run("a numbered registration losing the race rolls back", func(t *testing.T) {
		numbered := newStatementFixture(t)
		if _, err := numbered.handler.Publish(context.Background(), publishCommand(t)); err != nil {
			t.Fatal(err)
		}
		won, err := winnerFixture.handler.OpenDispute(context.Background(), command("dispute-race-numbered", 400))
		if err != nil || won.Outcome() != application.DisputeOpened {
			t.Fatalf("赢家：%v %q", err, won.Outcome())
		}
		winner, _ := won.Dispute()
		numbered.disputes.raceOpened = &winner
		if _, err := numbered.handler.OpenDispute(context.Background(), command("dispute-race-numbered", 400)); !errors.Is(err, application.ErrNumberedIssueInterrupted) {
			t.Fatalf("取了号又撞库：err = %v，要交回错误让事务回滚", err)
		}
	})
}

// Covers: AT-SA-229（编排半边）——读到未处理、写时另一人已落终局：答已处理并交回那一份终局，不答未受理；处理人记成操作证据，
// 登记人那一格不被处理改写。
func TestAResolutionLosingTheRaceToAFinalAnswersAlreadyResolved(t *testing.T) {
	fixture := newStatementFixture(t)
	if _, err := fixture.handler.Publish(context.Background(), publishCommand(t)); err != nil {
		t.Fatalf("publish: %v", err)
	}
	tenant, _ := domain.NewTenantID("tenant-1")
	opened, err := fixture.handler.OpenDispute(context.Background(), application.OpenDisputeCommand{
		TenantID: tenant, Dispute: "dispute-race", Number: "STMT-2026-08-001", ChargeID: "charge-A",
		DisputedMinor: 100, Reason: "weight", OpenedAt: statementPublishAt.Add(time.Hour), OperationEvidence: "OPERATOR/iss#clerk",
	})
	if err != nil || opened.Outcome() != application.DisputeOpened {
		t.Fatalf("open: %v %q", err, opened.Outcome())
	}
	record, _ := opened.Dispute()
	if record.OperationEvidence != "OPERATOR/iss#clerk" {
		t.Fatalf("登记人没记下：%+v", record)
	}

	winnerDispute, err := record.Dispute.Resolve(domain.DisputeRejected,
		billValue(t, domain.NewDisputeBasisReference, "first-finance"), statementPublishAt.Add(2*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	winner := record
	winner.Dispute = winnerDispute
	winner.ResolutionEvidence = "OPERATOR/iss#finance-a"
	fixture.disputes.raceWinner = &winner

	late, err := fixture.handler.ResolveDispute(context.Background(), application.ResolveDisputeCommand{
		TenantID: tenant, Dispute: "dispute-race", Kind: domain.DisputeAccepted, Basis: "second-finance",
		ResolvedAt: statementPublishAt.Add(3 * time.Hour), OperationEvidence: "OPERATOR/iss#finance-b",
	})
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	got, has := late.Dispute()
	kind, _, _, _ := got.Dispute.Resolution()
	if late.Outcome() != application.DisputeAlreadyResolved || !has || kind != domain.DisputeRejected ||
		got.ResolutionEvidence != "OPERATOR/iss#finance-a" || got.OperationEvidence != "OPERATOR/iss#clerk" {
		t.Fatalf("outcome = %q，交回 %+v", late.Outcome(), got)
	}
}

// Covers: ADR-0029（依赖故障归未决且指名等谁）、ADR-0031（写入代数封闭）与 ADR-0043
// （投递失败不翻结果、重放重发同一份）在本编排的恢复面；未决原因集封闭。
func TestStatementRecoveryDiscipline(t *testing.T) {
	t.Run("store failures are undecided with their reasons", func(t *testing.T) {
		fixture := newStatementFixture(t)
		fixture.statements.findErr = errors.New("store down")
		result, err := fixture.handler.Publish(context.Background(), publishCommand(t))
		if err != nil {
			t.Fatalf("publish: %v", err)
		}
		if result.UndecidedReason() != application.StatementStoreUnavailable {
			t.Fatalf("reason = %q", result.UndecidedReason())
		}

		chargeFixture := newStatementFixture(t)
		chargeFixture.charges.findErr = errors.New("charge store down")
		result, err = chargeFixture.handler.Publish(context.Background(), publishCommand(t))
		if err != nil {
			t.Fatalf("publish: %v", err)
		}
		if result.UndecidedReason() != application.StatementChargeStoreUnavailable {
			t.Fatalf("reason = %q", result.UndecidedReason())
		}
	})

	t.Run("a handoff failure keeps the outcome and is resent on replay", func(t *testing.T) {
		fixture := newStatementFixture(t)
		fixture.handoff.err = errors.New("downstream unavailable")
		first, err := fixture.handler.Publish(context.Background(), publishCommand(t))
		if err != nil {
			t.Fatalf("publish: %v", err)
		}
		if first.Outcome() != application.StatementPublished || first.StatementHandoffReference() == "" {
			t.Fatalf("outcome = %q handoff = %q（投递失败不翻结果）", first.Outcome(), first.StatementHandoffReference())
		}
		fixture.handoff.err = nil
		replay, err := fixture.handler.Publish(context.Background(), publishCommand(t))
		if err != nil {
			t.Fatalf("replay: %v", err)
		}
		if replay.StatementHandoffReference() != "" || len(fixture.handoff.intents) != 1 {
			t.Fatalf("intents = %d handoff = %q", len(fixture.handoff.intents), replay.StatementHandoffReference())
		}
	})

	t.Run("the undecided reason set is closed", func(t *testing.T) {
		labels := map[string]struct{}{}
		for _, reason := range []application.StatementUndecidedReason{
			application.StatementStoreUnavailable, application.StatementChargeStoreUnavailable,
			application.InclusionStoreUnavailable, application.DisputeStoreUnavailable,
			application.AdjustmentViewUnavailable, application.StatementAttributionViewUnavailable,
			application.StatementArrangementViewUnavailable,
		} {
			label := reason.String()
			if label == "" {
				t.Fatalf("reason %d has no label", reason)
			}
			labels[label] = struct{}{}
		}
		if len(labels) != 7 {
			t.Fatalf("labels collapsed into %d", len(labels))
		}
		if application.StatementUndecidedReason(len(labels)+1).String() != "" {
			t.Fatal("封闭集合之外的未决原因带了标签——封闭集合被悄悄放开")
		}
	})
}
