package main

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 证按件成本状况与重算请求跟着真编排走：段由生产交接登记立起，离段由生产交接登记结束，运费的答复由派发进程照生产
// 路由表一拍形成。按件成本口自己逐格怎么判在 internal/transportfulfillment/adapters/postgres 的同名测试。夹具全部合成，证据只记 S。

func segmentCostOf(t *testing.T, db *bentopg.DB, parcel string) tfports.SegmentCostStanding {
	t.Helper()
	standings, err := tfpostgres.NewSegmentCostStandings(db)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := standings.SegmentCostStandingsOfObjects(t.Context(), mustTF(t, tfdomain.NewTenantID, formationTenant), []string{parcel})
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Segment == formationSegment {
			return row
		}
	}
	t.Fatalf("%s 没走过 %s：%+v", parcel, formationSegment, rows)
	return tfports.SegmentCostStanding{}
}

// takeSegmentRederive 答按段重算请求册上有没有干线这一段，并清掉它，下一步再问就是新记的。
func takeSegmentRederive(t *testing.T, db *bentopg.DB) bool {
	t.Helper()
	var taken bool
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		executor, err := db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		tag, err := executor.Exec(txCtx,
			`DELETE FROM settlement_accounting.direct_operating_rederive_segment WHERE tenant_id = $1 AND segment_ref = $2`,
			formationTenant, formationSegment)
		taken = err == nil && tag.RowsAffected() == 1
		return err
	})
	return taken
}

// Covers: dox/contexts/transport-fulfillment.md「规则」实际履约未形成册那一条与 dox/contexts/settlement-accounting.md「规则」直接成本
// 那一条——交接让一件离段之后、派发那一拍之前，答运费还在算；那一拍形成了就答有了答复。段一直没关。
func TestAParcelsFreightIsPendingUntilDispatchAnswersIt(t *testing.T) {
	const parcel = "SYN-PARCEL-LEAVE-01"
	beat, db, store := wiredBeat(t)
	publishTrunkVersion(t, db, "v1", time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), true)
	saveTrunkCommission(t, db, parcel)
	register := newHandoverRegistration(t, db, store)
	handOverAtSZX(t, register, db, parcel)
	adoptTrunkCommission(t, db)
	if aboard := segmentCostOf(t, db, parcel); aboard.Left || !aboard.Commissioned {
		t.Fatalf("还在段上 = %+v", aboard)
	}
	left := handOverAtSIN(t, register, db, parcel)
	if pending := segmentCostOf(t, db, parcel); !pending.Left || pending.CostAnswer != tfports.SegmentCostPending || pending.Closed {
		t.Fatalf("刚离段 = %+v, want 运费还在算", pending)
	}
	takeSegmentRederive(t, db)
	dispatchUntilPublished(t, beat, db, left)
	if formed := segmentCostOf(t, db, parcel); formed.CostAnswer != tfports.SegmentCostAnswered || formed.Closed {
		t.Fatalf("那一拍之后 = %+v, want 有了答复、段没关", formed)
	}
	if !takeSegmentRederive(t, db) {
		t.Fatal("形成的那一拍没记下按段重算直接成本毛利的请求")
	}
}

// 协议明说实际履约不计费：第一次就这样答也进未形成册，状态是不计费、不上待办那一页；按件成本口据它答有了答复，同一拍记下按段重算——
// 不形成发生项，没有已形成信封会带起重算。
func TestAFirstNotChargedAnswerSettlesTheParcelsFreight(t *testing.T) {
	const parcel = "SYN-PARCEL-LEAVE-02"
	beat, db, store := wiredBeat(t)
	free, err := pcdomain.NewUnchargedOccurrenceCondition(pcdomain.ActualFulfillmentChargeReason)
	if err != nil {
		t.Fatal(err)
	}
	publishTrunkVersionWith(t, db, "v1", time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), free)
	saveTrunkCommission(t, db, parcel)
	register := newHandoverRegistration(t, db, store)
	handOverAtSZX(t, register, db, parcel)
	adoptTrunkCommission(t, db)
	left := handOverAtSIN(t, register, db, parcel)
	takeSegmentRederive(t, db)
	dispatchUntilPublished(t, beat, db, left)
	if n := len(formationOccurrences(t, db)); n != 0 {
		t.Fatalf("不计费却形成了 %d 项", n)
	}
	entry, found := unformedEntryOf(t, db, parcel)
	if !found || entry.State != tfports.ActualFulfillmentUnformedNotCharged || entry.NotChargedBy != trunkAgreementObject+"/v1" ||
		entry.Entry.Reason != tfports.ActualFulfillmentUnformedReasonInvalid {
		t.Fatalf("不计费那一条 = %+v %v", entry, found)
	}
	if listed := listedUnformed(t, db, formationTenant); len(listed) != 0 {
		t.Fatalf("不计费上了待办那一页：%+v", listed)
	}
	if answered := segmentCostOf(t, db, parcel); answered.CostAnswer != tfports.SegmentCostAnswered {
		t.Fatalf("不计费之后 = %+v", answered)
	}
	if !takeSegmentRederive(t, db) {
		t.Fatal("答不计费的那一拍没记下按段重算直接成本毛利的请求")
	}
}
