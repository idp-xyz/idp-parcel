package application_test

import (
	"errors"
	"slices"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

func catalogInitialRouteKey(t *testing.T) domain.InitialRouteJudgmentKey {
	t.Helper()
	return domain.InitialRouteJudgmentKey{
		TenantID:           value(t, domain.NewTenantID, "tenant-1"),
		CustomerAccountID:  value(t, domain.NewCustomerAccountID, "customer-1"),
		ShipmentRequestID:  value(t, domain.NewShipmentRequestID, "request-1"),
		AcceptanceBaseline: value(t, domain.NewAcceptanceBaselineReference, "SYN-BASELINE-1"),
		DeclaredParcelID:   value(t, domain.NewDeclaredParcelID, "SYN-PARCEL-1"),
		ServicePurpose:     value(t, domain.NewServicePurpose, catalogPurpose),
	}
}

// Covers: ADR-0148 决定六的初始路由半边——`未配置`与可达性一侧同一条规则。目录已配置时折出除成本外的事实；
// 没登记节点日历不补默认投影。判断时点取时钟。
func TestTheCatalogInitialRouteEvidenceDecidesUnconfiguredAndOtherwiseStaysLoud(t *testing.T) {
	noStrategy := syntheticCatalog(t)
	noStrategy.snapshot.Strategies = nil
	for name, catalog := range map[string]*catalogReadDouble{"目录修订锚不存在": {}, "没有适用策略": noStrategy} {
		t.Run(name, func(t *testing.T) {
			view, err := application.NewCatalogInitialRouteEvidence(catalog, satisfiedCustoms(), fixedClock{at: judgedAt})
			if err != nil {
				t.Fatalf("构造：%v", err)
			}
			_, configured, err := view.LoadInitialRouteEvidence(t.Context(), catalogInitialRouteKey(t), ports.RequestCarriedContent{})
			if err != nil || configured {
				t.Fatalf("configured=%v err=%v，想要未配置", configured, err)
			}
			if catalog.reads != 1 || !catalog.gotAsOf.Equal(judgedAt) {
				t.Fatalf("选版时点 = %s（读 %d 次），想要时钟给的路由判断时点", catalog.gotAsOf, catalog.reads)
			}
		})
	}

	view, err := application.NewCatalogInitialRouteEvidence(syntheticCatalog(t), satisfiedCustoms(), fixedClock{at: judgedAt})
	if err != nil {
		t.Fatalf("构造：%v", err)
	}
	evidence, configured, err := view.LoadInitialRouteEvidence(t.Context(), catalogInitialRouteKey(t), ports.RequestCarriedContent{})
	if err != nil || !configured || !evidence.Strategy.Valid() {
		t.Fatalf("configured=%v err=%v strategy=%s，目录已配置时应折出除成本外的事实", configured, err, evidence.Strategy)
	}
	if len(evidence.Projections) != 0 {
		t.Fatal("没登记节点日历却折出了时间投影")
	}
	if len(evidence.HardConstraints) != 1 || len(evidence.CustomsCitations) != 1 {
		t.Fatal("初始路由证据该带上逐候选的关务事实与出处（routing-first-cut/12）")
	}

	if _, err := application.NewCatalogInitialRouteEvidence(nil, satisfiedCustoms(), fixedClock{at: judgedAt}); err == nil {
		t.Fatal("nil 目录读口应在构造期被拒")
	}
	if _, err := application.NewCatalogInitialRouteEvidence(syntheticCatalog(t), satisfiedCustoms(), nil); err == nil {
		t.Fatal("nil 时钟应在构造期被拒")
	}
	if _, err := application.NewCatalogInitialRouteEvidence(syntheticCatalog(t), nil, fixedClock{at: judgedAt}); err == nil {
		t.Fatal("nil 关务来源应在构造期被拒")
	}
}

// withProduct 给所携内容带上委托采用的服务产品。
func withProduct(t *testing.T, carried ports.RequestCarriedContent, product string) ports.RequestCarriedContent {
	t.Helper()
	carried.ServiceProduct = value(t, domain.NewServiceProductReference, product)
	return carried
}

func candidateIDs(evidence ports.InitialRouteEvidence) []string {
	ids := make([]string, 0, len(evidence.PathExecutability))
	for _, path := range evidence.PathExecutability {
		ids = append(ids, path.Candidate().String())
	}
	return ids
}

// productCatalog 在合成网上再登一条只给快线产品的线路（同一段链、另一个身份），各产品的判断圈出的候选由适用范围定。
func productCatalog(t *testing.T) *catalogReadDouble {
	t.Helper()
	catalog := syntheticCatalog(t)
	express := catalog.snapshot.Lines[0]
	express.Code, express.ApplicableScopes = "SYN-LINE-EXPRESS", []string{"SYN-PRODUCT-EXPRESS"}
	catalog.snapshot.Lines = append(catalog.snapshot.Lines, express)
	return catalog
}

// Covers: 线路适用范围按产品圈——登服务目的的线路对这一形态的全部产品适用，登产品的只对那个产品适用；没有产品可圈的
// 判断（这一格落地之前的判断）只认登服务目的的线路。
func TestLinesScopedToAProductOnlyServeThatProduct(t *testing.T) {
	carried := carriedGeo("CN", "", "SG", "100200")
	for name, tc := range map[string]struct {
		carried ports.RequestCarriedContent
		want    []string
	}{
		"快线产品：通用线路与它自己的线路":  {withProduct(t, carried, "SYN-PRODUCT-EXPRESS"), []string{"SYN-LINE-XA-XB@3", "SYN-LINE-EXPRESS@3"}},
		"经济产品：只有通用线路":       {withProduct(t, carried, "SYN-PRODUCT-ECON"), []string{"SYN-LINE-XA-XB@3"}},
		"没有产品可圈：只认登服务目的的线路": {carried, []string{"SYN-LINE-XA-XB@3"}},
	} {
		t.Run(name, func(t *testing.T) {
			view, err := application.NewCatalogInitialRouteEvidence(productCatalog(t), satisfiedCustoms(), fixedClock{at: judgedAt})
			if err != nil {
				t.Fatalf("构造：%v", err)
			}
			evidence, configured, err := view.LoadInitialRouteEvidence(t.Context(), catalogInitialRouteKey(t), tc.carried)
			if err != nil || !configured {
				t.Fatalf("configured=%v err=%v", configured, err)
			}
			if got := candidateIDs(evidence); !slices.Equal(got, tc.want) {
				t.Fatalf("候选 = %v，want %v", got, tc.want)
			}
		})
	}

	// 可达性一侧同一条：只登给快线的线路，经济产品的判断看不见它。
	onlyExpress := productCatalog(t)
	onlyExpress.snapshot.Lines = onlyExpress.snapshot.Lines[1:]
	evidence, configured, err := newCatalogEvidence(t, onlyExpress, satisfiedCustoms()).LoadNetworkEvidence(
		t.Context(), catalogJudgmentKey(t), withProduct(t, carried, "SYN-PRODUCT-ECON"))
	if err != nil || !configured || len(evidence.PathExecutability) != 0 {
		t.Fatalf("configured=%v err=%v 候选 %d 条，想要经济产品圈不到只登给快线的线路", configured, err, len(evidence.PathExecutability))
	}
}

// Covers: 路由策略先找指名这个产品的，没有再用覆盖整个服务目的的；同一层两份是登记冲突，响亮报错不替租户挑。只登给
// 某个产品的策略，别的产品与没有产品可圈的判断都看不见它——目录对它们答`未配置`。
func TestTheStrategyNamingTheProductWinsOverTheGeneralOne(t *testing.T) {
	general := ports.RouteStrategyDefinitionVersion{Code: "SYN-STRATEGY-1", Version: 1,
		ApplicableScopes: []string{catalogPurpose}, EffectiveFrom: catalogEffectiveFrom}
	express := ports.RouteStrategyDefinitionVersion{Code: "SYN-STRATEGY-EXPRESS", Version: 2,
		ApplicableScopes: []string{"SYN-PRODUCT-EXPRESS"}, EffectiveFrom: catalogEffectiveFrom}
	both := ports.RouteStrategyDefinitionVersion{Code: "SYN-STRATEGY-BOTH", Version: 1,
		ApplicableScopes: []string{catalogPurpose, "SYN-PRODUCT-EXPRESS"}, EffectiveFrom: catalogEffectiveFrom}
	carried := carriedGeo("CN", "", "SG", "100200")

	load := func(t *testing.T, strategies []ports.RouteStrategyDefinitionVersion, carried ports.RequestCarriedContent) (ports.InitialRouteEvidence, bool, error) {
		t.Helper()
		catalog := syntheticCatalog(t)
		catalog.snapshot.Strategies = strategies
		view, err := application.NewCatalogInitialRouteEvidence(catalog, satisfiedCustoms(), fixedClock{at: judgedAt})
		if err != nil {
			t.Fatalf("构造：%v", err)
		}
		return view.LoadInitialRouteEvidence(t.Context(), catalogInitialRouteKey(t), carried)
	}

	for name, tc := range map[string]struct {
		strategies []ports.RouteStrategyDefinitionVersion
		carried    ports.RequestCarriedContent
		want       string
	}{
		"快线产品用指名它的那份":        {[]ports.RouteStrategyDefinitionVersion{general, express}, withProduct(t, carried, "SYN-PRODUCT-EXPRESS"), "SYN-STRATEGY-EXPRESS@2"},
		"经济产品用通用那份":          {[]ports.RouteStrategyDefinitionVersion{general, express}, withProduct(t, carried, "SYN-PRODUCT-ECON"), "SYN-STRATEGY-1@1"},
		"没有产品可圈用通用那份":        {[]ports.RouteStrategyDefinitionVersion{general, express}, carried, "SYN-STRATEGY-1@1"},
		"同登产品与服务目的的一份对快线算指名": {[]ports.RouteStrategyDefinitionVersion{general, both}, withProduct(t, carried, "SYN-PRODUCT-EXPRESS"), "SYN-STRATEGY-BOTH@1"},
	} {
		t.Run(name, func(t *testing.T) {
			evidence, configured, err := load(t, tc.strategies, tc.carried)
			if err != nil || !configured || evidence.Strategy.String() != tc.want {
				t.Fatalf("configured=%v err=%v strategy=%s，want %s", configured, err, evidence.Strategy, tc.want)
			}
		})
	}

	if _, _, err := load(t, []ports.RouteStrategyDefinitionVersion{express, both}, withProduct(t, carried, "SYN-PRODUCT-EXPRESS")); !errors.Is(err, application.ErrCatalogUnresolvable) {
		t.Fatalf("两份都指名快线 err = %v，想要 ErrCatalogUnresolvable", err)
	}
	for name, carried := range map[string]ports.RequestCarriedContent{
		"别的产品": withProduct(t, carried, "SYN-PRODUCT-ECON"), "没有产品可圈": carried,
	} {
		if _, configured, err := load(t, []ports.RouteStrategyDefinitionVersion{express}, carried); err != nil || configured {
			t.Fatalf("%s：configured=%v err=%v，只登给快线的策略不该让它算已配置", name, configured, err)
		}
	}
}
