package postgres_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	nopostgres "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	sanodeoperations "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/nodeoperations"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	satransport "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/transportfulfillment"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
)

// Covers: dox/contexts/settlement-accounting.md「规则」直接成本那一条——网络服务包裹走过的每一段都要到得了成本。照 IDP-FRESH
// 上那一票的形状：尾程采用了委托、关了段、成本审过，干线与新加坡段都没采用委托。原先只认已有发生项的段，按尾程一段算出完整
// 毛利；现在两种口径都答成本不全、点名那两段。采用、离段、运费有答复各走一步，每一步由按段的重算请求重算，最后三段都到齐才出毛利——
// 干线与新加坡段到最后都没关，别的货还能上来，这一件的毛利不等它们关。
func TestANetworkParcelWaitsForEverySegmentItWentThrough(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, catalogue := directOperatingStack(t)
	segments := parcelSegmentsView(t, db)
	handler.WithSegments(segments)
	advance := segmentRederiveAdvance(t, db, handler, segments)
	tenant := "SYN-DIRECT-SEGMENTS"
	parcel := "SYN-PARCEL-SEGMENTS"
	seedServiceForm(t, pool, tenant, parcel, "SYN-PRODUCT-SEGMENTS", "NETWORK_SERVICE")
	seedCustomerCharge(t, pool, tenant, parcel, "SYN-CHG-SEGMENTS", "2026-11-20", true)
	seedFinalOutcome(t, pool, tenant, parcel)
	for _, segment := range []string{"SYN-SEG-LH", "SYN-SEG-SG", "SYN-SEG-LM"} {
		seedSegmentParticipation(t, pool, tenant, segment, parcel, time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC))
	}
	putBackOnSegment(t, pool, tenant, "SYN-SEG-SG", parcel)
	// 尾程的离段登记在本册还不记离段登记时刻的时候：说不出它的运费当初答没答过，靠关段说清。
	adoptSegmentCommission(t, pool, tenant, "SYN-SEG-LM", "SYN-TC-LM")
	closeSegment(t, pool, tenant, "SYN-SEG-LM")
	seedExpectedCost(t, pool, tenant, parcel, "occ-lm", "occ-v1", "cost-lm", "", 460)
	seedPayable(t, pool, tenant, "claim-lm", "2026-11-20", "cost-lm", "pay-lm", 460)
	adoptBoth(t, db, tenant)

	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		return handler.AfterParcel(txCtx, directTenantID(t, tenant), directRef(t, parcel))
	})
	assertSegmentGaps(t, catalogue, tenant, "SEGMENT_UNCOMMISSIONED", []ports.SegmentGap{
		{Segment: "SYN-SEG-LH", Reason: "SEGMENT_UNCOMMISSIONED"},
		{Segment: "SYN-SEG-SG", Reason: "SEGMENT_UNCOMMISSIONED"},
	})
	if results := listDirectResults(t, catalogue, directTenantID(t, tenant)); len(results) != 0 {
		t.Fatalf("两段没采用委托不应出毛利：%+v", results)
	}

	adoptSegmentCommission(t, pool, tenant, "SYN-SEG-LH", "SYN-TC-LH")
	adoptSegmentCommission(t, pool, tenant, "SYN-SEG-SG", "SYN-TC-SG")
	rederiveSegments(t, db, advance, tenant, "SYN-SEG-LH", "SYN-SEG-SG")
	assertSegmentGaps(t, catalogue, tenant, "SEGMENT_NOT_LEFT", []ports.SegmentGap{
		{Segment: "SYN-SEG-SG", Reason: "SEGMENT_NOT_LEFT"},
		{Segment: "SYN-SEG-LH", Reason: "SEGMENT_OPEN"},
	})

	// 两段都以交接离段、登记时刻在册：系统会自己算运费，还没算出来之前不当成本到齐。
	leaveSegment(t, pool, tenant, "SYN-SEG-LH", parcel)
	leaveSegment(t, pool, tenant, "SYN-SEG-SG", parcel)
	rederiveSegments(t, db, advance, tenant, "SYN-SEG-LH", "SYN-SEG-SG")
	assertSegmentGaps(t, catalogue, tenant, "SEGMENT_COST_PENDING", []ports.SegmentGap{
		{Segment: "SYN-SEG-LH", Reason: "SEGMENT_COST_PENDING"},
		{Segment: "SYN-SEG-SG", Reason: "SEGMENT_COST_PENDING"},
	})

	// 干线那一件答了未形成（协议没声明收费条件），新加坡段形成了发生项。
	seedUnformedFulfillment(t, pool, tenant, "SYN-SEG-LH", parcel, "SYN-TC-LH")
	seedFulfillmentOccurrence(t, pool, tenant, "SYN-SEG-SG", parcel, "tco-sg")
	rederiveSegments(t, db, advance, tenant, "SYN-SEG-LH", "SYN-SEG-SG")
	assertSegmentGaps(t, catalogue, tenant, "SEGMENT_COST_UNFORMED", []ports.SegmentGap{
		{Segment: "SYN-SEG-LH", Reason: "SEGMENT_COST_UNFORMED"},
	})

	settleUnformedFulfillment(t, pool, tenant, "SYN-SEG-LH", parcel, "occ-lh")
	seedFulfillmentOccurrence(t, pool, tenant, "SYN-SEG-LH", parcel, "tco-lh")
	seedExpectedCost(t, pool, tenant, parcel, "occ-lh", "occ-v1", "cost-lh", "", 2000)
	seedPayable(t, pool, tenant, "claim-lh", "2026-11-20", "cost-lh", "pay-lh", 2000)
	seedExpectedCost(t, pool, tenant, parcel, "occ-sg", "occ-v1", "cost-sg", "", 1500)
	seedPayable(t, pool, tenant, "claim-sg", "2026-11-20", "cost-sg", "pay-sg", 1500)
	rederiveSegments(t, db, advance, tenant, "SYN-SEG-LH")
	rows, err := catalogue.ListDirectOperatingDispositions(ctx, directTenantID(t, tenant), everyCustomer, ports.DirectOperatingDispositionFilter{})
	if err != nil || len(rows) != 0 {
		t.Fatalf("三段都到齐后不该还有答不出的答案：%+v err=%v", rows, err)
	}
	results := listDirectResults(t, catalogue, directTenantID(t, tenant))
	if len(results) != 2 {
		t.Fatalf("两种口径都应出毛利：%+v", results)
	}
	for _, row := range results {
		if row.MarginMinor != 10000-460-2000-1500 {
			t.Fatalf("%s 口径毛利应减三段：%+v", row.Basis, row)
		}
	}
}

