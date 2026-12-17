package postgres_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var recoveryDecidedAt = time.Date(2026, 8, 12, 14, 0, 0, 123000, time.UTC)

func recoveryDecision(t *testing.T, matter string, goods, freight int64) domain.RecoveryAmountDecision {
	t.Helper()
	return domain.RecoveryAmountDecision{
		Matter: saValue(t, domain.NewRecoveryMatterReference, matter), Parcel: saValue(t, domain.NewParcelReference, "SYN-PARCEL-1"),
		Counterparty: saValue(t, domain.NewRecoveryCounterpartyReference, "SYN-CARRIER-1"), Basis: "SYN-AGREEMENT-01/v2",
		LegalEntity: saValue(t, domain.NewLegalEntityReference, "SYN-LE-01"), Currency: saValue(t, domain.NewCurrencyCode, "USD"),
		GoodsMinor: goods, FreightMinor: freight, Computation: domain.CompensationComputation{Currency: "USD"},
		Reason: "合成依据", DecidedBy: "SYN-OPERATOR-1", DecidedAt: recoveryDecidedAt,
	}
}

func decidedRecovery(t *testing.T, matter string, goods, freight int64, earlier []domain.RecoveryAmount) domain.RecoveryAmount {
	t.Helper()
	amount, err := domain.DecideRecoveryAmount(recoveryDecision(t, matter, goods, freight), earlier)
	if err != nil {
		t.Fatalf("核定应追偿金额：%v", err)
	}
	return amount
}

func acknowledgedRecovery(t *testing.T, matter string, response, amountSequence int, acknowledged int64) domain.RecoveryAcknowledgement {
	t.Helper()
	return domain.RecoveryAcknowledgement{
		Matter: saValue(t, domain.NewRecoveryMatterReference, matter), Response: response,
		Parcel: saValue(t, domain.NewParcelReference, "SYN-PARCEL-1"), Counterparty: saValue(t, domain.NewRecoveryCounterpartyReference, "SYN-CARRIER-1"),
		LegalEntity: saValue(t, domain.NewLegalEntityReference, "SYN-LE-01"), Currency: saValue(t, domain.NewCurrencyCode, "USD"),
		AcknowledgedMinor: acknowledged, AmountSequence: amountSequence, Reference: "SYN-LETTER-1",
		RespondedAt: recoveryDecidedAt.Add(24 * time.Hour),
	}
}

// saveAcknowledgedRecovery 登一项主张 claimed、对方认可 acknowledged 的追偿。
func saveAcknowledgedRecovery(
	t *testing.T, ctx context.Context, store *adapter.RecoveryAmounts, tenant, matter string, claimed, acknowledged int64,
) error {
	t.Helper()
	if saved, err := store.SaveRecoveryAmount(ctx, saTenant(t, tenant), decidedRecovery(t, matter, claimed, 0, nil), recoveryDecidedAt); err != nil || saved != ports.RecoveryAmountSaved {
		return errors.Join(err, errors.New("应追偿金额没写成"))
	}
	_, err := store.RecordRecoveryAcknowledgement(ctx, saTenant(t, tenant), acknowledgedRecovery(t, matter, 1, 1, acknowledged), recoveryDecidedAt)
	return err
}

type recoveryRig struct {
	store   *adapter.RecoveryAmounts
	handoff *adapter.OutboxRecoveryHandoff
	db      *bentopg.DB
	pool    *pgxpool.Pool
}

