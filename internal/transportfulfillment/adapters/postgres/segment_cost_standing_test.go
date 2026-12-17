package postgres_test

import (
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 证按件的成本状况：一件离没离段、它的运费有没有确定的答复。各册的行照适配器落下的形状直接写，夹具全部合成，
// 证据只记 S。形成、离段与重算请求连起来走的那一遍在 cmd/parcel-dispatch。

const costTenant = "SYN-TENANT-COST-STANDING"

// costAt 之前登记的都早于采用，之后的都晚于采用。
var costAt = time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)

type costFixture struct {
	t    *testing.T
	pool *pgxpool.Pool
}

func (fixture costFixture) exec(sql string, arguments ...any) {
	fixture.t.Helper()
	if _, err := fixture.pool.Exec(fixture.t.Context(), sql, arguments...); err != nil {
		fixture.t.Fatalf("写夹具：%v", err)
	}
}

func (fixture costFixture) segment(segment string, closed bool) {
	fixture.exec(`INSERT INTO transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref, closed, closed_at, recorded_at)
		VALUES ($1, $2, $3, CASE WHEN $3 THEN $4::timestamptz + interval '3 hours' END, $4)`, costTenant, segment, closed, costAt)
}

// participation 立一条参与；endKind 空即还在段上，recorded 说离段那次登记有没有记下登记时刻。
func (fixture costFixture) participation(segment, object, endKind string, recorded bool) {
	var kind, basis *string
	var endedAt, endRecordedAt *time.Time
	if endKind != "" {
		ended, end := costAt.Add(time.Hour), "SYN-END/"+object
		kind, basis, endedAt = &endKind, &end, &ended
		if recorded {
			endRecordedAt = &ended
		}
	}
	fixture.exec(`INSERT INTO transport_fulfillment.fulfillment_participation
			(tenant_id, segment_ref, object_ref, entry_kind, entry_basis, entered_at, end_kind, end_basis, ended_at, end_recorded_at, recorded_at)
		VALUES ($1, $2, $3, 'TRANSPORT_HANDOVER', 'SYN-ENTRY/' || $3, $4, $5, $6, $7, $8, $4)`,
		costTenant, segment, object, costAt, kind, basis, endedAt, endRecordedAt)
}

func (fixture costFixture) adopt(segment, commission string, generation int, at time.Time) {
	fixture.exec(`INSERT INTO transport_fulfillment.transport_commission
			(tenant_id, commission_id, provider_ref, agreement_ref, conditions_ref, role_ref, responsibility_ref, members,
			 submitted_at, content_digest, recorded_at, inserted_at, procurement_legal_entity_ref)
		VALUES ($1, $2, 'SYN-PROVIDER', 'SYN-AGREEMENT', 'SYN-CONDITIONS', 'SYN-ROLE', 'SYN-RESPONSIBILITY', '["SYN-MEMBER"]'::jsonb,
		        $3, 'syn-digest', $3, $3, 'SYN-ENTITY')`, costTenant, commission, costAt)
	var previous *int
	if generation > 1 {
		before := generation - 1
		previous = &before
	}
	fixture.exec(`INSERT INTO transport_fulfillment.segment_commission_adoption
			(tenant_id, segment_ref, commission_id, provider_ref, start_basis, started_at, content_digest, recorded_at, generation, previous_generation)
		VALUES ($1, $2, $3, 'SYN-PROVIDER', 'SYN-START', $4, 'syn-digest', $4, $5, $6)`,
		costTenant, segment, commission, at, generation, previous)
}

func (fixture costFixture) withdraw(segment, commission string, generation int, at time.Time) {
	fixture.exec(`INSERT INTO transport_fulfillment.segment_commission_adoption_withdrawal
			(tenant_id, segment_ref, generation, commission_id, withdrawn_by, start_change, start_before_basis, start_before_at, recorded_at)
		VALUES ($1, $2, $3, $4, 'https://id.syn.example#SYN-OPERATOR-01', 'WITHDRAWN', 'SYN-START', $5, $5)`,
		costTenant, segment, generation, commission, at)
}