// Covers: dox/contexts/settlement-accounting.md「规则」直接成本那一条的自营半句——租户自己跑的上门揽收段采用不了委托，声明本公司
// 自营之前答没采用委托；声明之后那一段有了说法、这一件还在段上答没离段；离了段就与采用了委托、成本审过的干线一起出毛利，毛利只减干线。
func TestANetworkParcelWithASelfPerformedSegmentGetsItsMargin(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, catalogue := directOperatingStack(t)
	segments := parcelSegmentsView(t, db)
	handler.WithSegments(segments)
	advance := segmentRederiveAdvance(t, db, handler, segments)
	tenant := "SYN-DIRECT-SELF-RUN"
	parcel := "SYN-PARCEL-SELF-RUN"
	seedServiceForm(t, pool, tenant, parcel, "SYN-PRODUCT-SELF-RUN", "NETWORK_SERVICE")
	seedCustomerCharge(t, pool, tenant, parcel, "SYN-CHG-SELF-RUN", "2026-11-20", true)
	seedFinalOutcome(t, pool, tenant, parcel)
	for _, segment := range []string{"SYN-SEG-PICKUP", "SYN-SEG-TRUNK"} {
		seedSegmentParticipation(t, pool, tenant, segment, parcel, time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC))
	}
	putBackOnSegment(t, pool, tenant, "SYN-SEG-PICKUP", parcel)
	adoptSegmentCommission(t, pool, tenant, "SYN-SEG-TRUNK", "SYN-TC-TRUNK")
	leaveSegment(t, pool, tenant, "SYN-SEG-TRUNK", parcel)
	seedFulfillmentOccurrence(t, pool, tenant, "SYN-SEG-TRUNK", parcel, "tco-trunk")
	seedExpectedCost(t, pool, tenant, parcel, "occ-trunk", "occ-v1", "cost-trunk", "", 2000)
	seedPayable(t, pool, tenant, "claim-trunk", "2026-11-20", "cost-trunk", "pay-trunk", 2000)
	adoptBoth(t, db, tenant)

	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		return handler.AfterParcel(txCtx, directTenantID(t, tenant), directRef(t, parcel))
	})
	assertSegmentGaps(t, catalogue, tenant, "SEGMENT_UNCOMMISSIONED", []ports.SegmentGap{
		{Segment: "SYN-SEG-PICKUP", Reason: "SEGMENT_UNCOMMISSIONED"},
	})

	declareSegmentSelfPerformance(t, pool, tenant, "SYN-SEG-PICKUP")
	rederiveSegments(t, db, advance, tenant, "SYN-SEG-PICKUP")
	assertSegmentGaps(t, catalogue, tenant, "SEGMENT_NOT_LEFT", []ports.SegmentGap{
		{Segment: "SYN-SEG-PICKUP", Reason: "SEGMENT_NOT_LEFT"},
	})

	leaveSegment(t, pool, tenant, "SYN-SEG-PICKUP", parcel)
	rederiveSegments(t, db, advance, tenant, "SYN-SEG-PICKUP")
	rows, err := catalogue.ListDirectOperatingDispositions(ctx, directTenantID(t, tenant), everyCustomer, ports.DirectOperatingDispositionFilter{})
	if err != nil || len(rows) != 0 {
		t.Fatalf("离了自营段之后不该还有答不出的答案：%+v err=%v", rows, err)
	}
	results := listDirectResults(t, catalogue, directTenantID(t, tenant))
	if len(results) != 2 {
		t.Fatalf("两种口径都应出毛利：%+v", results)
	}
	for _, row := range results {
		if row.MarginMinor != 10000-2000 {
			t.Fatalf("%s 口径毛利只减干线：%+v", row.Basis, row)
		}
	}
}