func newRecoveryRig(t *testing.T) recoveryRig {
	t.Helper()
	rig := recoveryRig{pool: pgtest.Pool(t)}
	var err error
	if rig.db, err = bentopg.NewDB(rig.pool, bentopg.WithSchema(migrate.SchemaBento)); err != nil {
		t.Fatal(err)
	}
	if rig.store, err = adapter.NewRecoveryAmounts(rig.db); err != nil {
		t.Fatal(err)
	}
	store, err := outbox.NewStore(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	if rig.handoff, err = adapter.NewOutboxRecoveryHandoff(rig.db, store); err != nil {
		t.Fatal(err)
	}
	return rig
}

// Covers: 应追偿金额只增不改——各次核定按先后读回，连同当时怎么算的；同一次已有别人定过就什么都不写；他租户读不到；事务外不写。
func TestRecoveryAmountsKeepEveryDecision(t *testing.T) {
	rig := newRecoveryRig(t)
	tenant := saTenant(t, "tenant-a")
	first := decidedRecovery(t, "RM-1", 4000, 1200, nil)
	second := decidedRecovery(t, "RM-1", 5000, 1200, []domain.RecoveryAmount{first})

	if _, err := rig.store.SaveRecoveryAmount(t.Context(), tenant, first, recoveryDecidedAt); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外写核定：%v", err)
	}
	saWithin(t, rig.db.Transactor(), t.Context(), func(ctx context.Context) error {
		for _, step := range []struct {
			amount domain.RecoveryAmount
			want   ports.RecoveryAmountSaveOutcome
		}{{first, ports.RecoveryAmountSaved}, {second, ports.RecoveryAmountSaved}, {second, ports.RecoveryAmountSequenceTaken}} {
			if saved, err := rig.store.SaveRecoveryAmount(ctx, tenant, step.amount, recoveryDecidedAt); err != nil || saved != step.want {
				t.Fatalf("第 %d 次核定 = %d（%v），要 %d", step.amount.Sequence(), saved, err, step.want)
			}
		}
		return nil
	})
	amounts, err := rig.store.ListRecoveryAmounts(t.Context(), tenant, first.Matter())
	if err != nil || len(amounts) != 2 {
		t.Fatalf("读回 %d 次（%v），要两次", len(amounts), err)
	}
	latest := amounts[1]
	if latest.Sequence() != 2 || latest.TotalMinor() != 6200 || latest.Basis() != "SYN-AGREEMENT-01/v2" ||
		latest.Counterparty().String() != "SYN-CARRIER-1" || !latest.DecidedAt().Equal(recoveryDecidedAt) || latest.Computation().Currency != "USD" {
		t.Fatalf("读回变形：%+v", latest)
	}
	if foreign, err := rig.store.ListRecoveryAmounts(t.Context(), saTenant(t, "tenant-b"), first.Matter()); err != nil || len(foreign) != 0 {
		t.Fatalf("他租户读到了 %d 次（%v）", len(foreign), err)
	}
}

// Covers: 对方认可只有一条，改口改的是它；晚到的旧答复不盖过新的；收回认可归零而那一条还在。
func TestARecoveryAcknowledgementFollowsTheNewestResponse(t *testing.T) {
	rig := newRecoveryRig(t)
	tenant := saTenant(t, "tenant-a")
	matter := saValue(t, domain.NewRecoveryMatterReference, "RM-1")
	if _, found, err := rig.store.FindRecoveryAcknowledgement(t.Context(), tenant, matter); err != nil || found {
		t.Fatalf("没人认可过：found=%v err=%v", found, err)
	}
	record := func(response int, acknowledged int64, want bool) {
		t.Helper()
		saWithin(t, rig.db.Transactor(), t.Context(), func(ctx context.Context) error {
			written, err := rig.store.RecordRecoveryAcknowledgement(ctx, tenant, acknowledgedRecovery(t, "RM-1", response, 1, acknowledged), recoveryDecidedAt)
			if err != nil || written != want {
				t.Fatalf("第 %d 次答复 written=%v（%v），要 %v", response, written, err, want)
			}
			return nil
		})
	}
	saWithin(t, rig.db.Transactor(), t.Context(), func(ctx context.Context) error {
		return saveAcknowledgedRecovery(t, ctx, rig.store, "tenant-a", "RM-1", 10000, 6000)
	})
	record(3, 8000, true)
	record(2, 1000, false)
	record(3, 1000, false)
	standing, found, err := rig.store.FindRecoveryAcknowledgement(t.Context(), tenant, matter)
	if err != nil || !found || standing.AcknowledgedMinor != 8000 || standing.Response != 3 {
		t.Fatalf("认可 = %+v（found=%v err=%v），要第 3 次的 8000", standing, found, err)
	}
	record(4, 0, true)
	if standing, found, err = rig.store.FindRecoveryAcknowledgement(t.Context(), tenant, matter); err != nil || !found || standing.AcknowledgedMinor != 0 {
		t.Fatalf("收回认可之后 = %+v（found=%v err=%v）", standing, found, err)
	}
}