// occurrence 落一版实际履约发生项；corrects 空即首版。
func (fixture costFixture) occurrence(segment, reference, version, corrects, revision, unit string, at time.Time, members ...string) {
	var correctsVersion, revisionKind, revisionBasis *string
	var revisedAt *time.Time
	if corrects != "" {
		basis := "SYN-REVISION"
		correctsVersion, revisionKind, revisionBasis, revisedAt = &corrects, &revision, &basis, &at
	}
	fixture.exec(`INSERT INTO transport_fulfillment.transport_charge_occurrence
			(tenant_id, occurrence_ref, validity_version, journey_ref, legal_entity_ref, provider_ref, agreement_ref, reason, fact_basis,
			 scope_ref, quantity, unit_ref, occurred_at, corrects_version, revision_kind, revision_basis, revised_at, recorded_at,
			 condition_basis, registered_by)
		VALUES ($1, $2, $3, 'SYN-JOURNEY', 'SYN-ENTITY', 'SYN-PROVIDER', 'SYN-AGREEMENT/v1', 'ACTUAL_FULFILLMENT', 'FULFILLMENT-SEGMENT/' || $4,
		        $4, 1, $5, $6, $7, $8, $9, $10, $11, 'AGREEMENT_DECLARED', 'SYN-REGISTRANT')`,
		costTenant, reference, version, segment, unit, costAt, correctsVersion, revisionKind, revisionBasis, revisedAt, at)
	for _, member := range members {
		fixture.exec(`INSERT INTO transport_fulfillment.transport_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
			VALUES ($1, $2, $3, $4)`, costTenant, reference, version, member)
	}
}

func (fixture costFixture) registered(segment, object, commission, state string) {
	switch state {
	case "UNFORMED":
		fixture.exec(`INSERT INTO transport_fulfillment.actual_fulfillment_unformed
				(tenant_id, segment_ref, object_ref, commission_id, commission_revision, ended_at, reason, agreement_object, agreement_version,
				 first_answered_at, last_answered_at, state)
			VALUES ($1, $2, $3, $4, 1, $5, 'NOT_CONFIGURED', 'SYN-AGREEMENT', 'v1', $5, $5, 'UNFORMED')`,
			costTenant, segment, object, commission, costAt)
	case "NOT_CHARGED":
		fixture.exec(`INSERT INTO transport_fulfillment.actual_fulfillment_unformed
				(tenant_id, segment_ref, object_ref, commission_id, commission_revision, ended_at, first_answered_at, last_answered_at,
				 state, not_charged_by, settled_at)
			VALUES ($1, $2, $3, $4, 1, $5, $5, $5, 'NOT_CHARGED', 'SYN-AGREEMENT/v1', $5)`,
			costTenant, segment, object, commission, costAt)
	default:
		fixture.t.Fatalf("夹具不认得的状态 %s", state)
	}
}