// 装在集运单元里走的段同样算：单元进段那一刻装着这一件，那一段没采用委托就答成本不全；按段重算把单元展开成里面的包裹。
// 面单渠道的包裹不看段。
func TestASegmentRiddenInsideAUnitCountsAndLabelParcelsIgnoreSegments(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, catalogue := directOperatingStack(t)
	segments := parcelSegmentsView(t, db)
	handler.WithSegments(segments)
	tenant := "SYN-DIRECT-SEGMENT-UNIT"
	parcel := "SYN-PARCEL-SEGMENT-UNIT"
	seedServiceForm(t, pool, tenant, parcel, "SYN-PRODUCT-SEGMENT-UNIT", "NETWORK_SERVICE")
	seedCustomerCharge(t, pool, tenant, parcel, "SYN-CHG-SEGMENT-UNIT", "2026-11-20", true)
	seedFinalOutcome(t, pool, tenant, parcel)
	seedUnitHolding(t, pool, tenant, "SYN-UNIT-SEG", map[string]string{"SYN-HU-SEG": parcel})
	seedSegmentParticipation(t, pool, tenant, "SYN-SEG-BAG", "SYN-UNIT-SEG", time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC))
	// 单元装上这一件之前就进过的段不算这一件走过。
	seedSegmentParticipation(t, pool, tenant, "SYN-SEG-BEFORE", "SYN-UNIT-SEG", time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC))
	seedExpectedCost(t, pool, tenant, parcel, "occ-unit", "occ-v1", "cost-unit", "", 1000)
	seedPayable(t, pool, tenant, "claim-unit", "2026-11-20", "cost-unit", "pay-unit", 1000)
	adoptBoth(t, db, tenant)
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		return handler.AfterParcel(txCtx, directTenantID(t, tenant), directRef(t, parcel))
	})
	assertSegmentGaps(t, catalogue, tenant, "SEGMENT_UNCOMMISSIONED", []ports.SegmentGap{
		{Segment: "SYN-SEG-BAG", Reason: "SEGMENT_UNCOMMISSIONED"},
	})
	carried, err := segments.ParcelsOfSegment(ctx, directTenantID(t, tenant), "SYN-SEG-BAG")
	if err != nil || len(carried) != 1 || carried[0].String() != parcel {
		t.Fatalf("按段展开应得单元里的那一件：%v err=%v", carried, err)
	}

	label := "SYN-PARCEL-SEGMENT-LABEL"
	seedServiceForm(t, pool, tenant, label, "SYN-PRODUCT-SEGMENT-LABEL", "LABEL_CHANNEL_SERVICE")
	seedCustomerCharge(t, pool, tenant, label, "SYN-CHG-SEGMENT-LABEL", "2026-11-20", true)
	seedSegmentParticipation(t, pool, tenant, "SYN-SEG-LABEL", label, time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC))
	seedExpectedCost(t, pool, tenant, label, "occ-label", "occ-v1", "cost-label", "", 3000)
	seedPayable(t, pool, tenant, "claim-label", "2026-11-20", "cost-label", "pay-label", 3000)
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		return handler.AfterParcel(txCtx, directTenantID(t, tenant), directRef(t, label))
	})
	for _, row := range listDirectResults(t, catalogue, directTenantID(t, tenant)) {
		if row.Scope == label && row.MarginMinor != 10000-3000 {
			t.Fatalf("面单渠道照旧出毛利：%+v", row)
		}
	}
	rows, err := catalogue.ListDirectOperatingDispositions(ctx, directTenantID(t, tenant), everyCustomer, ports.DirectOperatingDispositionFilter{})
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Scope == label {
			t.Fatalf("面单渠道的包裹不看段：%+v", row)
		}
	}
}

