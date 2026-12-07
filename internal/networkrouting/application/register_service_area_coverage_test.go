package application_test

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// 本文件证服务区域覆盖与节点角色的受理门（ADR-0148 决定二、五）：覆盖形态经领域构造门收，节点角色逐个
// 成形，缺覆盖时不收覆盖内容；齐备的登记按领域规整后到达写入口。取值一律 SYN- 合成（隔离合成只记 S）。

func coveredArea() ports.ServiceAreaDefinitionVersion {
	row := validArea()
	row.HasCoverage = true
	row.CoverageCountry = "CN"
	row.PostalPrefixes = []string{"20", "10"}
	row.OriginNodes = []string{"SYN-NODE-A"}
	row.DestinationNodes = []string{"SYN-NODE-B", "SYN-NODE-C"}
	return row
}

// Covers: 覆盖在登记时就要成形，节点角色不得空白或重复，没登覆盖的版本不得带覆盖内容——每一格指名拒绝，
// 写入口零调用。
func TestServiceAreaCoverageRegistrationRefusesMalformedContentBySlot(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(row *ports.ServiceAreaDefinitionVersion)
		want   application.CatalogRefusalReason
	}{
		{"国家码小写", func(row *ports.ServiceAreaDefinitionVersion) { row.CoverageCountry = "xa" },
			application.CatalogCoverageMalformed},
		{"覆盖缺国家码", func(row *ports.ServiceAreaDefinitionVersion) { row.CoverageCountry = "" },
			application.CatalogCoverageMalformed},
		{"邮编前缀重复", func(row *ports.ServiceAreaDefinitionVersion) { row.PostalPrefixes = []string{"10", "10"} },
			application.CatalogCoverageMalformed},
		// ADR-0345 决定五：形状合法（两位大写）而目录外的国家码，在登记口答业务格，与形状不成形分开指名。
		{"形状合法而目录外的国家码", func(row *ports.ServiceAreaDefinitionVersion) { row.CoverageCountry = "ZZ" },
			application.CatalogCoverageCountryNotInCatalogue},
		{"没登覆盖却带邮编前缀", func(row *ports.ServiceAreaDefinitionVersion) {
			row.HasCoverage, row.CoverageCountry, row.OriginNodes, row.DestinationNodes = false, "", nil, nil
		}, application.CatalogCoverageMalformed},
		{"始发节点空白", func(row *ports.ServiceAreaDefinitionVersion) { row.OriginNodes = []string{" "} },
			application.CatalogNodeRoleBlank},
		{"交付节点重复", func(row *ports.ServiceAreaDefinitionVersion) {
			row.DestinationNodes = []string{"SYN-NODE-B", "SYN-NODE-B"}
		}, application.CatalogNodeRoleDuplicated},
		{"没登覆盖却带节点角色", func(row *ports.ServiceAreaDefinitionVersion) {
			row.HasCoverage, row.CoverageCountry, row.PostalPrefixes = false, "", nil
		}, application.CatalogNodeRolesWithoutCoverage},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			double := &catalogRegistryDouble{}
			row := coveredArea()
			test.mutate(&row)

			result, err := newCatalogRegistration(t, double).RegisterServiceAreaVersion(t.Context(),
				application.RegisterServiceAreaVersionCommand{TenantID: catalogTenant(t), Area: row})
			if err != nil {
				t.Fatalf("受理门拒绝是业务答案不是错误，实得：%v", err)
			}
			if result.Outcome() != application.CatalogRegistrationRefused || result.RefusalReason() != test.want {
				t.Fatalf("结果 = %s/%s，想要 REFUSED/%s", result.Outcome(), result.RefusalReason(), test.want)
			}
			if double.calls != 0 {
				t.Fatal("被拒的登记到达了写入口")
			}
		})
	}
}

// Covers: 齐备的覆盖登记到达写入口时前缀已按领域规整（同一组前缀只有一种写法），其余各格原样；整国家覆盖
// 可以只登一侧节点角色——区域只收寄或只交付是正当的目录内容。
func TestServiceAreaCoverageRegistrationPassesNormalizedCoverageThrough(t *testing.T) {
	double := &catalogRegistryDouble{}
	service := newCatalogRegistration(t, double)

	result, err := service.RegisterServiceAreaVersion(t.Context(),
		application.RegisterServiceAreaVersionCommand{TenantID: catalogTenant(t), Area: coveredArea()})
	if err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("登记齐备的覆盖：outcome=%s refusal=%s err=%v", result.Outcome(), result.RefusalReason(), err)
	}
	want := coveredArea()
	want.PostalPrefixes = []string{"10", "20"}
	if !reflect.DeepEqual(double.area, want) {
		t.Fatalf("写入口收到 %+v，想要 %+v", double.area, want)
	}

	wholeCountry := validArea()
	wholeCountry.HasCoverage, wholeCountry.CoverageCountry = true, "SG"
	wholeCountry.DestinationNodes = []string{"SYN-NODE-LM"}
	result, err = service.RegisterServiceAreaVersion(t.Context(),
		application.RegisterServiceAreaVersionCommand{TenantID: catalogTenant(t), Area: wholeCountry})
	if err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("登记整国家覆盖：outcome=%s refusal=%s err=%v", result.Outcome(), result.RefusalReason(), err)
	}
	if !reflect.DeepEqual(double.area, wholeCountry) {
		t.Fatalf("写入口收到 %+v，想要原样 %+v", double.area, wholeCountry)
	}
}

