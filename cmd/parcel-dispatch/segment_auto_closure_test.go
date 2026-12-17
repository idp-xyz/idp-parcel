package main

import (
	"context"
	"testing"
	"time"

	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// Covers: dox/contexts/transport-fulfillment.md「生命周期」——生产装配里有自动关段那一拍：租户登记了规则，货离段满了时长的段在一拍里
// 关上，同一笔记下按段重算直接成本毛利；再来一拍不重复关。
func TestTheAutoClosureBeatClosesQuietSegmentsAndAsksForTheMargin(t *testing.T) {
	ctx := t.Context()
	dispatching, db, _ := wiredBeat(t)
	beside, has := dispatching.(besideDispatch)
	if !has {
		t.Fatal("生产装配交回的那一拍没有带旁拍")
	}
	beat, found := beside.SideBeats()["segment auto closure"]
	if !found {
		t.Fatal("旁拍里没有自动关段")
	}
	tenant := mustTF(t, tfdomain.NewTenantID, "SYN-TENANT-AUTO-CLOSE")
	key := tfports.FulfillmentSegmentKey{TenantID: tenant, Segment: mustTF(t, tfdomain.NewFulfillmentSegmentReference, "SYN-SEG-AUTO-1")}
	leftAt := time.Now().UTC().Add(-72 * time.Hour)
	segment, err := tfdomain.RehydrateActualFulfillmentSegment(tfdomain.RehydrateActualFulfillmentSegmentSpec{
		TenantID: tenant, Segment: key.Segment,
		Participations: []tfdomain.RehydrateParticipationSpec{{
			Object:    mustTF(t, tfdomain.NewCarriedObjectReference, "SYN-PARCEL-AUTO-1"),
			EntryKind: tfdomain.EnteredByOffsitePickup, EntryBasis: mustTF(t, tfdomain.NewParticipationBasisReference, "OFFSITE-PICKUP/AUTO-1"),
			EnteredAt: leftAt.Add(-time.Hour),
			EndKind:   tfdomain.EndedByEffectiveDelivery, EndBasis: mustTF(t, tfdomain.NewParticipationBasisReference, "EFFECTIVE-DELIVERY/AUTO-1"),
			EndedAt: leftAt,
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	segments, err := tfpostgres.NewFulfillmentSegments(db)
	if err != nil {
		t.Fatal(err)
	}
	closures, err := tfpostgres.NewSegmentAutoClosures(db)
	if err != nil {
		t.Fatal(err)
	}
	rule, err := tfdomain.NewSegmentAutoClosureRule(tenant, 1, 48,
		mustTF(t, tfdomain.NewRegistrantReference, "https://id.syn.example/dex#SYN-OPERATOR-AUTO-CLOSE"), leftAt)
	if err != nil {
		t.Fatal(err)
	}
	mustWithinTX(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		if _, err := segments.Save(txCtx, tfports.FulfillmentSegmentRecord{Key: key, Segment: segment, RecordedAt: leftAt}); err != nil {
			return err
		}
		_, err := closures.Append(txCtx, rule)
		return err
	})

	if count, err := beat.DispatchOnce(ctx); err != nil || count != 1 {
		t.Fatalf("第一拍关了 %d 段：%v", count, err)
	}
	record, _, err := segments.FindByKey(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	if version, byRule := record.Segment.ClosedByRule(); !record.Segment.Closed() || !byRule || version != 1 {
		t.Fatalf("段没按规则关上：closed=%v 版次 %d", record.Segment.Closed(), version)
	}
	querier, err := db.ReadExecutor(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var requested int
	if err := querier.QueryRow(ctx,
		`SELECT count(*) FROM settlement_accounting.direct_operating_rederive_segment WHERE tenant_id = $1 AND segment_ref = $2`,
		tenant.String(), key.Segment.String()).Scan(&requested); err != nil || requested != 1 {
		t.Fatalf("关段没有记下重算毛利：%d %v", requested, err)
	}
	if count, err := beat.DispatchOnce(ctx); err != nil || count != 0 {
		t.Fatalf("第二拍又关了 %d 段：%v", count, err)
	}
}