func parcelSegmentsView(t *testing.T, db *bentopg.DB) *satransport.ParcelSegments {
	t.Helper()
	standings, err := tfpostgres.NewSegmentCostStandings(db)
	if err != nil {
		t.Fatal(err)
	}
	facts, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	memberships, err := nopostgres.NewConsolidationMembershipsAt(db)
	if err != nil {
		t.Fatal(err)
	}
	identities, err := nopostgres.NewIntakeIdentities(db)
	if err != nil {
		t.Fatal(err)
	}
	units, err := sanodeoperations.NewUnitParcels(memberships, identities)
	if err != nil {
		t.Fatal(err)
	}
	view, err := satransport.NewParcelSegments(standings, facts, units)
	if err != nil {
		t.Fatal(err)
	}
	return view
}

func segmentRederiveAdvance(
	t *testing.T,
	db *bentopg.DB,
	handler *application.DeriveDirectOperatingResultsHandler,
	segments ports.ParcelSegmentsView,
) *application.AdvanceDirectOperatingRederiveHandler {
	t.Helper()
	requests, err := adapter.NewDirectOperatingRederives(db)
	if err != nil {
		t.Fatal(err)
	}
	source, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	advance, err := application.NewAdvanceDirectOperatingRederiveHandler(requests, source, handler, directStackClock{}, 50)
	if err != nil {
		t.Fatal(err)
	}
	return advance.WithSegments(requests, segments)
}

// rederiveSegments 照采用、关段的那一笔记下按段的请求，再让派发那一拍推进一次；推进之后请求册上不留这几段。
func rederiveSegments(t *testing.T, db *bentopg.DB, advance *application.AdvanceDirectOperatingRederiveHandler, tenant string, segments ...string) {
	t.Helper()
	requests, err := adapter.NewDirectOperatingRederives(db)
	if err != nil {
		t.Fatal(err)
	}
	saWithin(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		for _, segment := range segments {
			if err := requests.RequestSegmentRederive(txCtx, directTenantID(t, tenant), segment, time.Now().UTC()); err != nil {
				return err
			}
		}
		return nil
	})
	var rederived int
	saWithin(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		var err error
		rederived, err = advance.AdvanceOnce(txCtx)
		return err
	})
	if rederived < 1 {
		t.Fatalf("按段的请求没重算到包裹：%d", rederived)
	}
	saWithin(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		if _, found, err := requests.ClaimSegmentRederive(txCtx); err != nil || found {
			t.Fatalf("推进之后请求册上还有段：found=%v err=%v", found, err)
		}
		return nil
	})
}

