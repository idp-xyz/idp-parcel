package postgres_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// Covers: 运输委托签的读面——段在采用之前答没采用，采用之后带当前那一代，解除之后又答没采用；委托连同成员与服务方列出。
func TestTheCommissionWorkbenchShowsWhichSegmentsStillNeedACommission(t *testing.T) {
	rig := newWithdrawalRig(t)
	workbench, err := adapter.NewCommissionWorkbench(rig.stores.db)
	if err != nil {
		t.Fatal(err)
	}
	current := func() (string, int) {
		t.Helper()
		read, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant, customerscope.All(), ports.CommissionWorkbenchLook{})
		if err != nil {
			t.Fatalf("读工作清单：%v", err)
		}
		for _, segment := range read.Segments {
			if segment.Segment == "SEG-ADOPT" {
				if !segment.HasStarted || len(segment.Objects) == 0 {
					t.Fatalf("段没带开始时刻或对象：%+v", segment)
				}
				return segment.Commission, segment.Generation
			}
		}
		t.Fatal("清单里没有 SEG-ADOPT")
		return "", 0
	}

	if commission, _ := current(); commission != "" {
		t.Fatalf("还没采用就答了委托 %s", commission)
	}
	if rig.adopt(t, "SEG-ADOPT", 0) != application.CommissionAdopted {
		t.Fatal("采用不成")
	}
	if commission, generation := current(); commission != "commission-1" || generation != 1 {
		t.Fatalf("采用之后 = %s 第 %d 代，want commission-1 第 1 代", commission, generation)
	}
	if result := rig.withdraw(t, "SEG-ADOPT", 1); result.Outcome() != application.AdoptionWithdrawn {
		t.Fatalf("解除 = %s", result.Outcome())
	}
	if commission, _ := current(); commission != "" {
		t.Fatalf("解除之后仍答委托 %s", commission)
	}

	read, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant, customerscope.All(), ports.CommissionWorkbenchLook{})
	commissions := read.Commissions
	if err != nil || len(commissions) != 1 || read.CommissionTotal != 1 {
		t.Fatalf("委托 %d 份（册上 %d 份），err = %v", len(commissions), read.CommissionTotal, err)
	}
	if commissions[0].Commission != "commission-1" || commissions[0].Provider == "" || len(commissions[0].Members) == 0 {
		t.Fatalf("委托要点不全：%+v", commissions[0])
	}
}