// Covers: dox/contexts/settlement-accounting.md「规则」直接成本那一条读的按件成本状况——同一段上的几件各答各的：还没离段；离了段、运费
// 还没算出来；形成了发生项（按件计只盖成员，按段计盖整段）；协议不计费；挂着未形成；明确终止离段与本册还不记离段登记时刻时离的段，系统不会自己再算。
func TestEachObjectOnASegmentAnswersForItsOwnCost(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	fixture := costFixture{t: t, pool: pool}
	fixture.segment("SYN-SEG-PIECE", false)
	fixture.adopt("SYN-SEG-PIECE", "SYN-TC-PIECE", 1, costAt)
	fixture.participation("SYN-SEG-PIECE", "SYN-ON-BOARD", "", false)
	for _, object := range []string{"SYN-PENDING", "SYN-FORMED", "SYN-FREE", "SYN-UNFORMED", "SYN-BY-HAND", "SYN-SUPERSEDED"} {
		fixture.participation("SYN-SEG-PIECE", object, "NEXT_HANDOVER", true)
	}
	fixture.participation("SYN-SEG-PIECE", "SYN-TERMINATED", "CONTROL_TERMINATED", true)
	fixture.participation("SYN-SEG-PIECE", "SYN-EARLIER", "NEXT_HANDOVER", false)
	fixture.occurrence("SYN-SEG-PIECE", "SYN-TCO-FORMED", "V1", "", "", "PIECE", costAt, "SYN-FORMED")
	// 人工登的那一项不会去了结未形成册：册上还挂着，但已经有一项盖住它。
	fixture.registered("SYN-SEG-PIECE", "SYN-BY-HAND", "SYN-TC-PIECE", "UNFORMED")
	fixture.occurrence("SYN-SEG-PIECE", "SYN-TCO-BY-HAND", "V1", "", "", "PIECE", costAt, "SYN-BY-HAND")
	// 替代之后的那一版换了成员，旧版的成员不再算。
	fixture.occurrence("SYN-SEG-PIECE", "SYN-TCO-REPLACED", "V1", "", "", "PIECE", costAt, "SYN-SUPERSEDED")
	fixture.occurrence("SYN-SEG-PIECE", "SYN-TCO-REPLACED", "V2", "V1", "SUPERSEDED", "PIECE", costAt.Add(time.Hour), "SYN-FORMED")
	fixture.registered("SYN-SEG-PIECE", "SYN-FREE", "SYN-TC-PIECE", "NOT_CHARGED")
	fixture.registered("SYN-SEG-PIECE", "SYN-UNFORMED", "SYN-TC-PIECE", "UNFORMED")

	fixture.segment("SYN-SEG-WHOLE", true)
	fixture.adopt("SYN-SEG-WHOLE", "SYN-TC-WHOLE", 1, costAt)
	fixture.participation("SYN-SEG-WHOLE", "SYN-FORMED", "EFFECTIVE_DELIVERY", true)
	fixture.participation("SYN-SEG-WHOLE", "SYN-PENDING", "EFFECTIVE_DELIVERY", true)
	fixture.occurrence("SYN-SEG-WHOLE", "SYN-TCO-WHOLE", "V1", "", "", "SEGMENT", costAt, "SYN-FORMED")

	standings, err := adapter.NewSegmentCostStandings(db)
	if err != nil {
		t.Fatal(err)
	}
	objects := []string{"SYN-ON-BOARD", "SYN-PENDING", "SYN-FORMED", "SYN-FREE", "SYN-UNFORMED", "SYN-BY-HAND", "SYN-SUPERSEDED", "SYN-TERMINATED", "SYN-EARLIER"}
	tenant := deliveryValue(t, domain.NewTenantID, costTenant)
	rows, err := standings.SegmentCostStandingsOfObjects(t.Context(), tenant, objects)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]ports.SegmentCostAnswer{
		"SYN-SEG-PIECE/SYN-PENDING":    ports.SegmentCostPending,
		"SYN-SEG-PIECE/SYN-FORMED":     ports.SegmentCostAnswered,
		"SYN-SEG-PIECE/SYN-FREE":       ports.SegmentCostAnswered,
		"SYN-SEG-PIECE/SYN-UNFORMED":   ports.SegmentCostUnformed,
		"SYN-SEG-PIECE/SYN-BY-HAND":    ports.SegmentCostAnswered,
		"SYN-SEG-PIECE/SYN-SUPERSEDED": ports.SegmentCostPending,
		"SYN-SEG-PIECE/SYN-TERMINATED": ports.SegmentCostNotAsked,
		"SYN-SEG-PIECE/SYN-EARLIER":    ports.SegmentCostNotAsked,
		"SYN-SEG-WHOLE/SYN-FORMED":     ports.SegmentCostAnswered,
		"SYN-SEG-WHOLE/SYN-PENDING":    ports.SegmentCostAnswered,
	}
	if len(rows) != len(want)+1 {
		t.Fatalf("成本状况 %d 行，want %d：%+v", len(rows), len(want)+1, rows)
	}
	for _, row := range rows {
		name := row.Segment + "/" + row.Object
		if !row.Commissioned || row.SelfPerformed || row.Closed != (row.Segment == "SYN-SEG-WHOLE") {
			t.Errorf("%s 段上的几格 = %+v", name, row)
		}
		if name == "SYN-SEG-PIECE/SYN-ON-BOARD" {
			if row.Left {
				t.Errorf("%s 还在段上，却答离了段", name)
			}
			continue
		}
		if !row.Left || row.CostAnswer != want[name] {
			t.Errorf("%s = 离段 %v、答复 %d，want 离段、%d", name, row.Left, row.CostAnswer, want[name])
		}
	}

	participants, err := standings.SegmentParticipants(t.Context(), tenant, "SYN-SEG-WHOLE")
	if err != nil || len(participants) != 2 {
		t.Fatalf("段上的参与 = %+v %v", participants, err)
	}
}