func assertSegmentGaps(t *testing.T, catalogue *adapter.OperatingCatalogue, tenant, reason string, want []ports.SegmentGap) {
	t.Helper()
	rows, err := catalogue.ListDirectOperatingDispositions(t.Context(), directTenantID(t, tenant), everyCustomer, ports.DirectOperatingDispositionFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 {
		t.Fatalf("两种口径各一行答案，got %+v", rows)
	}
	for _, row := range rows {
		if row.Disposition != "INCOMPLETE_COST" || row.Reason != reason || !reflect.DeepEqual(row.Segments, want) {
			t.Fatalf("%s 口径 = %s/%s %+v，want INCOMPLETE_COST/%s %+v", row.Basis, row.Disposition, row.Reason, row.Segments, reason, want)
		}
	}
}

// seedSegmentParticipation 立一个实际履约段（已在册就不另立），这个对象在段里有一条已离场的有效参与，没有离段登记时刻（本册还不记它的
// 时候登的那一种）；leaveSegment 把它改成登记时刻在册的，putBackOnSegment 改成还在段上。
func seedSegmentParticipation(t *testing.T, pool *pgxpool.Pool, tenant, segment, object string, entered time.Time) {
	t.Helper()
	ctx := t.Context()
	mustExec(t, pool, ctx, `
		INSERT INTO transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref, recorded_at)
		VALUES ($1, $2, $3)
		ON CONFLICT DO NOTHING`, tenant, segment, entered)
	mustExec(t, pool, ctx, `
		INSERT INTO transport_fulfillment.fulfillment_participation
			(tenant_id, segment_ref, object_ref, entry_kind, entry_basis, entered_at, end_kind, end_basis, ended_at, recorded_at)
		VALUES ($1, $2, $3, 'TRANSPORT_HANDOVER', 'SYN-HANDOVER-IN/' || $2 || '/' || $3, $4,
		        'NEXT_HANDOVER', 'SYN-HANDOVER-OUT/' || $2, $4::timestamptz + interval '1 hour', $4)`,
		tenant, segment, object, entered)
}

func leaveSegment(t *testing.T, pool *pgxpool.Pool, tenant, segment, object string) {
	t.Helper()
	mustExec(t, pool, t.Context(), `
		UPDATE transport_fulfillment.fulfillment_participation
		   SET end_kind = 'NEXT_HANDOVER', end_basis = 'SYN-HANDOVER-OUT/' || segment_ref,
		       ended_at = entered_at + interval '1 hour', end_recorded_at = entered_at + interval '1 hour'
		 WHERE tenant_id = $1 AND segment_ref = $2 AND object_ref = $3`, tenant, segment, object)
}

func putBackOnSegment(t *testing.T, pool *pgxpool.Pool, tenant, segment, object string) {
	t.Helper()
	mustExec(t, pool, t.Context(), `
		UPDATE transport_fulfillment.fulfillment_participation
		   SET end_kind = NULL, end_basis = NULL, ended_at = NULL, end_recorded_at = NULL
		 WHERE tenant_id = $1 AND segment_ref = $2 AND object_ref = $3`, tenant, segment, object)
}

// seedFulfillmentOccurrence 落一项按件计的实际履约发生项，范围就是这一段、成员只有这一件。引用与 seedExpectedCost 连带落的那一项分开起：
// 那一项只为挂预期成本，范围是占位的串，不说明盖住哪一段。
func seedFulfillmentOccurrence(t *testing.T, pool *pgxpool.Pool, tenant, segment, object, occurrence string) {
	t.Helper()
	ctx := t.Context()
	at := time.Date(2026, 11, 20, 2, 0, 0, 0, time.UTC)
	mustExec(t, pool, ctx, `
		INSERT INTO transport_fulfillment.transport_charge_occurrence
			(tenant_id, occurrence_ref, validity_version, journey_ref, legal_entity_ref, provider_ref, agreement_ref, reason, fact_basis,
			 scope_ref, quantity, unit_ref, occurred_at, recorded_at, condition_basis, registered_by)
		VALUES ($1, $2, 'occ-v1', 'SYN-JOURNEY', 'SYN-ENTITY', 'SYN-PROVIDER', 'SYN-AGREEMENT/v1', 'ACTUAL_FULFILLMENT',
		        'FULFILLMENT-SEGMENT/' || $3, $3, 1, 'PIECE', $4, $4, 'AGREEMENT_DECLARED', 'SYN-REGISTRANT')`,
		tenant, occurrence, segment, at)
	mustExec(t, pool, ctx, `
		INSERT INTO transport_fulfillment.transport_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
		VALUES ($1, $2, 'occ-v1', $3)`, tenant, occurrence, object)
}

// adoptSegmentCommission 提交一份运输委托，让这一段采用它（第一代）。
func adoptSegmentCommission(t *testing.T, pool *pgxpool.Pool, tenant, segment, commission string) {
	t.Helper()
	ctx := t.Context()
	at := time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC)
	mustExec(t, pool, ctx, `
		INSERT INTO transport_fulfillment.transport_commission
			(tenant_id, commission_id, provider_ref, agreement_ref, conditions_ref, role_ref, responsibility_ref, members,
			 submitted_at, content_digest, recorded_at, inserted_at, procurement_legal_entity_ref)
		VALUES ($1, $2, 'SYN-PROVIDER', 'SYN-AGREEMENT', 'SYN-CONDITIONS', 'SYN-ROLE', 'SYN-RESPONSIBILITY', '["SYN-MEMBER"]'::jsonb,
		        $3, 'syn-digest', $3, $3, 'SYN-ENTITY')`, tenant, commission, at)
	mustExec(t, pool, ctx, `
		INSERT INTO transport_fulfillment.segment_commission_adoption
			(tenant_id, segment_ref, commission_id, provider_ref, start_basis, started_at, content_digest, recorded_at, generation)
		VALUES ($1, $2, $3, 'SYN-PROVIDER', 'SYN-START', $4, 'syn-digest', $4, 1)`, tenant, segment, commission, at)
}

