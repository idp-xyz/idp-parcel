package registrationjson

import (
	"strings"
	"testing"
)

func scopedLine(code string, scopes ...string) referenceLine {
	return referenceLine{Code: code, lineContent: lineContent{applicableScopes: applicableScopes{Many: scopes}}}
}

func scopedStrategy(code string, scopes ...string) referenceRouteStrategy {
	return referenceRouteStrategy{Code: code, strategyContent: strategyContent{applicableScopes: applicableScopes{Many: scopes}}}
}

// Covers: 参考网络目录里适用范围的发布门（也是采用时打开那一步的门）。一张网可以给个别服务产品单登线路或策略，前提是
// 声明它指的是哪个产品、那个产品是什么服务目的；声明过的产品要有线路可走、有恰一份策略可用。没声明的范围项当服务目的核：
// 有线路就要有策略，有策略就要有线路可排，同一层的策略至多一份——写错的服务目的、没声明却只出现在一侧的产品拦在发布之前。
func TestReferenceNetworkScopesHangTogetherOnlyWithDeclaredServiceProducts(t *testing.T) {
	fba := referenceServiceProduct{Code: "SYN-PROD-FBA", ServicePurpose: "NETWORK_SERVICE"}
	cases := []struct {
		name     string
		document networkCatalogReferenceDocument
		want     []string
	}{
		{
			name: "线路与策略都登服务目的",
			document: networkCatalogReferenceDocument{
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVICE")},
			},
		},
		{
			name: "线路登服务目的，只为声明过的产品另登一份策略",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE")},
				RouteStrategies: []referenceRouteStrategy{
					scopedStrategy("SYN-RS-1", "NETWORK_SERVICE"), scopedStrategy("SYN-RS-FBA", "SYN-PROD-FBA"),
				},
			},
		},
		{
			name: "只登给声明过的产品的线路，用登服务目的的那份策略",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE"), scopedLine("SYN-LINE-FBA", "SYN-PROD-FBA")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVICE")},
			},
		},
		{
			name: "策略指名的产品没声明：分不清是产品还是写错的服务目的",
			document: networkCatalogReferenceDocument{
				Lines: []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE")},
				RouteStrategies: []referenceRouteStrategy{
					scopedStrategy("SYN-RS-1", "NETWORK_SERVICE"), scopedStrategy("SYN-RS-FBA", "SYN-PROD-FBA"),
				},
			},
			want: []string{"路由策略 SYN-RS-FBA 的适用范围 SYN-PROD-FBA 没有线路对得上"},
		},
		{
			name: "策略的服务目的写错了一个字母",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE", "SYN-PROD-FBA")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVCE")},
			},
			want: []string{
				"路由策略 SYN-RS-1 的适用范围 NETWORK_SERVCE 没有线路对得上",
				"线路 SYN-LINE-1 的适用范围 NETWORK_SERVICE 没有路由策略可用",
				"服务产品 SYN-PROD-FBA 没有路由策略可用",
			},
		},
		{
			name: "声明过的产品只有策略、没有线路可走",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "DELIVERY")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "DELIVERY"), scopedStrategy("SYN-RS-FBA", "SYN-PROD-FBA")},
			},
			want: []string{
				"服务产品 SYN-PROD-FBA 声明的服务目的 NETWORK_SERVICE 在这一份的线路与路由策略上都没出现",
				"服务产品 SYN-PROD-FBA 没有线路可走",
			},
		},
		{
			name: "声明了却没有线路或策略指名",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVICE")},
			},
			want: []string{"服务产品 SYN-PROD-FBA 声明了，却没有线路或路由策略指名它"},
		},
		{
			name: "同一个产品声明两次、另一个缺服务目的",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba, fba, {Code: "SYN-PROD-ECON"}},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE", "SYN-PROD-FBA")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVICE")},
			},
			want: []string{"服务产品 SYN-PROD-FBA 声明了两次", "声明的服务产品 SYN-PROD-ECON 缺服务目的"},
		},
		{
			name: "线路全是指名产品的，策略只有登服务目的的一份",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba},
				Lines:           []referenceLine{scopedLine("SYN-LINE-FBA", "SYN-PROD-FBA")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVICE")},
			},
		},
		{
			name: "线路指名的产品没声明：当服务目的核，没有策略可用",
			document: networkCatalogReferenceDocument{
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "DELIVERY"), scopedLine("SYN-LINE-X", "SYN-PROD-X")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "DELIVERY")},
			},
			want: []string{"线路 SYN-LINE-X 的适用范围 SYN-PROD-X 没有路由策略可用"},
		},
		{
			name: "线路的服务目的写错了一个字母",
			document: networkCatalogReferenceDocument{
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE"), scopedLine("SYN-LINE-2", "NETWORK_SERVCE")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVICE")},
			},
			want: []string{"线路 SYN-LINE-2 的适用范围 NETWORK_SERVCE 没有路由策略可用"},
		},
		{
			name: "同一个产品有两份指名它的策略，同一个服务目的也有两份",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE")},
				RouteStrategies: []referenceRouteStrategy{
					scopedStrategy("SYN-RS-1", "NETWORK_SERVICE"), scopedStrategy("SYN-RS-2", "NETWORK_SERVICE"),
					scopedStrategy("SYN-RS-FBA-1", "SYN-PROD-FBA"), scopedStrategy("SYN-RS-FBA-2", "SYN-PROD-FBA"),
				},
			},
			want: []string{
				"服务目的 NETWORK_SERVICE 有 2 份路由策略（SYN-RS-1、SYN-RS-2）",
				"服务产品 SYN-PROD-FBA 有 2 份指名它的路由策略（SYN-RS-FBA-1、SYN-RS-FBA-2）",
			},
		},
		{
			name: "产品在线路与策略上都被指名，声明的服务目的却写错了",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{{Code: "SYN-PROD-FBA", ServicePurpose: "NETWORK_SERVCE"}},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE", "SYN-PROD-FBA")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVICE", "SYN-PROD-FBA")},
			},
			want: []string{"服务产品 SYN-PROD-FBA 声明的服务目的 NETWORK_SERVCE 在这一份的线路与路由策略上都没出现"},
		},
		{
			name: "声明里缺身份的一项说得出是第几个",
			document: networkCatalogReferenceDocument{
				ServiceProducts: []referenceServiceProduct{fba, {Code: " ", ServicePurpose: "NETWORK_SERVICE"}},
				Lines:           []referenceLine{scopedLine("SYN-LINE-1", "NETWORK_SERVICE", "SYN-PROD-FBA")},
				RouteStrategies: []referenceRouteStrategy{scopedStrategy("SYN-RS-1", "NETWORK_SERVICE")},
			},
			want: []string{"声明的第 2 个服务产品缺身份"},
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			faults := testCase.document.scopeFaults()
			if len(faults) != len(testCase.want) {
				t.Fatalf("对不上的有 %d 处，要 %d 处：%v", len(faults), len(testCase.want), faults)
			}
			for _, want := range testCase.want {
				found := false
				for _, fault := range faults {
					found = found || strings.Contains(fault, want)
				}
				if !found {
					t.Fatalf("没说出「%s」：%v", want, faults)
				}
			}
		})
	}
}

