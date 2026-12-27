package postgres_test

import (
	"testing"

	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// 待建清关单的两口在真库上（隔离合成 S）：规则册只列答要建案的、次序稳定；案件册按包裹答它在哪些方向上已有案件，关了案的也算。

func TestRequiredCaseRulesListOnlyTheRulesThatRequireACase(t *testing.T) {
	fixture := newViewFixture(t)
	for _, row := range []struct {
		tenant, jurisdiction, direction, procedure string
		required                                   bool
	}{
		{"SYN-TENANT-01", "SYN-JUR-SG", "IMPORT", "SYN-PROC-SG-IMPORT", true},
		{"SYN-TENANT-01", "SYN-JUR-CN", "EXPORT", "SYN-PROC-CN-EXPORT", true},
		{"SYN-TENANT-01", "SYN-JUR-CN", "IMPORT", "SYN-PROC-CN-IMPORT", false},
		{"SYN-TENANT-02", "SYN-JUR-CN", "EXPORT", "SYN-PROC-CN-EXPORT", true},
	} {
		fixture.seed(t,
			`INSERT INTO customs_compliance.case_requirement_rule (tenant_id, jurisdiction_ref, direction, procedure_ref, required, basis)
			 VALUES ($1, $2, $3, $4, $5, 'SYN-BASIS-SERVICE-TERMS')`,
			row.tenant, row.jurisdiction, row.direction, row.procedure, row.required)
	}
	view, err := adapter.NewCaseRequirementView(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	rules, err := view.ListRequiredCaseRules(t.Context(), viewValue(t, domain.NewTenantID, "SYN-TENANT-01"))
	if err != nil {
		t.Fatalf("列要建案的规则：%v", err)
	}
	if len(rules) != 2 ||
		rules[0].Direction != domain.ExportManifest || rules[0].Jurisdiction.String() != "SYN-JUR-CN" ||
		rules[1].Direction != domain.ImportManifest || rules[1].Procedure.String() != "SYN-PROC-SG-IMPORT" ||
		!rules[0].Judgment.Required || rules[0].Judgment.Basis != "SYN-BASIS-SERVICE-TERMS" {
		t.Fatalf("只列本租户答要建案的两条，出口在前：%+v", rules)
	}
	all, err := view.ListCaseRequirementRules(t.Context(), viewValue(t, domain.NewTenantID, "SYN-TENANT-01"))
	if err != nil || len(all) != 3 || all[1].Jurisdiction.String() != "SYN-JUR-CN" || all[1].Direction != domain.ImportManifest || all[1].Judgment.Required {
		t.Fatalf("全部规则里答不要求的那条也在、标着不要求：%+v %v", all, err)
	}
	declared, err := view.AnyCaseRequiredRule(t.Context(), viewValue(t, domain.NewTenantID, "SYN-TENANT-03"))
	if err != nil || declared {
		t.Fatalf("没登规则的租户 = %v / %v", declared, err)
	}
	declared, err = view.AnyCaseRequiredRule(t.Context(), viewValue(t, domain.NewTenantID, "SYN-TENANT-01"))
	if err != nil || !declared {
		t.Fatalf("登了要建案规则的租户 = %v / %v", declared, err)
	}
}

func TestParcelCaseDirectionsAnswerTheDirectionsEachParcelIsAlreadyCasedIn(t *testing.T) {
	fixture := newViewFixture(t)
	seedCase := func(tenant, caseID, direction string, parcels ...string) {
		fixture.seed(t,
			`INSERT INTO customs_compliance.customs_case
				(tenant_id, jurisdiction_ref, direction, procedure_ref, obligation_ref, case_id, parcels, roles, established_at)
			 VALUES ($1, 'SYN-JUR-CN', $3, 'SYN-PROC-'||$2, 'SYN-OBL-'||$2, $2,
			         (SELECT jsonb_agg(jsonb_build_object('parcel', p, 'customer', 'SYN-ACCOUNT-01', 'sourceRef', 'SYN-SRC-'||p))
			            FROM unnest($4::text[]) AS p),
			         '[]'::jsonb, $5)`,
			tenant, caseID, direction, parcels, viewBaseAt)
	}
	seedCase("SYN-TENANT-01", "SYN-CASE-EXPORT-01", "EXPORT", "SYN-PCL-01", "SYN-PCL-02")
	seedCase("SYN-TENANT-01", "SYN-CASE-IMPORT-01", "IMPORT", "SYN-PCL-01")
	seedCase("SYN-TENANT-02", "SYN-CASE-EXPORT-02", "EXPORT", "SYN-PCL-03")
	view, err := adapter.NewParcelCaseDirections(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	directions, err := view.CaseDirectionsOfParcels(t.Context(), viewValue(t, domain.NewTenantID, "SYN-TENANT-01"),
		[]string{"SYN-PCL-01", "SYN-PCL-02", "SYN-PCL-03", "SYN-PCL-04"})
	if err != nil {
		t.Fatalf("读包裹的案件方向：%v", err)
	}
	if len(directions) != 2 || len(directions["SYN-PCL-01"]) != 2 || len(directions["SYN-PCL-02"]) != 1 ||
		directions["SYN-PCL-02"][0] != domain.ExportManifest {
		t.Fatalf("01 两个方向、02 出口；他租户的 03 与没建案的 04 不出现：%+v", directions)
	}
	empty, err := view.CaseDirectionsOfParcels(t.Context(), viewValue(t, domain.NewTenantID, "SYN-TENANT-01"), nil)
	if err != nil || len(empty) != 0 {
		t.Fatalf("空清单 = %+v / %v", empty, err)
	}
}