// declareSegmentSelfPerformance 让这一段声明本公司自营（第一代）。
func declareSegmentSelfPerformance(t *testing.T, pool *pgxpool.Pool, tenant, segment string) {
	t.Helper()
	at := time.Date(2026, 11, 20, 3, 0, 0, 0, time.UTC)
	mustExec(t, pool, t.Context(), `
		INSERT INTO transport_fulfillment.segment_self_performance
			(tenant_id, segment_ref, generation, basis, declared_by, content_digest, recorded_at)
		VALUES ($1, $2, 1, 'SYN 本公司车队上门揽收', 'https://id.syn.example#SYN-OPERATOR-01', 'syn-digest', $3)`, tenant, segment, at)
}

func closeSegment(t *testing.T, pool *pgxpool.Pool, tenant, segment string) {
	t.Helper()
	mustExec(t, pool, t.Context(), `
		UPDATE transport_fulfillment.actual_fulfillment_segment
		   SET closed = true, closed_at = $3
		 WHERE tenant_id = $1 AND segment_ref = $2`, tenant, segment, time.Date(2026, 11, 20, 4, 0, 0, 0, time.UTC))
}

// seedUnformedFulfillment 在未形成册上记这一段这个对象答了「未形成」：委托那一版没声明收费条件。
func seedUnformedFulfillment(t *testing.T, pool *pgxpool.Pool, tenant, segment, object, commission string) {
	t.Helper()
	at := time.Date(2026, 11, 20, 2, 0, 0, 0, time.UTC)
	mustExec(t, pool, t.Context(), `
		INSERT INTO transport_fulfillment.actual_fulfillment_unformed
			(tenant_id, segment_ref, object_ref, commission_id, commission_revision, ended_at, reason,
			 agreement_object, agreement_version, first_answered_at, last_answered_at, state)
		VALUES ($1, $2, $3, $4, 1, $5, 'NOT_CONFIGURED', 'SYN-AGREEMENT', 'v1', $5, $5, 'UNFORMED')`,
		tenant, segment, object, commission, at)
}

// settleUnformedFulfillment 把那一条了结为已形成：补形成长出了这一项发生项。
func settleUnformedFulfillment(t *testing.T, pool *pgxpool.Pool, tenant, segment, object, occurrence string) {
	t.Helper()
	mustExec(t, pool, t.Context(), `
		UPDATE transport_fulfillment.actual_fulfillment_unformed
		   SET state = 'FORMED', occurrence_ref = $4, occurrence_version = 'occ-v1', settled_at = $5
		 WHERE tenant_id = $1 AND segment_ref = $2 AND object_ref = $3`,
		tenant, segment, object, occurrence, time.Date(2026, 11, 20, 5, 0, 0, 0, time.UTC))
}