// Covers: 认可指着一次真核定过的金额——对方认的是我们没主张过的数，库面也不收。
func TestARecoveryAcknowledgementNeedsADecidedAmount(t *testing.T) {
	rig := newRecoveryRig(t)
	err := rig.db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		_, err := rig.store.RecordRecoveryAcknowledgement(ctx, saTenant(t, "tenant-a"), acknowledgedRecovery(t, "RM-1", 1, 1, 6000), recoveryDecidedAt)
		return err
	})
	if err == nil {
		t.Fatal("没核定过应追偿金额的认可溜进了库")
	}
}

// Covers: 「应追偿金额已核定」带齐追偿那一侧要记的，按那一项追偿分区；同一次核定重交还是同一封。
func TestADecidedRecoveryAmountIsHandedOffOnce(t *testing.T) {
	rig := newRecoveryRig(t)
	amount := decidedRecovery(t, "RM-1", 4000, 1200, nil)
	saWithin(t, rig.db.Transactor(), t.Context(), func(ctx context.Context) error {
		return errors.Join(
			rig.handoff.HandOffRecoveryAmount(ctx, saTenant(t, "tenant-a"), amount, recoveryDecidedAt),
			rig.handoff.HandOffRecoveryAmount(ctx, saTenant(t, "tenant-a"), amount, recoveryDecidedAt))
	})
	letters := recoveryLetters(t, rig.pool, "settlement-accounting.recovery-amount.decided")
	if len(letters) != 1 || letters[0]["matter"] != "RM-1" || letters[0]["totalMinor"] != float64(5200) || letters[0]["sequence"] != float64(1) || letters[0]["currency"] != "USD" {
		t.Fatalf("信 = %v", letters)
	}
}

