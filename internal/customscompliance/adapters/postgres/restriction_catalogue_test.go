package postgres_test

import (
	"slices"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// seedInternalRestriction 播一份约束 scope 出库与末端派送的内部合规限制；liftInternalRestriction 解除其中指定的几项，
// 不指定即全部。
func seedInternalRestriction(t *testing.T, fixture *viewFixture, tenant, id, scope string, startedAt time.Time) {
	t.Helper()
	fixture.seed(t,
		`INSERT INTO customs_compliance.internal_compliance_restriction
			(tenant_id, restriction_id, source_ref, basis_ref, decision_mode, decided_by_ref, release_condition_ref, started_at)
		 VALUES ($1, $2, 'SYN-TRADE-COMPLIANCE', 'SYN-RULE-DUAL-USE', 'MANUAL', 'SYN-REVIEWER', 'SYN-LICENCE', $3)`,
		tenant, id, startedAt)
	fixture.seed(t,
		`INSERT INTO customs_compliance.internal_restriction_coverage (tenant_id, restriction_id, scope_ref, action, initial_standing)
		 VALUES ($1, $2, $3, 'OUTBOUND_RELEASE', 'IN_FORCE'), ($1, $2, $3, 'FINAL_DELIVERY', 'IN_FORCE')`,
		tenant, id, scope)
}

func liftInternalRestriction(t *testing.T, fixture *viewFixture, tenant, id, scope string, at time.Time, actions ...string) {
	t.Helper()
	if len(actions) == 0 {
		actions = []string{"OUTBOUND_RELEASE", "FINAL_DELIVERY"}
	}
	fixture.seed(t,
		`INSERT INTO customs_compliance.internal_restriction_decision
			(tenant_id, restriction_id, decision_id, kind, source_ref, evidence_ref, decided_by_ref, authority_ref, decided_at)
		 VALUES ($1, $2, $2 || '-LIFT', 'RELEASE', 'SYN-TRADE-COMPLIANCE', 'SYN-LICENCE-01', 'SYN-REVIEWER', 'SYN-MANDATE', $3)`,
		tenant, id, at)
	fixture.seed(t,
		`INSERT INTO customs_compliance.internal_restriction_decision_item (tenant_id, restriction_id, decision_id, kind, scope_ref, action)
		 SELECT $1, $2, $2 || '-LIFT', 'RELEASE', $3, unnest($4::text[])`,
		tenant, id, scope, actions)
}

// Covers: 只解除了一部分覆盖项的内部合规限制仍算扣着，读回带着那份决定与它管的那几项；检索认得出覆盖项上的包裹号。
func TestAPartlyLiftedInternalRestrictionStaysInForce(t *testing.T) {
	fixture := newViewFixture(t)
	seedInternalRestriction(t, fixture, "tenant-a", "SYN-OWN-PART", "SYN-PCL-07", viewBaseAt)
	liftInternalRestriction(t, fixture, "tenant-a", "SYN-OWN-PART", "SYN-PCL-07", viewBaseAt.Add(time.Hour), "OUTBOUND_RELEASE")
	catalogue := built(adapter.NewRestrictionCatalogue(fixture.db))(t)
	query := pageQuery(t, ports.InternalRestrictionPages, map[string][]string{"inForce": {"true"}, "q": {"pcl-07"}})
	rows, err := rowsOf(catalogue.ListInternalRestrictions(t.Context(), tenantA(t), customerscope.All(), 10, query))
	if err != nil || len(rows) != 1 || len(rows[0].Coverage()) != 2 || len(rows[0].Decisions()) != 1 ||
		len(rows[0].Decisions()[0].Covers()) != 1 || rows[0].Decisions()[0].Covers()[0].Action != domain.OutboundRelease {
		t.Fatalf("解除了一部分的限制走样：err=%v rows=%+v", err, rows)
	}
}

// Covers: 限制按包裹与报关批次的客户收窄（ADR-0385）——监管限制看它指的批次，内部合规限制要它指的每一项都看得见；指不到任何
// 包裹与批次的只有看得见全部客户的人看得见。
func TestRestrictionsShowOnlyVisibleCustomers(t *testing.T) {
	fixture := newViewFixture(t)
	for name, customer := range map[string]string{"A": "SYN-ACC-1", "B": "SYN-ACC-2"} {
		fixture.seed(t,
			`INSERT INTO customs_compliance.customs_case
				(tenant_id, jurisdiction_ref, direction, procedure_ref, obligation_ref, case_id, parcels, roles, established_at)
			 VALUES ('tenant-a', 'SYN-J', 'IMPORT', 'SYN-P', 'SYN-O-' || $1::text, 'SYN-CASE-' || $1::text,
			         jsonb_build_array(jsonb_build_object('parcel', 'SYN-PCL-' || $1::text, 'customer', $2::text, 'sourceRef', 'SYN-S')), '[]', now())`,
			name, customer)
		fixture.seed(t,
			`INSERT INTO customs_compliance.declaration_unit (tenant_id, unit_id, case_id, procedure_ref, members, formed_at)
			 VALUES ('tenant-a', 'SYN-UNIT-' || $1::text, 'SYN-CASE-' || $1::text, 'SYN-P', jsonb_build_array('SYN-PCL-' || $1::text), now())`, name)
		fixture.seed(t,
			`INSERT INTO customs_compliance.regulatory_restriction
				(tenant_id, restriction_id, decision_id, scope_ref, constrains, effective_at)
			 VALUES ('tenant-a', 'SYN-HOLD-' || $1::text, 'SYN-RESULT', 'SYN-UNIT-' || $1::text, '["OUTBOUND_RELEASE"]', $2)`, name, viewBaseAt)
		seedInternalRestriction(t, fixture, "tenant-a", "SYN-OWN-"+name, "SYN-UNIT-"+name, viewBaseAt)
	}
	fixture.seed(t,
		`INSERT INTO customs_compliance.internal_restriction_coverage (tenant_id, restriction_id, scope_ref, action, initial_standing)
		 VALUES ('tenant-a', 'SYN-OWN-B', 'SYN-UNIT-A', 'OUTBOUND_RELEASE', 'IN_FORCE')`)
	seedInternalRestriction(t, fixture, "tenant-a", "SYN-OWN-NOBODY", "SYN-UNKNOWN", viewBaseAt)

	catalogue := built(adapter.NewRestrictionCatalogue(fixture.db))(t)
	listed := func(customers customerscope.Visibility) (regulatory, internal []string) {
		t.Helper()
		first, err := catalogue.ListRegulatoryRestrictions(t.Context(), tenantA(t), customers, 10, firstPage(t, ports.RegulatoryRestrictionPages))
		if err != nil || int(first.Total) != len(first.Rows) {
			t.Fatalf("监管限制：err=%v total=%d rows=%d", err, first.Total, len(first.Rows))
		}
		for _, row := range first.Rows {
			regulatory = append(regulatory, row.ID().String())
		}
		second, err := catalogue.ListInternalRestrictions(t.Context(), tenantA(t), customers, 10, firstPage(t, ports.InternalRestrictionPages))
		if err != nil || int(second.Total) != len(second.Rows) {
			t.Fatalf("内部合规限制：err=%v total=%d rows=%d", err, second.Total, len(second.Rows))
		}
		for _, row := range second.Rows {
			internal = append(internal, row.ID().String())
		}
		slices.Sort(regulatory)
		slices.Sort(internal)
		return regulatory, internal
	}
	if regulatory, internal := listed(customerscope.New(false, []string{"SYN-ACC-1"})); !slices.Equal(regulatory, []string{"SYN-HOLD-A"}) ||
		!slices.Equal(internal, []string{"SYN-OWN-A"}) {
		t.Fatalf("只看得见头一家的：%v %v", regulatory, internal)
	}
	if regulatory, internal := listed(customerscope.All()); len(regulatory) != 2 || len(internal) != 3 {
		t.Fatalf("看得见全部的：%v %v", regulatory, internal)
	}
	if regulatory, internal := listed(customerscope.Visibility{}); len(regulatory)+len(internal) != 0 {
		t.Fatalf("什么都没授的：%v %v", regulatory, internal)
	}
}
