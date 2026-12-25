package postgres_test

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件对真实 PostgreSQL 16 钉赔付核定册：一次核定连同怎么算的往返不变形，它走到哪（等进对账单、已上单、待付、已付、被替掉）
// 从对账单行与资金核销现算，作废与撤销之后随之退回。

var compensationDecidedAt = time.Date(2026, 8, 10, 8, 0, 0, 0, time.UTC)

// decisionOn 是记在 ACCOUNT/syn-1 上的一次核定的输入，item 指名批次 claim-batch-1 里的哪一项。
func decisionOn(t *testing.T, id, item string, goods int64, method domain.CompensationMethod) domain.ClaimCompensationDecision {
	t.Helper()
	claim, err := domain.NewCompensatedClaim("claim-batch-1", item)
	if err != nil {
		t.Fatal(err)
	}
	scope, err := domain.NewSettlementScope(saValue(t, domain.NewLegalEntityReference, "LEGAL-ENTITY/syn-1"),
		saValue(t, domain.NewSettlementAccountID, "ACCOUNT/syn-1"), saValue(t, domain.NewCurrencyCode, "USD"))
	if err != nil {
		t.Fatal(err)
	}
	return domain.ClaimCompensationDecision{
		ID: saValue(t, domain.NewClaimCompensationID, id), Claim: claim, Reference: "CLM-" + item, Customer: "customer-1", Parcel: saValue(t, domain.NewParcelReference, "parcel-"+item),
		ConclusionVersion: 1, Liability: domain.ClaimLiabilityEstablished, Scope: scope, GoodsMinor: goods, Method: method,
		Computation: domain.CompensationComputation{Currency: "USD"}, Reason: "照凭据核定", DecidedBy: "syn-operator", DecidedAt: compensationDecidedAt,
	}
}

func decidedCompensation(t *testing.T, id, item string, goods int64, method domain.CompensationMethod) domain.ClaimCompensation {
	t.Helper()
	compensation, _, err := domain.DecideClaimCompensation(decisionOn(t, id, item, goods, method), nil)
	if err != nil {
		t.Fatalf("核定：%v", err)
	}
	return compensation
}

type compensationRig struct {
	db            *bentopg.DB
	compensations *adapter.ClaimCompensations
	statements    *adapter.CustomerStatements
	tenant        domain.TenantID
}

func newCompensationRig(t *testing.T) compensationRig {
	t.Helper()
	rig := compensationRig{db: catalogueDB(t), tenant: saTenant(t, "tenant-1")}
	var err error
	if rig.compensations, err = adapter.NewClaimCompensations(rig.db); err != nil {
		t.Fatal(err)
	}
	if rig.statements, err = adapter.NewCustomerStatements(rig.db); err != nil {
		t.Fatal(err)
	}
	return rig
}

func (rig compensationRig) within(t *testing.T, work func(context.Context) error) {
	t.Helper()
	saWithin(t, rig.db.Transactor(), t.Context(), work)
}

func (rig compensationRig) save(t *testing.T, compensation domain.ClaimCompensation, superseded ...domain.ClaimCompensationID) ports.ClaimCompensationSaveOutcome {
	t.Helper()
	var outcome ports.ClaimCompensationSaveOutcome
	rig.within(t, func(txCtx context.Context) (err error) {
		outcome, err = rig.compensations.Save(txCtx, rig.tenant, compensation, superseded, compensationDecidedAt)
		return err
	})
	return outcome
}

func (rig compensationRig) forItem(t *testing.T, item string) []ports.ClaimCompensationStanding {
	t.Helper()
	claim, err := domain.NewCompensatedClaim("claim-batch-1", item)
	if err != nil {
		t.Fatal(err)
	}
	var standings []ports.ClaimCompensationStanding
	rig.within(t, func(txCtx context.Context) (err error) {
		standings, err = rig.compensations.LockForClaim(txCtx, rig.tenant, claim)
		return err
	})
	return standings
}

func (rig compensationRig) unbilled(t *testing.T) []string {
	t.Helper()
	ids := []string{}
	rig.within(t, func(txCtx context.Context) error {
		owed, err := rig.compensations.ListUnbilledCompensations(txCtx, rig.tenant,
			saValue(t, domain.NewSettlementAccountID, "ACCOUNT/syn-1"), saValue(t, domain.NewCurrencyCode, "USD"))
		for _, compensation := range owed {
			ids = append(ids, compensation.ID().String())
		}
		return err
	})
	return ids
}