// 运营判过发生项不成立也是确定的答复，到这一段再采用委托为止；不计费只认此刻采用的那一份答的，换了委托要等新的那一份再答。
func TestAnAnswerBelongsToTheAdoptionItWasGivenUnder(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	fixture := costFixture{t: t, pool: pool}
	fixture.segment("SYN-SEG-SWAP", false)
	fixture.adopt("SYN-SEG-SWAP", "SYN-TC-WRONG", 1, costAt)
	fixture.participation("SYN-SEG-SWAP", "SYN-INVALIDATED", "NEXT_HANDOVER", true)
	fixture.participation("SYN-SEG-SWAP", "SYN-FREE", "NEXT_HANDOVER", true)
	fixture.occurrence("SYN-SEG-SWAP", "SYN-TCO-WRONG", "V1", "", "", "PIECE", costAt.Add(time.Hour), "SYN-INVALIDATED")
	fixture.occurrence("SYN-SEG-SWAP", "SYN-TCO-WRONG", "V2", "V1", "INVALIDATED", "PIECE", costAt.Add(2*time.Hour), "SYN-INVALIDATED")
	fixture.registered("SYN-SEG-SWAP", "SYN-FREE", "SYN-TC-WRONG", "NOT_CHARGED")

	standings, err := adapter.NewSegmentCostStandings(db)
	if err != nil {
		t.Fatal(err)
	}
	answers := func() []ports.SegmentCostAnswer {
		t.Helper()
		rows, err := standings.SegmentCostStandingsOfObjects(t.Context(), deliveryValue(t, domain.NewTenantID, costTenant),
			[]string{"SYN-FREE", "SYN-INVALIDATED"})
		if err != nil || len(rows) != 2 {
			t.Fatalf("成本状况 = %+v %v", rows, err)
		}
		return []ports.SegmentCostAnswer{rows[0].CostAnswer, rows[1].CostAnswer}
	}
	if got := answers(); !slices.Equal(got, []ports.SegmentCostAnswer{ports.SegmentCostAnswered, ports.SegmentCostAnswered}) {
		t.Fatalf("第一份委托之下 = %v", got)
	}

	fixture.withdraw("SYN-SEG-SWAP", "SYN-TC-WRONG", 1, costAt.Add(3*time.Hour))
	fixture.adopt("SYN-SEG-SWAP", "SYN-TC-RIGHT", 2, costAt.Add(4*time.Hour))
	if got := answers(); !slices.Equal(got, []ports.SegmentCostAnswer{ports.SegmentCostPending, ports.SegmentCostPending}) {
		t.Fatalf("换了委托、新的那一份还没答 = %v", got)
	}
}