// Covers: 收到多少是现算的合计，汇来的与从付款里扣下的都算；撤销之后再交一封，数跟着降。没核到的认可答零，不是读不到。
func TestWhatWasCollectedCountsReceiptsAndDeductionsAndFollowsReversals(t *testing.T) {
	rig := newRecoveryRig(t)
	tenant := saTenant(t, "tenant-a")
	target := saValue(t, domain.NewSettlementTargetReference, "RM-1")
	saWithin(t, rig.db.Transactor(), t.Context(), func(ctx context.Context) error {
		return saveAcknowledgedRecovery(t, ctx, rig.store, "tenant-a", "RM-1", 10000, 6000)
	})
	applications, err := adapter.NewSettlementApplications(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	received := recoveryApplication(t, "application-received", domain.FundsReceiptConfirmed, 2500)
	deducted := recoveryApplication(t, "application-deducted", domain.FundsPaymentConfirmed, 1500)
	saWithin(t, rig.db.Transactor(), t.Context(), func(ctx context.Context) error {
		if err := rig.handoff.HandOffRecoveryCollected(ctx, tenant, target, "none/applied", recoveryDecidedAt); err != nil {
			return err
		}
		for _, application := range []ports.SettlementApplicationRecord{received, deducted} {
			if _, err := applications.Save(ctx, application); err != nil {
				return err
			}
		}
		if err := rig.handoff.HandOffRecoveryCollected(ctx, tenant, target, "both/applied", recoveryDecidedAt.Add(time.Hour)); err != nil {
			return err
		}
		reversed, err := received.Application.Reverse(saValue(t, domain.NewApplicationBasisReference, "payment-returned-1"), fundsReversedAt)
		if err != nil {
			return err
		}
		received.Application = reversed
		if _, err := applications.Replace(ctx, received); err != nil {
			return err
		}
		return rig.handoff.HandOffRecoveryCollected(ctx, tenant, target, "received/reversed", recoveryDecidedAt.Add(2*time.Hour))
	})
	letters := recoveryLetters(t, rig.pool, "settlement-accounting.recovery-acknowledgement.collected")
	if len(letters) != 3 || letters[0]["collectedMinor"] != float64(0) || letters[1]["collectedMinor"] != float64(4000) || letters[2]["collectedMinor"] != float64(1500) {
		t.Fatalf("收到多少 = %v，要 0、4000、1500", letters)
	}
}

// Covers: 从付款里扣要核对是同一家、同一个责任法人——别家的应付、别的公司名下的应付、混进一笔不存在的，都答不是。
func TestARecoveryOnlyOffsetsPayablesOfTheSameSupplierAndLegalEntity(t *testing.T) {
	rig := newRecoveryRig(t)
	tenant := saTenant(t, "tenant-a")
	saWithin(t, rig.db.Transactor(), t.Context(), func(ctx context.Context) error {
		return saveAcknowledgedRecovery(t, ctx, rig.store, "tenant-a", "RM-1", 10000, 6000)
	})
	seedRecoveryPayable(t, rig.pool, "PAYABLE-1", "BILL-1", "SYN-CARRIER-1", "SYN-LE-01")
	seedRecoveryPayable(t, rig.pool, "PAYABLE-2", "BILL-2", "SYN-CARRIER-1", "SYN-LE-01")
	seedRecoveryPayable(t, rig.pool, "PAYABLE-OTHER", "BILL-3", "SYN-CARRIER-2", "SYN-LE-01")
	seedRecoveryPayable(t, rig.pool, "PAYABLE-ENTITY", "BILL-4", "SYN-CARRIER-1", "SYN-LE-02")
	target := saValue(t, domain.NewSettlementTargetReference, "RM-1")
	for _, probe := range []struct {
		payables []string
		want     bool
	}{
		{[]string{"PAYABLE-1", "PAYABLE-2"}, true}, {[]string{"PAYABLE-1", "PAYABLE-OTHER"}, false},
		{[]string{"PAYABLE-ENTITY"}, false}, {[]string{"PAYABLE-NEVER"}, false}, {nil, false},
	} {
		var payables []domain.SettlementTargetReference
		for _, payable := range probe.payables {
			payables = append(payables, saValue(t, domain.NewSettlementTargetReference, payable))
		}
		same, err := rig.handoff.PayablesOwedToRecoveryCounterparty(t.Context(), tenant, target, payables)
		if err != nil || same != probe.want {
			t.Fatalf("%v 能不能抵 = %v（%v），要 %v", probe.payables, same, err, probe.want)
		}
	}
}

// recoveryApplication 是一笔核到 RM-1 上的核销：汇来的记借方，从付款里扣的与一笔应付同付、记贷方。
func recoveryApplication(t *testing.T, id string, kind domain.FundsFactKind, amount int64) ports.SettlementApplicationRecord {
	t.Helper()
	fact := adoptedFactRecord(t, "tenant-a", "fact-"+id, kind, 8000)
	recovery := mappingRecord(t, "tenant-a", "mapping-"+id, fact.Fact, domain.TargetRecoveryAcknowledgement, "RM-1")
	mappings := []domain.FundsMapping{recovery.Mapping}
	direction := domain.AllocationDebit
	var allocations []domain.SettlementAllocation
	if kind == domain.FundsPaymentConfirmed {
		payable := mappingRecord(t, "tenant-a", "mapping-payable-"+id, fact.Fact, domain.TargetPayable, "PAYABLE-1")
		mappings, direction = append(mappings, payable.Mapping), domain.AllocationCredit
		allocations = append(allocations, domain.SettlementAllocation{Mapping: payable.Mapping.Mapping(), TargetKind: domain.TargetPayable,
			Target: payable.Mapping.Target(), Direction: domain.AllocationDebit, AmountMinor: 6000})
	}
	allocations = append(allocations, domain.SettlementAllocation{Mapping: recovery.Mapping.Mapping(), TargetKind: domain.TargetRecoveryAcknowledgement,
		Target: recovery.Mapping.Target(), Direction: direction, AmountMinor: amount})
	application, err := domain.ApplySettlement(fact.Fact, mappings, allocations, saValue(t, domain.NewApplicationReference, id),
		saValue(t, domain.NewApplicationBasisReference, "offset-instruction-1"), fundsAppliedAt)
	if err != nil {
		t.Fatalf("构造核销：%v", err)
	}
	return ports.SettlementApplicationRecord{
		Key:           ports.SettlementApplicationKey{TenantID: saTenant(t, "tenant-a"), Application: application.Application()},
		ContentDigest: "digest-" + id, Application: application, RecordedAt: fundsAppliedAt,
	}
}

func recoveryLetters(t *testing.T, pool *pgxpool.Pool, event string) []map[string]any {
	t.Helper()
	rows, err := pool.Query(t.Context(),
		`SELECT payload, partition_key FROM `+migrate.SchemaBento+`.outbox WHERE event_type = $1 ORDER BY occurred_at`, event)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	partitions := map[string]bool{}
	var letters []map[string]any
	for rows.Next() {
		var payload []byte
		var partition string
		if err := rows.Scan(&payload, &partition); err != nil {
			t.Fatal(err)
		}
		letter := map[string]any{}
		if err := json.Unmarshal(payload, &letter); err != nil {
			t.Fatal(err)
		}
		partitions[partition] = true
		letters = append(letters, letter)
	}
	if rows.Err() != nil || len(partitions) > 1 {
		t.Fatalf("同一项追偿的信落在 %d 个分区（%v）", len(partitions), rows.Err())
	}
	return letters
}

func seedRecoveryPayable(t *testing.T, pool *pgxpool.Pool, payable, bill, supplier, entity string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(),
		`INSERT INTO settlement_accounting.supplier_bill_reception
			(tenant_id, claim_id, claim_version, supplier_ref, legal_entity, period_ref, currency, content_digest, claim, matches,
			 audit_authority_configured, recorded_at)
		 VALUES ('tenant-a', $1, 'v1', $2, $3, 'SYN-PERIOD', 'USD', 'd', '{"received_at":"2026-08-01T00:00:00Z","lines":[{"ref":"LINE-1"}]}', '[{"line":"LINE-1"}]', true, now())`, bill, supplier, entity); err != nil {
		t.Fatalf("登账单 %s：%v", bill, err)
	}
	if _, err := pool.Exec(t.Context(),
		`INSERT INTO settlement_accounting.audited_payable
			(tenant_id, payable_id, claim_id, line_ref, expected_version, legal_entity, account_id, currency, amount_minor, auditor_ref,
			 audited_at, content_digest, recorded_at, document_number_absence)
		 VALUES ('tenant-a', $1, $2, 'LINE-1', 'v1', $3, 'SYN-ACCOUNT-1', 'USD', 6000, 'SYN-AUDITOR-1', now(), 'd', now(), 'NUMBERING_TIME_ZONE_NOT_CONFIGURED')`,
		payable, bill, entity); err != nil {
		t.Fatalf("登应付 %s：%v", payable, err)
	}
}