// Covers: 失效与再登要点名的链头——同一项发生项 V1 被 V2 失效之后，段上只列 V2、标着失效，带着行程与成员；V10 也认得出是链头
// 而不是按字面排在 V9 之前。委托带着最近那一次换版，提交时那一版不动。
func TestTheCommissionWorkbenchListsOccurrenceHeadsAndTheLatestRevision(t *testing.T) {
	rig := newWithdrawalRig(t)
	workbench, err := adapter.NewCommissionWorkbench(rig.stores.db)
	if err != nil {
		t.Fatal(err)
	}
	insertOccurrence := func(occurrence, version, corrects, kind string) {
		t.Helper()
		var revision any
		if corrects != "" {
			revision = corrects
		}
		var revisionKind, basis, revisedAt any
		if kind != "" {
			revisionKind, basis, revisedAt = kind, "SYN-DECISION-1", "2026-01-03T00:00:00Z"
		}
		if _, err := rig.stores.pool.Exec(t.Context(), `
INSERT INTO transport_fulfillment.transport_charge_occurrence
       (tenant_id, occurrence_ref, validity_version, journey_ref, legal_entity_ref, provider_ref, agreement_ref, reason,
        fact_basis, scope_ref, quantity, unit_ref, occurred_at, recorded_at, condition_basis, registered_by,
        corrects_version, revision_kind, revision_basis, revised_at, revised_by)
VALUES ('tenant-1', $1, $2, 'JRN/SYN-1', 'SYN-LE-1', 'partner-1', 'SYN-AGREEMENT-1/v1', 'ACTUAL_FULFILLMENT',
        'FULFILLMENT-SEGMENT/SEG-ADOPT', 'SEG-ADOPT', 1, 'SEGMENT', '2026-01-02T00:00:00Z', now(), 'AGREEMENT_DECLARED', 'SYN-OPERATOR',
        $3, $4, $5, $6::timestamptz, CASE WHEN $4::text IS NULL THEN NULL ELSE 'SYN-OPERATOR' END)`,
			occurrence, version, revision, revisionKind, basis, revisedAt); err != nil {
			t.Fatalf("插入发生项 %s %s：%v", occurrence, version, err)
		}
		if _, err := rig.stores.pool.Exec(t.Context(), `
INSERT INTO transport_fulfillment.transport_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
VALUES ('tenant-1', $1, $2, 'parcel-1')`, occurrence, version); err != nil {
			t.Fatalf("插入成员：%v", err)
		}
	}
	insertOccurrence("SYN-TCO-1", "V1", "", "")
	insertOccurrence("SYN-TCO-1", "V2", "V1", "INVALIDATED")
	insertOccurrence("SYN-TCO-2", "V9", "", "")
	insertOccurrence("SYN-TCO-2", "V10", "V9", "SUPERSEDED")
	if _, err := rig.stores.pool.Exec(t.Context(), `
INSERT INTO transport_fulfillment.transport_commission_agreement_revision
       (tenant_id, commission_id, revision, successor_object, successor_version, agreement_ref, procurement_legal_entity_ref,
        applies_from, basis, decided_by, registered_at, inserted_at)
VALUES ('tenant-1', 'commission-1', 2, 'SYN-AGREEMENT-1', 'v2', 'SYN-AGREEMENT-1/v2', 'SYN-LE-1', '2026-01-05T00:00:00Z', 'SYN-BASIS-1', 'SYN-OPERATOR', now(), now()),
       ('tenant-1', 'commission-1', 3, 'SYN-AGREEMENT-1', 'v3', 'SYN-AGREEMENT-1/v3', 'SYN-LE-1', '2026-01-07T00:00:00Z', 'SYN-BASIS-2', 'SYN-OPERATOR', now(), now())`); err != nil {
		t.Fatalf("插入换版：%v", err)
	}

	read, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant, customerscope.All(), ports.CommissionWorkbenchLook{})
	if err != nil {
		t.Fatalf("读工作清单：%v", err)
	}
	segments, commissions := read.Segments, read.Commissions
	var heads []string
	for _, segment := range segments {
		if segment.Segment != "SEG-ADOPT" {
			continue
		}
		for _, head := range segment.Heads {
			heads = append(heads, head.Occurrence+"@"+head.Version)
			if head.Journey != "JRN/SYN-1" || len(head.Objects) != 1 || head.Objects[0] != "parcel-1" {
				t.Fatalf("链头没带行程或成员：%+v", head)
			}
			if wantInvalidated := head.Occurrence == "SYN-TCO-1"; head.Invalidated != wantInvalidated {
				t.Fatalf("%s 失效 = %v，want %v", head.Occurrence, head.Invalidated, wantInvalidated)
			}
		}
	}
	if len(heads) != 2 || heads[0] != "SYN-TCO-1@V2" || heads[1] != "SYN-TCO-2@V10" {
		t.Fatalf("链头 = %v，want [SYN-TCO-1@V2 SYN-TCO-2@V10]", heads)
	}
	if len(commissions) != 1 {
		t.Fatalf("委托 %d 份", len(commissions))
	}
	got := commissions[0]
	if got.Revision != 3 || got.RevisedVersion != "v3" || got.RevisedFrom.IsZero() || got.AgreementVersion == "v3" {
		t.Fatalf("换版要点 = 第 %d 次 %s 自 %v，提交时 %s", got.Revision, got.RevisedVersion, got.RevisedFrom, got.AgreementVersion)
	}
}

