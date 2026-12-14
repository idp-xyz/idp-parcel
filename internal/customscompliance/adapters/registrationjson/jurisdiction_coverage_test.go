package registrationjson_test

import (
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

const coverageContent = `"jurisdictionRef": "SYN-JUR-UNION", "appliesFrom": "2026-01-01T00:00:00Z", "countries": ["FR", "DE"], "basis": "SYN-BASIS-UNION"`

// 两路译出同一份命令：受控批量口的租户取批文，在线口取操作者信封；名单照登记方写的交给编排，排序去重是领域的事。
func TestJurisdictionCoverageTranslatesOnBothChannels(t *testing.T) {
	batch, err := registrationjson.JurisdictionCoverageFromJSON([]byte(`{"tenantId": "SYN-TENANT-01", ` + coverageContent + `}`))
	if err != nil {
		t.Fatalf("受控批量口：%v", err)
	}
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	online, err := registrationjson.JurisdictionCoverageFromJSONForTenant([]byte(`{`+coverageContent+`}`), tenant)
	if err != nil {
		t.Fatalf("在线口：%v", err)
	}
	for name, command := range map[string]struct {
		tenant       string
		jurisdiction string
		appliesFrom  time.Time
		countries    []string
		basis        string
	}{
		"受控批量口": {batch.TenantID.String(), batch.Jurisdiction.String(), batch.AppliesFrom, batch.Countries, batch.Basis},
		"在线口":   {online.TenantID.String(), online.Jurisdiction.String(), online.AppliesFrom, online.Countries, online.Basis},
	} {
		if command.tenant != "SYN-TENANT-01" || command.jurisdiction != "SYN-JUR-UNION" || command.basis != "SYN-BASIS-UNION" ||
			!command.appliesFrom.Equal(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)) || !slices.Equal(command.countries, []string{"FR", "DE"}) {
			t.Fatalf("%s：命令 = %+v", name, command)
		}
	}
}

// 缺起点、空名单、目录之外的码、空依据、打错的键、在线口自报租户都当场拒；起点没有默认值，不替登记方填「现在」。
func TestJurisdictionCoverageTranslationRejectsMalformedInput(t *testing.T) {
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{
		"缺起点":     `{"jurisdictionRef": "SYN-JUR-UNION", "countries": ["DE"], "basis": "SYN-BASIS"}`,
		"缺辖区":     `{"appliesFrom": "2026-01-01T00:00:00Z", "countries": ["DE"], "basis": "SYN-BASIS"}`,
		"空名单":     `{"jurisdictionRef": "SYN-JUR-UNION", "appliesFrom": "2026-01-01T00:00:00Z", "countries": [], "basis": "SYN-BASIS"}`,
		"目录外的码":   `{"jurisdictionRef": "SYN-JUR-UNION", "appliesFrom": "2026-01-01T00:00:00Z", "countries": ["DE", "ZZ"], "basis": "SYN-BASIS"}`,
		"小写的码":    `{"jurisdictionRef": "SYN-JUR-UNION", "appliesFrom": "2026-01-01T00:00:00Z", "countries": ["de"], "basis": "SYN-BASIS"}`,
		"空依据":     `{"jurisdictionRef": "SYN-JUR-UNION", "appliesFrom": "2026-01-01T00:00:00Z", "countries": ["DE"], "basis": " "}`,
		"打错的键":    `{"jurisdictionRef": "SYN-JUR-UNION", "appliesFrom": "2026-01-01T00:00:00Z", "countrys": ["DE"], "basis": "SYN-BASIS"}`,
		"自报租户":    `{"tenantId": "SYN-TENANT-02", ` + coverageContent + `}`,
		"不是 JSON": `countries=DE`,
	} {
		if _, err := registrationjson.JurisdictionCoverageFromJSONForTenant([]byte(body), tenant); err == nil {
			t.Errorf("%s：没有拒", name)
		}
	}
}
