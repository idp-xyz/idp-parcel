package registrationjson_test

import (
	"fmt"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/adapters/registrationjson"
)

const strategyWithCurrency = `{"tenant_id": "SYN-TENANT-01", "code": "SYN-RS-1", "version": 2,
	"applicable_scope": "NETWORK_SERVICE", "effective_from": "2026-09-01T00:00:00Z",
	"ranking_form": "COST_SINGLE_DIMENSION"%s}`

// 比较币种是租户取值（ADR-0148 决定四），登记口要收得进来：各段价卡币种不齐的线路（中新线干线 CNY、新加坡末端 SGD）
// 没有它就永远停在待判断，而页面与受控命令共用这一份 JSON 口，此处不收就哪条路都登不上。
func TestARouteStrategyVersionCarriesTheComparisonCurrencyItDeclares(t *testing.T) {
	declared, err := registrationjson.RouteStrategyVersionFromJSON([]byte(
		fmt.Sprintf(strategyWithCurrency, `, "comparison_currency": "CNY"`)))
	if err != nil {
		t.Fatalf("登比较币种：%v", err)
	}
	if !declared.Strategy.HasComparisonCurrency || declared.Strategy.ComparisonCurrency != "CNY" {
		t.Fatalf("比较币种 = (%v, %q)，想要 (true, CNY)", declared.Strategy.HasComparisonCurrency, declared.Strategy.ComparisonCurrency)
	}

	undeclared, err := registrationjson.RouteStrategyVersionFromJSON([]byte(fmt.Sprintf(strategyWithCurrency, "")))
	if err != nil {
		t.Fatalf("不登比较币种：%v", err)
	}
	if undeclared.Strategy.HasComparisonCurrency || undeclared.Strategy.ComparisonCurrency != "" {
		t.Fatalf("缺格应是未声明，得到 (%v, %q)", undeclared.Strategy.HasComparisonCurrency, undeclared.Strategy.ComparisonCurrency)
	}
}

// 币种码在登记时就照 ISO 4217 的形状核：登进去一个认不出的码，要到某件包裹选路时才在取数侧响亮失败，那封信封重投到弃置。
func TestARouteStrategyVersionRefusesAComparisonCurrencyThatIsNotACode(t *testing.T) {
	for _, bad := range []string{`""`, `"  "`, `"cny"`, `"RMB1"`, `"CN"`} {
		_, err := registrationjson.RouteStrategyVersionFromJSON([]byte(
			fmt.Sprintf(strategyWithCurrency, `, "comparison_currency": `+bad)))
		if err == nil {
			t.Errorf("比较币种 %s 应被拒", bad)
		}
	}
}