// Covers: 工作清单列不全时不悄悄截掉要办的事——还没指定委托的段排在最前，哪怕它比已指定的段都早；读口同时交出册上的段数、
// 还没指定的段数与委托份数，页面据此说还有多少没列出。
func TestTheCommissionWorkbenchKeepsUnassignedSegmentsAndCountsWhatItLeftOut(t *testing.T) {
	rig := newWithdrawalRig(t)
	if rig.adopt(t, "SEG-ADOPT", 0) != application.CommissionAdopted {
		t.Fatal("采用不成")
	}
	if _, err := rig.stores.pool.Exec(t.Context(), `
INSERT INTO transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref, closed, recorded_at)
VALUES ('tenant-1', 'SYN-SEG-OLD-UNASSIGNED', false, '2020-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("插入更早的段：%v", err)
	}
	workbench := adapter.NewCommissionWorkbenchListing(t, rig.stores.db, 1)
	read, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant, customerscope.All(), ports.CommissionWorkbenchLook{})
	if err != nil {
		t.Fatalf("读工作清单：%v", err)
	}
	if len(read.Segments) != 2 || read.Segments[0].Segment != "SYN-SEG-OLD-UNASSIGNED" || read.Segments[1].Segment != "SEG-ADOPT" {
		t.Fatalf("只列一段时该先列还没指定委托的那段，列出的委托名下的段也不能落下：%+v", read.Segments)
	}
	if read.SegmentTotal < 2 || read.AwaitingTotal != read.SegmentTotal-1 || read.CommissionTotal != 1 {
		t.Fatalf("总数 = 段 %d、没指定 %d、委托 %d", read.SegmentTotal, read.AwaitingTotal, read.CommissionTotal)
	}
}

// Covers: 点名一段、一份委托与检索——点名的段不列委托，点名的委托带着采用它的段；检索词与点名的货合上任一样就算，总数数的是合上的。
// 段上还有没有货照此刻的参与答。
func TestTheCommissionWorkbenchNarrowsToWhatIsAskedFor(t *testing.T) {
	rig := newWithdrawalRig(t)
	if rig.adopt(t, "SEG-ADOPT", 0) != application.CommissionAdopted {
		t.Fatal("采用不成")
	}
	if _, err := rig.stores.pool.Exec(t.Context(), `
INSERT INTO transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref, closed, recorded_at)
VALUES ('tenant-1', 'SYN-SEG-OTHER', false, '2020-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("插入另一段：%v", err)
	}
	workbench, err := adapter.NewCommissionWorkbench(rig.stores.db)
	if err != nil {
		t.Fatal(err)
	}
	read := func(look ports.CommissionWorkbenchLook) (segments, commissions string, total int) {
		t.Helper()
		answer, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant, customerscope.All(), look)
		if err != nil {
			t.Fatalf("读 %+v：%v", look, err)
		}
		for _, segment := range answer.Segments {
			segments += segment.Segment + " "
			if segment.Segment == "SEG-ADOPT" && !segment.InControl {
				t.Errorf("SEG-ADOPT 上还有货，答成了没有")
			}
		}
		for _, commission := range answer.Commissions {
			commissions += commission.Commission + " "
		}
		return segments, commissions, answer.CommissionTotal
	}
	all, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant, customerscope.All(), ports.CommissionWorkbenchLook{})
	if err != nil || len(all.Commissions) != 1 {
		t.Fatalf("委托 %+v，err = %v", all.Commissions, err)
	}
	member := all.Commissions[0].Members[0]
	for name, test := range map[string]struct {
		look                  ports.CommissionWorkbenchLook
		segments, commissions string
		total                 int
	}{
		"点名一段":   {ports.CommissionWorkbenchLook{Segment: "SYN-SEG-OTHER"}, "SYN-SEG-OTHER ", "", 1},
		"点名一份":   {ports.CommissionWorkbenchLook{Commission: "commission-1"}, "SEG-ADOPT ", "commission-1 ", 1},
		"没有这一份":  {ports.CommissionWorkbenchLook{Commission: "commission-9"}, "", "", 0},
		"按段号搜":   {ports.CommissionWorkbenchLook{Keyword: "seg-adopt"}, "SEG-ADOPT ", "commission-1 ", 1},
		"按货搜":    {ports.CommissionWorkbenchLook{Keyword: member}, "SEG-ADOPT ", "commission-1 ", 1},
		"搜不到":    {ports.CommissionWorkbenchLook{Keyword: "SYN-NOTHING"}, "", "", 0},
		"百分号照字面": {ports.CommissionWorkbenchLook{Keyword: "%"}, "", "", 0},
		"点名货":    {ports.CommissionWorkbenchLook{Objects: []string{member}}, "SEG-ADOPT ", "commission-1 ", 1},
		"两样取并":   {ports.CommissionWorkbenchLook{Keyword: "SYN-NOTHING", Objects: []string{member}}, "SEG-ADOPT ", "commission-1 ", 1},
	} {
		if segments, commissions, total := read(test.look); segments != test.segments || commissions != test.commissions || total != test.total {
			t.Errorf("%s = 段 %q、委托 %q、共 %d，want %q、%q、%d", name, segments, commissions, total, test.segments, test.commissions, test.total)
		}
	}
}

// Covers: 声明了本公司自营的段不等委托——它不在工作清单上，册上的段数与还没指定的段数都不算它；解除自营声明之后它又回到还没指定。
func TestTheCommissionWorkbenchLeavesOutSelfPerformedSegments(t *testing.T) {
	rig := newSelfPerformanceRig(t)
	workbench, err := adapter.NewCommissionWorkbench(rig.stores.db)
	if err != nil {
		t.Fatal(err)
	}
	read := func() (listed bool, segments, awaiting int) {
		t.Helper()
		answer, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant, customerscope.All(), ports.CommissionWorkbenchLook{})
		if err != nil {
			t.Fatalf("读工作清单：%v", err)
		}
		for _, segment := range answer.Segments {
			if segment.Segment == "SEG-ADOPT" {
				listed = true
			}
		}
		return listed, answer.SegmentTotal, answer.AwaitingTotal
	}

	listed, segmentsBefore, awaitingBefore := read()
	if !listed || awaitingBefore < 1 {
		t.Fatalf("声明之前 SEG-ADOPT 该列着、算在还没指定里：列着 %v、没指定 %d", listed, awaitingBefore)
	}
	if result := rig.declare(t, "本公司车队跑这一段", 0); result.Outcome() != application.SelfPerformanceDeclared {
		t.Fatalf("声明 = %s", result.Outcome())
	}
	if listed, segments, awaiting := read(); listed || segments != segmentsBefore-1 || awaiting != awaitingBefore-1 {
		t.Fatalf("自营之后 = 列着 %v、段 %d、没指定 %d，want 不列、段 %d、没指定 %d",
			listed, segments, awaiting, segmentsBefore-1, awaitingBefore-1)
	}
	if result := rig.withdrawSelfPerformance(t, 1); result.Outcome() != application.SelfPerformanceWithdrawn {
		t.Fatalf("解除 = %s", result.Outcome())
	}
	if listed, segments, awaiting := read(); !listed || segments != segmentsBefore || awaiting != awaitingBefore {
		t.Fatalf("解除之后 = 列着 %v、段 %d、没指定 %d，want 列着、段 %d、没指定 %d",
			listed, segments, awaiting, segmentsBefore, awaitingBefore)
	}
}