// Covers: `AT-PC-077`，ADR-0345 决定五——登记口只收内置国家 / 地区目录里的码，门不进领域构造函数：同一个目录外的码，登记口拒，
// 领域构造函数照常收（形状合法）。读回已在册的目录外覆盖不经登记口，解析仍按它判（见 catalog_network_evidence_test）。
func TestOnlyTheRegistrationEntryChecksTheCoverageCountryAgainstTheCatalogue(t *testing.T) {
	row := coveredArea()
	row.CoverageCountry = "ZZ"
	double := &catalogRegistryDouble{}
	result, err := newCatalogRegistration(t, double).RegisterServiceAreaVersion(t.Context(),
		application.RegisterServiceAreaVersionCommand{TenantID: catalogTenant(t), Area: row})
	if err != nil || result.Outcome() != application.CatalogRegistrationRefused ||
		result.RefusalReason().String() != "COVERAGE_COUNTRY_NOT_IN_CATALOGUE" {
		t.Fatalf("目录外的覆盖国家 = %s/%s (%v)，想要 REFUSED/COVERAGE_COUNTRY_NOT_IN_CATALOGUE", result.Outcome(), result.RefusalReason(), err)
	}
	if double.calls != 0 {
		t.Fatalf("被拒的登记不到达写入口，实得 %d 次调用", double.calls)
	}
	if _, err := domain.NewServiceAreaCoverage("ZZ", nil); err != nil {
		t.Fatalf("领域构造函数只验形状，目录外的 ZZ 仍应收：%v", err)
	}

	row.CoverageCountry = "SG"
	result, err = newCatalogRegistration(t, double).RegisterServiceAreaVersion(t.Context(),
		application.RegisterServiceAreaVersionCommand{TenantID: catalogTenant(t), Area: row})
	if err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("目录内的覆盖国家应照常登记：%s/%s (%v)", result.Outcome(), result.RefusalReason(), err)
	}
}

// enabledCountriesDouble 是 ports.EnabledCountries 的替身：列在 enabled 里的国家答启用着，其余答一句理由。
type enabledCountriesDouble struct {
	enabled map[string]bool
	err     error
	asked   []string
}

func (double *enabledCountriesDouble) CountryRefusal(_ context.Context, tenant domain.TenantID, country string) (string, error) {
	double.asked = append(double.asked, tenant.String()+"/"+country)
	if double.err != nil {
		return "", double.err
	}
	if double.enabled[country] {
		return "", nil
	}
	return "国家 / 地区 " + country + " 本公司还没有启用", nil
}

// Covers: 启用范围管住新登记（用户 2026-12-03 定）——接上门之后，覆盖的国家租户没启用即答 REFUSED / COVERAGE_COUNTRY_NOT_ENABLED，
// 写入口零调用；启用着的照常登记；问的是规整后的国家码与命令上的租户。门排在形状与目录之后：目录外的码仍答目录不认，不问门。
// 没登覆盖的版本不带国家，不问门。读册失败是错误，不答成没启用。
func TestServiceAreaCoverageCountryMustBeEnabledByTheTenant(t *testing.T) {
	enabled := &enabledCountriesDouble{enabled: map[string]bool{"SG": true}}
	double := &catalogRegistryDouble{}
	service := newCatalogRegistration(t, double).WithEnabledCountries(enabled)
	register := func(row ports.ServiceAreaDefinitionVersion) (application.RegisterCatalogResult, error) {
		return service.RegisterServiceAreaVersion(t.Context(),
			application.RegisterServiceAreaVersionCommand{TenantID: catalogTenant(t), Area: row})
	}

	result, err := register(coveredArea())
	if err != nil || result.Outcome() != application.CatalogRegistrationRefused ||
		result.RefusalReason().String() != "COVERAGE_COUNTRY_NOT_ENABLED" {
		t.Fatalf("没启用的覆盖国家 = %s/%s (%v)，想要 REFUSED/COVERAGE_COUNTRY_NOT_ENABLED", result.Outcome(), result.RefusalReason(), err)
	}
	if double.calls != 0 {
		t.Fatalf("被拒的登记到达了写入口 %d 次", double.calls)
	}
	if !reflect.DeepEqual(enabled.asked, []string{"SYN-TENANT-1/CN"}) {
		t.Fatalf("问门问的是 %v，想要租户与规整后的国家码", enabled.asked)
	}

	singapore := coveredArea()
	singapore.CoverageCountry = "SG"
	if result, err := register(singapore); err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("启用着的覆盖国家应照常登记：%s/%s (%v)", result.Outcome(), result.RefusalReason(), err)
	}

	enabled.asked = nil
	outside := coveredArea()
	outside.CoverageCountry = "ZZ"
	if result, _ := register(outside); result.RefusalReason() != application.CatalogCoverageCountryNotInCatalogue {
		t.Fatalf("目录外的码 = %s，想要先答目录不认", result.RefusalReason())
	}
	if result, err := register(validArea()); err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("没登覆盖的版本应照常登记：%s/%s (%v)", result.Outcome(), result.RefusalReason(), err)
	}
	if len(enabled.asked) != 0 {
		t.Fatalf("目录外的码与没登覆盖的版本不该问门，实问 %v", enabled.asked)
	}

	enabled.err = errors.New("registry unavailable")
	if result, err := register(singapore); err == nil || result.Outcome() == application.CatalogRegistrationRefused {
		t.Fatalf("读册失败 = %s (%v)，想要错误而不是拒绝", result.Outcome(), err)
	}
}