// statementCarrying 出一张只有赔付行的对账单。
func statementCarrying(t *testing.T, number string, compensation domain.ClaimCompensation) ports.StatementRecord {
	t.Helper()
	draft, err := domain.CutStatementDraft(domain.StatementDraftSpec{
		Account: compensation.Scope().Account(), Period: saValue(t, domain.NewBillingPeriodReference, "2026-08"),
		Version: saValue(t, domain.NewStatementDraftVersion, "draft/v1"), Currency: compensation.Scope().Currency(),
		CutOffAt:            time.Date(2026, 8, 31, 15, 0, 0, 0, time.UTC),
		LastAttributionDate: domain.AttributionDate{Year: 2026, Month: time.August, Day: 31},
		Compensations:       []domain.ClaimCompensation{compensation},
	})
	if err != nil {
		t.Fatalf("截单：%v", err)
	}
	statement, err := domain.PublishStatement(draft, saValue(t, domain.NewStatementNumber, number), -compensation.EntryMinor(),
		time.Date(2026, 9, 1, 1, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("发布：%v", err)
	}
	return ports.StatementRecord{
		Key: ports.StatementKey{TenantID: saTenant(t, "tenant-1"), Number: statement.Number()}, ContentDigest: "digest-" + number,
		Statement: statement, RecordedAt: statement.PublishedAt(), DraftVersion: draft.Version(),
	}
}

// Covers: 一次核定连同当时怎么算的原样往返；同一项同一次只能有一个人定成。
func TestACompensationRoundTripsWithHowItWasComputed(t *testing.T) {
	rig := newCompensationRig(t)
	decision := decisionOn(t, "COMP-1", "item-1", 4000, domain.CompensationOffset)
	computation, err := domain.ComputeClaimCompensation(domain.CompensationInput{
		Terms: &domain.CompensationTerms{RuleVersion: "rule/v1", Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 8000,
			Currency: "CNY", DeductibleMinor: 1000, ParcelCapMinor: 50000, KilogramCapMinor: 10000, FreightRefundBasisPoints: 10000},
		Loss: domain.CompensationMoney{Currency: "CNY", AmountMinor: 37000}, LossSource: domain.CompensationLossDeclared,
		Weight:          domain.CompensationWeight{Kilograms: "3.5", Source: domain.CompensationWeightMeasured},
		AccountCurrency: "USD",
		Freight: []domain.FreightCharge{{
			Charge:  "charge-1",
			FeeItem: saValue(t, domain.NewFeeItemReference, "SYN-FEE-FREIGHT"), Currency: "USD", NetMinor: 900, Confirmed: true, SharedCount: 1,
		}},
		Exchange: domain.CompensationExchange{Reporting: "CNY", Scales: map[string]int{"CNY": 2, "USD": 2},
			Rates: []domain.CompensationRate{{Currency: "USD", Series: "SYN-USD", SeriesVersion: "v1", Rate: "7.2"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if computation.GoodsMinor != 4000 || computation.FreightMinor != 900 {
		t.Fatalf("夹具算出 %d + %d，want 4000 + 900", computation.GoodsMinor, computation.FreightMinor)
	}
	decision.Computation, decision.FreightMinor, decision.Reason = computation, 900, ""
	compensation, _, err := domain.DecideClaimCompensation(decision, nil)
	if err != nil {
		t.Fatal(err)
	}
	if outcome := rig.save(t, compensation); outcome != ports.ClaimCompensationSaved {
		t.Fatalf("写入结果 = %d", outcome)
	}

	standings := rig.forItem(t, "item-1")
	if len(standings) != 1 || standings[0].Progress != ports.CompensationAwaitingStatement || standings[0].Delivered {
		t.Fatalf("读回 = %+v", standings)
	}
	got := standings[0].Compensation
	if got.TotalMinor() != 4900 || got.Reason() != "" || got.Parcel().String() != "parcel-item-1" || !got.DecidedAt().Equal(compensationDecidedAt) {
		t.Fatalf("读回 = 共 %d，依据 %q，包裹 %s，时刻 %s", got.TotalMinor(), got.Reason(), got.Parcel(), got.DecidedAt())
	}
	before, _ := json.Marshal(compensation.Computation())
	after, _ := json.Marshal(got.Computation())
	if string(before) != string(after) {
		t.Fatalf("怎么算的走了样：\n%s\n%s", before, after)
	}

	rival := decidedCompensation(t, "COMP-RIVAL", "item-1", 100, domain.CompensationOffset)
	if outcome := rig.save(t, rival); outcome != ports.ClaimCompensationSequenceTaken || len(rig.forItem(t, "item-1")) != 1 {
		t.Fatalf("同一项的第一次核定写进了两份：%d", outcome)
	}
	other, err := rig.compensations.ListForClaim(t.Context(), saTenant(t, "tenant-2"), compensation.Claim())
	if err != nil || len(other) != 0 {
		t.Fatalf("他租户读到了 %d 次 err = %v", len(other), err)
	}
}

// Covers: 记进对账单的赔付——上了单就不再等，那张单作废之后又回到等下一张；另行付款的、没有差额的从来不等。
func TestAnOffsetCompensationWaitsForAStatementAndReturnsWhenItIsVoided(t *testing.T) {
	rig := newCompensationRig(t)
	offset := decidedCompensation(t, "COMP-OFFSET", "item-1", 1500, domain.CompensationOffset)
	rig.save(t, offset)
	rig.save(t, decidedCompensation(t, "COMP-PAYOUT", "item-2", 2500, domain.CompensationPayout))
	rig.save(t, decidedCompensation(t, "COMP-ZERO", "item-3", 0, domain.CompensationOffset))
	if owed := rig.unbilled(t); !slices.Equal(owed, []string{"COMP-OFFSET"}) {
		t.Fatalf("等进对账单的 = %v", owed)
	}

	record := statementCarrying(t, "STMT-1", offset)
	rig.within(t, func(txCtx context.Context) error {
		_, err := rig.statements.Save(txCtx, record)
		return err
	})
	if owed := rig.unbilled(t); len(owed) != 0 {
		t.Fatalf("上了单还在等：%v", owed)
	}
	catalogue, err := adapter.NewStatementCatalogue(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	lines, found, err := catalogue.FindStatementLines(t.Context(), rig.tenant, everyCustomer, "STMT-1")
	if want := (ports.StatementCompensationEntry{Compensation: "COMP-OFFSET", Claim: "CLM-item-1", Parcel: "parcel-item-1", AmountMinor: 1500}); err != nil || !found ||
		len(lines.Lines) != 0 || len(lines.Compensations) != 1 || lines.Compensations[0] != want {
		t.Fatalf("单上的行 = %+v found=%v err=%v", lines, found, err)
	}
	if listed, err := catalogue.ListCustomerStatements(t.Context(), rig.tenant, everyCustomer, 10, firstPage(t, ports.CustomerStatementPages)); err != nil ||
		len(listed.Rows) != 1 || listed.Rows[0].CompensationCount != 1 || listed.Rows[0].AdjustmentCount != 0 {
		t.Fatalf("对账单册 = %+v err=%v", listed.Rows, err)
	}
	if standing := rig.forItem(t, "item-1")[0]; standing.Progress != ports.CompensationOnStatement || standing.Statement != "STMT-1" || !standing.Delivered {
		t.Fatalf("上了单 = %+v", standing)
	}
	saved, found, err := rig.statements.FindByKey(t.Context(), record.Key)
	if err != nil || !found || saved.Statement.TotalMinor() != -1500 || len(saved.Statement.CompensationLines()) != 1 {
		t.Fatalf("只有赔付行的单读回 = %+v found=%v err=%v", saved.Statement.CompensationLines(), found, err)
	}

	voided, err := saved.Statement.Void(saValue(t, domain.NewStatementVoidBasisReference, "void-1"), statementVoidAt)
	if err != nil {
		t.Fatal(err)
	}
	saved.Statement = voided
	rig.within(t, func(txCtx context.Context) error {
		_, err := rig.statements.Replace(txCtx, saved)
		return err
	})
	if owed := rig.unbilled(t); !slices.Equal(owed, []string{"COMP-OFFSET"}) {
		t.Fatalf("单作废之后没有回到等下一张：%v", owed)
	}
	if standing := rig.forItem(t, "item-1")[0]; standing.Progress != ports.CompensationAwaitingStatement || standing.Delivered {
		t.Fatalf("单作废之后 = %+v", standing)
	}
}

// Covers: 另行付款的赔付——映射上了就算给出去了，核够了才是已付；撤销核销退回。
func TestAPayoutFollowsTheMoney(t *testing.T) {
	rig := newClaimTargetRig(t)
	rig.seedClaimTargets(t)
	claim, err := domain.NewCompensatedClaim("claim-batch-1", "item-1")
	if err != nil {
		t.Fatal(err)
	}
	standingNow := func() ports.ClaimCompensationStanding {
		standings, err := rig.compensation.ListForClaim(t.Context(), saTenant(t, "tenant-a"), claim)
		if err != nil || len(standings) != 1 {
			t.Fatalf("读核定：%d 次 err = %v", len(standings), err)
		}
		return standings[0]
	}
	if standing := standingNow(); standing.Progress != ports.CompensationAwaitingPayment || standing.Delivered {
		t.Fatalf("还没付 = %+v", standing)
	}
	first := compensationApplicationOf(t, "application-1", 2000)
	saWithin(t, rig.transactor, t.Context(), func(txCtx context.Context) error {
		if _, err := rig.facts.Save(txCtx, first.fact); err != nil {
			return err
		}
		_, err := rig.mappings.Save(txCtx, first.mapping)
		return err
	})
	if standing := standingNow(); standing.Progress != ports.CompensationAwaitingPayment || !standing.Delivered {
		t.Fatalf("流水指明了付的是它 = %+v", standing)
	}
	saWithin(t, rig.transactor, t.Context(), func(txCtx context.Context) error {
		_, err := rig.applications.Save(txCtx, first.application)
		return err
	})
	if standing := standingNow(); standing.Progress != ports.CompensationPartlyPaid || standing.PaidMinor != 2000 {
		t.Fatalf("付了一部分 = %+v", standing)
	}
	rest := compensationApplicationOf(t, "application-2", 3000)
	saWithin(t, rig.transactor, t.Context(), func(txCtx context.Context) error { return rig.save(txCtx, rest) })
	if standing := standingNow(); standing.Progress != ports.CompensationPaid || standing.PaidMinor != 5000 {
		t.Fatalf("付够了 = %+v", standing)
	}
	reversed, err := rest.application.Application.Reverse(saValue(t, domain.NewApplicationBasisReference, "payment-returned-1"), fundsReversedAt)
	if err != nil {
		t.Fatal(err)
	}
	rest.application.Application = reversed
	saWithin(t, rig.transactor, t.Context(), func(txCtx context.Context) error {
		_, err := rig.applications.Replace(txCtx, rest.application)
		return err
	})
	if standing := standingNow(); standing.Progress != ports.CompensationPartlyPaid || standing.PaidMinor != 2000 {
		t.Fatalf("撤了一笔核销 = %+v", standing)
	}
}

// Covers: 改定替掉没给出去的那一次：旧行记下由谁替掉，不再等进单；被替掉的另付不能再被资金映射指到。
func TestASupersededCompensationNoLongerCounts(t *testing.T) {
	rig := newCompensationRig(t)
	first := decidedCompensation(t, "COMP-1", "item-1", 5000, domain.CompensationPayout)
	rig.save(t, first)
	second, superseded, err := domain.DecideClaimCompensation(decisionOn(t, "COMP-2", "item-1", 3000, domain.CompensationOffset),
		[]domain.EarlierCompensation{rig.forItem(t, "item-1")[0].EarlierCompensation})
	if err != nil {
		t.Fatal(err)
	}
	if outcome := rig.save(t, second, superseded...); outcome != ports.ClaimCompensationSaved {
		t.Fatalf("改定写入 = %d", outcome)
	}
	standings := rig.forItem(t, "item-1")
	if len(standings) != 2 || standings[0].Progress != ports.CompensationSuperseded || standings[0].SupersededBy != "COMP-2" ||
		standings[1].Progress != ports.CompensationAwaitingStatement {
		t.Fatalf("改定之后 = %+v", standings)
	}
	targets, err := adapter.NewClaimSettlementTargets(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	rig.within(t, func(txCtx context.Context) error {
		for _, id := range []string{"COMP-1", "COMP-2"} {
			found, err := targets.FindClaimTarget(txCtx, rig.tenant, claimKey(t, domain.TargetCustomerCompensation, id))
			if err != nil {
				return err
			}
			if found {
				t.Errorf("%s 还能被付款指到：被替掉的不作数，记进对账单的不单独付", id)
			}
		}
		return nil
	})
	if err := rig.db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		third := decidedCompensation(t, "COMP-3", "item-2", 1, domain.CompensationOffset)
		_, err := rig.compensations.Save(txCtx, rig.tenant, third, []domain.ClaimCompensationID{first.ID()}, compensationDecidedAt)
		return err
	}); err == nil {
		t.Fatal("已被替掉的又被替了一次，没有报出来")
	}
}

// Covers: 客户余额——记进对账单的赔付核定即抵减，改定收回的由客户照付；另行付款的与被替掉的都不进余额。
func TestCustomerNetsCountOffsetCompensationsFromTheMomentTheyAreDecided(t *testing.T) {
	rig := newCompensationRig(t)
	first := decidedCompensation(t, "COMP-1", "item-1", 5000, domain.CompensationOffset)
	rig.save(t, first)
	rig.save(t, decidedCompensation(t, "COMP-PAYOUT", "item-2", 2500, domain.CompensationPayout))
	nets := func() domain.CustomerDirectionNets {
		var nets domain.CustomerDirectionNets
		rig.within(t, func(txCtx context.Context) (err error) {
			nets, err = mustReceiptPostings(t, rig.db).CustomerDirectionNets(txCtx, rig.tenant, first.Scope())
			return err
		})
		return nets
	}
	if got := nets(); got != (domain.CustomerDirectionNets{Compensated: 5000}) {
		t.Fatalf("核定之后 = %+v", got)
	}
	rig.within(t, func(txCtx context.Context) error {
		_, err := rig.statements.Save(txCtx, statementCarrying(t, "STMT-1", first))
		return err
	})
	back, superseded, err := domain.DecideClaimCompensation(decisionOn(t, "COMP-2", "item-1", 3500, domain.CompensationOffset),
		[]domain.EarlierCompensation{rig.forItem(t, "item-1")[0].EarlierCompensation})
	if err != nil || len(superseded) != 0 || back.EntryMinor() != -1500 {
		t.Fatalf("收回一部分 = %d，替掉 %v，err %v", back.EntryMinor(), superseded, err)
	}
	rig.save(t, back)
	if got := nets(); got != (domain.CustomerDirectionNets{Confirmed: 1500, Compensated: 5000}) {
		t.Fatalf("收回一部分之后 = %+v", got)
	}
}

// Covers: 册的筛选与翻页——「待付款」「待进对账单」按现算的进展筛。
func TestTheCompensationCatalogueFiltersByWhereEachOneStands(t *testing.T) {
	rig := newCompensationRig(t)
	rig.save(t, decidedCompensation(t, "COMP-A", "item-1", 1500, domain.CompensationOffset))
	rig.save(t, decidedCompensation(t, "COMP-B", "item-2", 2500, domain.CompensationPayout))
	rig.save(t, decidedCompensation(t, "COMP-C", "item-3", 0, domain.CompensationOffset))
	list := func(raw string) []string {
		query, err := ports.ClaimCompensationPages.DecodeRaw(raw)
		if err != nil {
			t.Fatalf("%s：%v", raw, err)
		}
		limit := 10
		if query.PageSize > 0 {
			limit = query.PageSize
		}
		var page cataloguepage.Result[ports.ClaimCompensationStanding]
		if page, err = rig.compensations.ListClaimCompensations(t.Context(), rig.tenant, everyCustomer, limit, query); err != nil {
			t.Fatalf("%s：%v", raw, err)
		}
		ids := []string{}
		for _, row := range page.Rows {
			ids = append(ids, row.Compensation.ID().String())
		}
		return ids
	}
	for raw, want := range map[string][]string{
		"":                                        {"COMP-C", "COMP-B", "COMP-A"},
		"progress=AWAITING_PAYMENT":               {"COMP-B"},
		"progress=AWAITING_STATEMENT":             {"COMP-A"},
		"progress=NOTHING_TO_GIVE":                {"COMP-C"},
		"method=OFFSET":                           {"COMP-C", "COMP-A"},
		"q=item-2":                                {"COMP-B"},
		"parcel=parcel-item-1":                    {"COMP-A"},
		"q=item-2&parcel=parcel-item-1":           {"COMP-B", "COMP-A"},
		"customer=customer-1&method=PAYOUT":       {"COMP-B"},
		"customer=customer-2":                     {},
		"compensation=COMP-A&compensation=COMP-C": {"COMP-C", "COMP-A"},
		"sort=decidedAt":                          {"COMP-A", "COMP-B", "COMP-C"},
	} {
		if got := list(raw); !slices.Equal(got, want) {
			t.Errorf("%q = %v，want %v", raw, got, want)
		}
	}

	// 筛着一种进展时，别的几种照样各有各的数：点下去会得到几行，那一格上就是几。
	query, err := ports.ClaimCompensationPages.DecodeRaw("progress=AWAITING_PAYMENT")
	if err != nil {
		t.Fatal(err)
	}
	page, err := rig.compensations.ListClaimCompensations(t.Context(), rig.tenant, everyCustomer, 10, query)
	if err != nil {
		t.Fatal(err)
	}
	counted := map[string]int64{}
	for _, facet := range page.Facets["progress"] {
		if facet.Count > 0 {
			counted[facet.Value] = facet.Count
		}
	}
	if want := map[string]int64{"AWAITING_PAYMENT": 1, "AWAITING_STATEMENT": 1, "NOTHING_TO_GIVE": 1}; !maps.Equal(counted, want) {
		t.Errorf("各进展的件数 = %v，want %v", counted, want)
	}
}

// Covers: 「赔付已核定」随核定同一事务入队：重发同一份只有一行，回滚不留，无事务拒。
func TestTheCompensationHandoffFollowsTheTransaction(t *testing.T) {
	rig := newCompensationRig(t)
	store, err := outbox.NewStore(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	handoff, err := adapter.NewOutboxClaimCompensationHandoff(rig.db, store)
	if err != nil {
		t.Fatal(err)
	}
	compensation := decidedCompensation(t, "COMP-1", "item-1", 1500, domain.CompensationOffset)
	send := func(txCtx context.Context) error {
		return handoff.HandOffClaimCompensation(txCtx, rig.tenant, compensation, compensationDecidedAt)
	}
	count := func() (rows int) {
		rig.within(t, func(txCtx context.Context) error {
			executor, err := rig.db.RequireExecutor(txCtx)
			if err != nil {
				return err
			}
			return executor.QueryRow(txCtx, `SELECT count(*) FROM `+migrate.SchemaBento+`.outbox WHERE event_type = 'settlement-accounting.claim-compensation.decided'`).Scan(&rows)
		})
		return rows
	}
	rollback := errors.New("回滚")
	if err := rig.db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		if err := send(txCtx); err != nil {
			return err
		}
		return rollback
	}); !errors.Is(err, rollback) || count() != 0 {
		t.Fatalf("回滚之后留下 %d 行 err = %v", count(), err)
	}
	rig.within(t, send)
	rig.within(t, send)
	if rows := count(); rows != 1 {
		t.Fatalf("重发之后 %d 行", rows)
	}
	if err := send(t.Context()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务入队 err = %v", err)
	}
}

// Covers: 写、上锁的读都必须在事务里——锁离开事务就不作数，核定、被取代的旧行与余额也没有了同生死。
func TestClaimCompensationWritesAndLocksRefuseToRunOutsideATransaction(t *testing.T) {
	rig := newCompensationRig(t)
	compensations, err := adapter.NewClaimCompensations(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	compensation := decidedCompensation(t, "COMP-1", "item-1", 100, domain.CompensationPayout)
	if _, err := compensations.Save(t.Context(), rig.tenant, compensation, nil, compensationDecidedAt); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务核定 err = %v", err)
	}
	if _, err := compensations.LockForClaim(t.Context(), rig.tenant, compensation.Claim()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务锁一项的核定 err = %v", err)
	}
	if _, err := compensations.ListUnbilledCompensations(t.Context(), rig.tenant, compensation.Scope().Account(), compensation.Scope().Currency()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务取未上单的 err = %v", err)
	}
	targets, err := adapter.NewClaimSettlementTargets(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := targets.FindClaimTarget(t.Context(), rig.tenant, claimKey(t, domain.TargetCustomerCompensation, "COMP-1")); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务找付款目标 err = %v", err)
	}
}
