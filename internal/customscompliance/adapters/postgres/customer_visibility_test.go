package postgres_test

import (
	"slices"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 清关各册按清关单上包裹的客户收窄（ADR-0385）——甲单只有头一家、乙单只有第二家、丙单两家都有；只看得见头一家的人在案件、
// 提交版本与外部结果上都只见甲单那一行，总数同收；归不到版本的外部结果只有看得见全部客户的人看得见。门禁条件指着申报单元的随单收，
// 不指任何单元与包裹的是配置，照列。其余各册在同一份收窄下答得出。
func TestCustomsRegistersShowOnlyVisibleCustomersAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), statement, args...); err != nil {
			t.Fatalf("播种：%v\n%s", err, statement)
		}
	}
	for name, customers := range map[string][]string{"A": {"SYN-ACC-1"}, "B": {"SYN-ACC-2"}, "C": {"SYN-ACC-1", "SYN-ACC-2"}} {
		exec(`INSERT INTO customs_compliance.customs_case
			(tenant_id, jurisdiction_ref, direction, procedure_ref, obligation_ref, case_id, parcels, roles, established_at)
			SELECT 'SYN-T1', 'SYN-J', 'EXPORT', 'SYN-P', 'SYN-O-' || $1::text, 'SYN-CASE-' || $1::text,
			       jsonb_agg(jsonb_build_object('parcel', 'SYN-PCL-' || $1::text || '-' || customer, 'customer', customer, 'sourceRef', 'SYN-S')), '[]', now()
			  FROM unnest($2::text[]) AS customer`, name, customers)
		exec(`INSERT INTO customs_compliance.declaration_unit (tenant_id, unit_id, case_id, procedure_ref, members, formed_at)
			VALUES ('SYN-T1', 'SYN-UNIT-' || $1::text, 'SYN-CASE-' || $1::text, 'SYN-P', '["SYN-M"]', now())`, name)
		exec(`INSERT INTO customs_compliance.declaration_submission
			(tenant_id, unit_id, procedure_ref, version_id, content_digest, members, dossier_ref, roles_ref, readiness_basis, authority_ref,
			 fixed_at, recorded_at, is_current)
			VALUES ('SYN-T1', 'SYN-UNIT-' || $1::text, 'SYN-P', 'SYN-VER-' || $1::text, 'SYN-D', '["SYN-M"]', 'SYN-DO', 'SYN-R', 'SYN-B', 'SYN-A', now(), now(), true)`, name)
		exec(`INSERT INTO customs_compliance.external_result
			(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at)
			VALUES ('SYN-T1', 'SYN-RES-' || $1::text, 'SYN-D', false, false,
			        jsonb_build_object('layer', $2::text, 'sourceId', 'SYN-RES-' || $1::text, 'role', 'CUSTOMS', 'rawSemantics', 'SYN', 'rule', 'SYN-RULE/v1',
			          'version', 'SYN-VER-' || $1::text, 'attempt', 1, 'scope', 'SYN-SCOPE', 'occurredAt', '2026-08-14T09:30:00Z', 'receivedAt', '2026-08-14T09:31:00Z'),
			        'SYN-VER-' || $1::text, now())`, name, cataloguepage.Words[domain.ResultLayer]()[0])
		exec(`INSERT INTO customs_compliance.gate_condition_catalog (tenant_id, scope_ref, action, boundary_ref, registered_at)
			VALUES ('SYN-T1', 'SYN-UNIT-' || $1::text, 'LOADING_DEPARTURE', 'SYN-B', now())`, name)
	}
	exec(`INSERT INTO customs_compliance.external_result (tenant_id, source_id, content_digest, unattributable, raw_semantics, layer_conflict, recorded_at)
		VALUES ('SYN-T1', 'SYN-RES-NOBODY', 'SYN-D', true, 'SYN', false, now())`)
	exec(`INSERT INTO customs_compliance.gate_condition_catalog (tenant_id, scope_ref, action, boundary_ref, registered_at)
		VALUES ('SYN-T1', '*', 'LOADING_DEPARTURE', 'SYN-B', now())`)

	views := built(adapter.NewOperationsRecordViews(db))(t)
	cases := built(adapter.NewCaseRegisterCatalogue(db))(t)
	duty := built(adapter.NewDutyReconciliationCatalogue(db))(t)
	gates := built(adapter.NewGateConditionCatalogue(db))(t)
	tenant := viewValue(t, domain.NewTenantID, "SYN-T1")
	list := func(customers customerscope.Visibility) map[string][]string {
		answers := map[string][]string{}
		put := func(register string, page keyedPage) {
			if int(page.total) != len(page.keys) {
				t.Errorf("%s 总数 %d 与行数 %d 对不上：收窄没落到总数上", register, page.total, len(page.keys))
			}
			keys := append([]string{}, page.keys...)
			slices.Sort(keys)
			answers[register] = keys
		}
		casePage, err := views.ListCustomsCases(t.Context(), tenant, customers, 50, firstPage(t, ports.CustomsCasePages))
		put("案件", keyed(t, casePage, err, func(row ports.CustomsCaseRecord) string { return row.Case }))
		versions, err := views.ListSubmissionVersions(t.Context(), tenant, customers, 50, firstPage(t, ports.SubmissionVersionPages))
		put("提交版本", keyed(t, versions, err, func(row ports.SubmissionVersionRecord) string { return row.Unit }))
		results, err := views.ListExternalResults(t.Context(), tenant, customers, "", 50, firstPage(t, ports.ExternalResultPages))
		put("外部结果", keyed(t, results, err, func(row ports.ExternalResultViewRecord) string { return row.Source }))
		conditions, err := gates.ListGateConditions(t.Context(), tenant, customers, 50, firstPage(t, ports.GateConditionPages))
		put("门禁条件", keyed(t, conditions, err, func(row ports.GateConditionCatalogueEntry) string { return row.Scope.String() }))
		for register, err := range map[string]error{
			"动作准入判断": second(views.ListActionAdmissionJudgements(t.Context(), tenant, customers, 50, firstPage(t, ports.AdmissionJudgementPages))),
			"卡关对象":   second(views.ListUnadmittedObjects(t.Context(), tenant, customers, 50, firstPage(t, ports.UnadmittedObjectPages))),
			"外部舱单引用": second(views.ListExternalManifestReferences(t.Context(), tenant, customers, 50, firstPage(t, ports.ExternalManifestReferencePages))),
			"就绪判断":   second(cases.ListReadinessJudgments(t.Context(), tenant, customers, 50, firstPage(t, ports.ReadinessJudgmentPages))),
			"提交授权":   second(cases.ListSubmissionAuthorities(t.Context(), tenant, customers, 50, firstPage(t, ports.SubmissionAuthorityPages))),
			"关闭义务":   second(cases.ListClosureObligations(t.Context(), tenant, customers, 50, firstPage(t, ports.ClosureObligationPages))),
			"税费协作":   second(duty.ListDutyCollaborations(t.Context(), tenant, customers, 50, firstPage(t, ports.DutyCollaborationPages))),
			"税费核验":   second(duty.ListDutyVerifications(t.Context(), tenant, customers, 50, firstPage(t, ports.DutyVerificationPages))),
		} {
			if err != nil {
				t.Errorf("%s 收窄后答不出：%v", register, err)
			}
		}
		return answers
	}
	expect := func(who string, got map[string][]string, want map[string][]string) {
		t.Helper()
		for register, keys := range want {
			if !slices.Equal(got[register], keys) {
				t.Errorf("%s 的%s = %v，应为 %v", who, register, got[register], keys)
			}
		}
	}
	expect("只看得见头一家的", list(customerscope.New(false, []string{"SYN-ACC-1"})), map[string][]string{
		"案件": {"SYN-CASE-A"}, "提交版本": {"SYN-UNIT-A"}, "外部结果": {"SYN-RES-A"}, "门禁条件": {"*", "SYN-UNIT-A"},
	})
	expect("两家都看得见的", list(customerscope.New(false, []string{"SYN-ACC-1", "SYN-ACC-2"})), map[string][]string{
		"案件": {"SYN-CASE-A", "SYN-CASE-B", "SYN-CASE-C"}, "外部结果": {"SYN-RES-A", "SYN-RES-B", "SYN-RES-C"},
	})
	expect("什么都没授的", list(customerscope.Visibility{}), map[string][]string{"案件": {}, "提交版本": {}, "外部结果": {}, "门禁条件": {"*"}})
	expect("看得见全部的", list(customerscope.All()), map[string][]string{
		"案件": {"SYN-CASE-A", "SYN-CASE-B", "SYN-CASE-C"}, "外部结果": {"SYN-RES-A", "SYN-RES-B", "SYN-RES-C", "SYN-RES-NOBODY"},
	})
}

func second[Answer any](_ Answer, err error) error { return err }