// 认可、交接与「锁住再核」都要在发起它们的那一笔里：脱开事务写，认可与它的依据、收款与它的通知就能只落一半。
func TestRecoveryWritesRefuseToRunOutsideATransaction(t *testing.T) {
	rig := newRecoveryRig(t)
	ctx, tenant := t.Context(), saTenant(t, "tenant-a")
	target := saValue(t, domain.NewSettlementTargetReference, "RM-1")
	store, err := adapter.NewRecoveryAmounts(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	letters, err := outbox.NewStore(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	handoff, err := adapter.NewOutboxRecoveryHandoff(rig.db, letters)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.RecordRecoveryAcknowledgement(ctx, tenant, acknowledgedRecovery(t, "RM-1", 1, 1, 4000), recoveryDecidedAt); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("事务外记认可：%v", err)
	}
	if err := handoff.HandOffRecoveryAmount(ctx, tenant, decidedRecovery(t, "RM-1", 4000, 0, nil), recoveryDecidedAt); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("事务外交出应追偿金额：%v", err)
	}
	if err := handoff.HandOffRecoveryCollected(ctx, tenant, target, "SYN-APPLICATION", recoveryDecidedAt); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("事务外交出收到多少：%v", err)
	}
	if err := handoff.LockRecoveryAcknowledgement(ctx, tenant, target); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("事务外锁认可：%v", err)
	}
}