// Covers: 声明的服务产品在原文里的拼法——顶层 service_products，每项 code 与 service_purpose；不写这一格的原文照旧读得动。
func TestReferenceNetworkDocumentReadsDeclaredServiceProducts(t *testing.T) {
	var document networkCatalogReferenceDocument
	raw := []byte(`{"identifier":"network-routing/network-catalog/SYN-X","version":1,"title":"t","source":"s","note":"n",
		"service_products":[{"code":"SYN-PROD-FBA","service_purpose":"NETWORK_SERVICE"}]}`)
	if err := decodeStrict(raw, &document); err != nil {
		t.Fatalf("带声明的原文读不动：%v", err)
	}
	if len(document.ServiceProducts) != 1 || document.ServiceProducts[0] != (referenceServiceProduct{Code: "SYN-PROD-FBA", ServicePurpose: "NETWORK_SERVICE"}) {
		t.Fatalf("声明读成了 %+v", document.ServiceProducts)
	}
	if err := decodeStrict([]byte(`{"identifier":"network-routing/network-catalog/SYN-X","version":1}`), &document); err != nil {
		t.Fatalf("不带声明的原文读不动：%v", err)
	}
	if err := decodeStrict([]byte(`{"service_products":[{"code":"SYN-PROD-FBA","form":"NETWORK_SERVICE"}]}`), &document); err == nil {
		t.Fatal("声明里多出不认识的键也读过去了")
	}
}
