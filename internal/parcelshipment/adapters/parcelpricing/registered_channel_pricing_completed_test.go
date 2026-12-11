package parcelpricing_test

import (
	"context"
	"errors"
	"testing"
	"time"

	ppapplication "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/parcelpricing"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件证登记驱动的择优成本整条走得通：取数登记与委托申报折出的计价输入只带两端邮编，交给成本口，成本口经
// parcel-pricing 那只按卡补齐读数的评价口评出已确立的成本。
//
// 评价口用真的 FormPlanGivenEstimateEvaluationsHandler，只把它读目录册的那几口换成内存替身。取数与评价各自对替身都验
// 得过，接在一起却可能一格都评不出：输入不带分区，不补读数的评价对绑了目录的卡与没绑的卡一律答分区未解，而待判断的
// 那一格同样带着评价引用——只断言「经过了评价」看不出它。所以这里断言到金额。

const completedZoneCatalogue = "SYN-CAT-ZONE"

type completionClock struct{ now time.Time }

func (clock completionClock) Now() time.Time { return clock.now }

// zoneCatalogueDouble 兼任目录的在用版本解析口与登记册读口。读数由登记的那一版自己按邮编路线解，不在替身里写死一个
// 分区：写死了，「盖得住收件邮编」这半句就没被证到。
type zoneCatalogueDouble struct {
	registration ppdomain.ReferenceCatalogueRegistration
	inForceErr   error
	readingErr   error
	consulted    []ppdomain.PostalRoute
}

var (
	_ ppports.ReferenceCatalogueInForceResolver = (*zoneCatalogueDouble)(nil)
	_ ppports.EstimateReferenceCatalogues       = (*zoneCatalogueDouble)(nil)
)

func (double *zoneCatalogueDouble) ResolveInForce(
	_ context.Context,
	_ ppdomain.TenantID,
	kind ppdomain.CatalogueKind,
	catalogueID string,
	_ time.Time,
) (ppdomain.VersionReference, ppports.CatalogueInForceOutcome, error) {
	if double.inForceErr != nil {
		return ppdomain.VersionReference{}, ppports.CatalogueInForceOutcomeInvalid, double.inForceErr
	}
	reference := double.registration.Reference()
	if kind != double.registration.Kind() || catalogueID != reference.ID() {
		return ppdomain.VersionReference{}, ppports.CatalogueHasNoRegisteredVersion, nil
	}
	return reference, ppports.CatalogueVersionInForce, nil
}

func (double *zoneCatalogueDouble) Register(context.Context, ppdomain.ReferenceCatalogueRegistration) (ppports.ReferenceCatalogueRegistrationOutcome, error) {
	return ppports.ReferenceCatalogueRegistrationOutcomeInvalid, errors.New("not used")
}

func (double *zoneCatalogueDouble) LoadVersion(_ context.Context, _ ppdomain.TenantID, catalogueID, catalogueVersion string) (ppdomain.ReferenceCatalogueRegistration, bool, error) {
	reference := double.registration.Reference()
	return double.registration, catalogueID == reference.ID() && catalogueVersion == reference.Version(), double.readingErr
}

func (double *zoneCatalogueDouble) ResolveAt(
	_ context.Context,
	_ ppdomain.TenantID,
	reference ppdomain.VersionReference,
	asOf time.Time,
	route ppdomain.PostalRoute,
) (ppdomain.ResolvedCatalogueValue, bool, error) {
	double.consulted = append(double.consulted, route)
	if double.readingErr != nil {
		return ppdomain.ResolvedCatalogueValue{}, false, double.readingErr
	}
	if reference.ID() != double.registration.Reference().ID() || reference.Version() != double.registration.Reference().Version() {
		return ppdomain.ResolvedCatalogueValue{}, false, nil
	}
	reading, applicable := double.registration.ResolveAt(asOf, route)
	return reading, applicable, nil
}

// zoneCatalogue 造一版分区目录：目的邮编前缀 941 → Z1。declaredFacts 的收件邮编落在这个前缀里，buyPlan 的价表只有 Z1
// 一行，两头由这一条映射接上。
func zoneCatalogue(t testing.TB) *zoneCatalogueDouble {
	t.Helper()
	reference, err := ppdomain.NewVersionReferenceIdentity(ppdomain.ArtifactReferenceCatalogue, completedZoneCatalogue, "v1")
	if err != nil {
		t.Fatalf("目录版本引用：%v", err)
	}
	entry, err := ppdomain.NewCatalogueEntry("941", "Z1")
	if err != nil {
		t.Fatalf("目录映射：%v", err)
	}
	registration, err := ppdomain.NewReferenceCatalogueRegistration(ppdomain.ReferenceCatalogueRegistrationSpec{
		Tenant:           mustValue(t, ppdomain.NewTenantID, "tenant-1"),
		Kind:             ppdomain.CatalogueKindZone,
		Reference:        reference,
		SourceIdentifier: "SYN-CARRIER/zone-chart",
		Registrant:       "SYN-OPS",
		Origin:           ppdomain.NewIndependentCatalogueOrigin(),
		PrefixLength:     3,
		Entries:          []ppdomain.CatalogueEntry{entry},
		Period:           year2026(t),
	})
	if err != nil {
		t.Fatalf("目录登记：%v", err)
	}
	return &zoneCatalogueDouble{registration: registration}
}

// completingEvaluator 装一只真的评价口：序列那一对不装（夹具里的卡不绑序列），目录那一对接替身。
func completingEvaluator(t testing.TB, catalogue *zoneCatalogueDouble) adapter.CompletedPlanEvaluator {
	t.Helper()
	handler, err := ppapplication.NewFormPlanGivenEstimateEvaluationsHandler(ppapplication.FormPlanGivenEstimateEvaluationsDeps{
		Clock:            completionClock{now: at(t, businessDay)},
		CatalogueInForce: catalogue,
		Catalogues:       catalogue,
	})
	if err != nil {
		t.Fatalf("装配评价口：%v", err)
	}
	return handler
}

// zoneBoundBuyPlan 是 buyPlan 加一条分区目录绑定：这张卡不读调用方给的分区，只认目录读数。
func zoneBoundBuyPlan(t testing.TB, suffix, baseAmount string) ppdomain.PricingPlanVersion {
	t.Helper()
	link, err := ppdomain.NewReferenceCatalogueLink(ppdomain.CatalogueKindZone, completedZoneCatalogue)
	if err != nil {
		t.Fatalf("目录绑定：%v", err)
	}
	structures, err := ppdomain.PricingPlanStructures{}.WithReferenceCatalogues(link)
	if err != nil {
		t.Fatalf("挂载目录绑定：%v", err)
	}
	return buyPlan(t, suffix, baseAmount, nil, structures)
}

// twoCardSourcing 在同一个范围下登两个候选，各指一张卡：cand-a 用 plan-a，cand-b 用 plan-b。
func twoCardSourcing(t testing.TB) pricingSourcings {
	t.Helper()
	sourcing, err := psdomain.NewChannelSelectionSourcing(psdomain.ChannelSelectionSourcingSpec{
		Tenant:       mustValue(t, psdomain.NewTenantID, "tenant-1"),
		Scope:        mustValue(t, psdomain.NewCommercialScopeReference, "scope-a"),
		Constraint:   psdomain.ChannelsUnconstrained,
		PricingScope: "scope-1",
		Candidates: []psdomain.ChannelCandidateSourcing{
			{Candidate: candidate(t, "cand-a"), Authorization: "SYN-AUTH-A", Agreement: "SYN-AGREEMENT-A", AgreementVersion: "v1", BuyPlan: "plan-a", BuyPlanVersion: "v1"},
			{Candidate: candidate(t, "cand-b"), Authorization: "SYN-AUTH-B", Agreement: "SYN-AGREEMENT-B", AgreementVersion: "v1", BuyPlan: "plan-b", BuyPlanVersion: "v1"},
		},
	})
	if err != nil {
		t.Fatalf("造取数登记：%v", err)
	}
	return pricingSourcings{record: psports.ChannelSelectionSourcingRecord{Sourcing: sourcing, Revision: 1}, found: true}
}

func costsThrough(
	t testing.TB,
	source *adapter.RegisteredChannelPricing,
	evaluator adapter.CompletedPlanEvaluator,
	query psports.ChannelSelectionQuery,
	candidates ...string,
) ([]psdomain.ChannelCandidateCost, error) {
	t.Helper()
	ids := make([]psdomain.ChannelCandidateID, 0, len(candidates))
	for _, id := range candidates {
		ids = append(ids, candidate(t, id))
	}
	return adapter.NewChannelCandidateCostAdapter(adapter.ChannelCandidateCostDeps{Input: source, Plans: source, Evaluator: evaluator}).
		ChannelCandidateCosts(context.Background(), query, ids)
}

func mustBePending(t testing.TB, name string, cost psdomain.ChannelCandidateCost) {
	t.Helper()
	if amount, established := cost.Amount(); established {
		t.Fatalf("%s：评出了成本 %s，want 待判断", name, amount)
	}
	if grade, unavailable := cost.Unavailability(); !unavailable || grade != psdomain.ChannelCostPendingEvidence {
		t.Fatalf("%s：出局格 = %s（未确立 = %v），want %s", name, grade, unavailable, psdomain.ChannelCostPendingEvidence)
	}
	if _, rated := cost.Rate(); rated {
		t.Fatalf("%s：没评出价却带了费率引用", name)
	}
}

// Covers: dox/contexts/parcel-shipment.md「面单交易与继续尝试」择优那一条——「计价输入取这一件在委托上申报的重量、尺寸与
// 两端邮编，分区由价卡绑的分区目录按邮编读出」：一张绑了分区目录的采购价卡，经登记驱动的计价输入（不带分区、不带目录
// 读数）与补齐读数的评价口，评出已确立的成本——金额与币种是价表上那一格的，评价引用是这一次对这张卡评价的标识，费率
// 引用是登记的方案与版本；这一格交给比较器选得出来。
func TestARegisteredBuyCardBoundToAZoneCataloguePricesFromTheDeclaredPostalCodes(t *testing.T) {
	query := parcelQuery(t)
	source, _ := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: declaredFacts(), found: true},
		map[string]ppdomain.PricingPlanVersion{"plan-a@v1": zoneBoundBuyPlan(t, "a", "8.00")})
	catalogue := zoneCatalogue(t)

	// 前置：输入自己既没有分区也没有目录读数。有了其中一样，下面评得出就不再说明补齐读数起了作用。
	input, configured, err := source.PricingInputFor(context.Background(), query)
	if err != nil || !configured || input.Zone() != "" || len(input.CatalogueReadings()) != 0 {
		t.Fatalf("前置：计价输入 configured = %v zone = %q readings = %d %v", configured, input.Zone(), len(input.CatalogueReadings()), err)
	}

	costs, err := costsThrough(t, source, completingEvaluator(t, catalogue), query, "cand-a")
	if err != nil || len(costs) != 1 {
		t.Fatalf("取成本：%d 格 %v", len(costs), err)
	}
	cost := costs[0]
	entry := usd(t, "8.00")
	amount, established := cost.Amount()
	currency, carried := cost.Currency()
	if !established || amount.String() != entry.Amount().String() || !carried || currency.String() != entry.Currency().String() {
		t.Fatalf("成本 = %q %q（已确立 = %v），want 价表上的 %s %s", amount, currency, established, entry.Amount(), entry.Currency())
	}
	if grade, unavailable := cost.Unavailability(); unavailable {
		t.Fatalf("评出了成本却带着出局格 %s", grade)
	}
	answer, err := source.BuyPlanFor(context.Background(), query, candidate(t, "cand-a"))
	if err != nil || answer.Standing != adapter.BuyPlanFound {
		t.Fatalf("读回评价目标：standing = %v %v", answer.Standing, err)
	}
	target := answer.Target
	if reference, present := cost.Evaluation(); !present || reference.String() != target.ID().String() {
		t.Fatalf("评价引用 = %q/%v，want %q", reference, present, target.ID())
	}
	if rate, present := cost.Rate(); !present || rate.String() != "plan-a/v1" {
		t.Fatalf("费率引用 = %q/%v，want 登记的 plan-a/v1", rate, present)
	}
	// 分区是按委托申报的两端邮编去目录里读出来的，不是别处给的。
	if len(catalogue.consulted) != 1 || catalogue.consulted[0].Origin() != "10001" || catalogue.consulted[0].Destination() != "94105" {
		t.Fatalf("查目录用的邮编路线 = %+v，want 申报的 10001 → 94105", catalogue.consulted)
	}

	winner, err := psdomain.SelectChannelCandidateByCost(costs)
	if err != nil || winner != candidate(t, "cand-a") {
		t.Fatalf("比较器 = %q %v，want 选出 cand-a", winner, err)
	}
}

// Covers: 走通靠的是补齐读数这一步——同一份登记、同一张绑了分区目录的卡，成本口不装评价口时退到纯函数评价，那一格
// 是待判断、没有费率，比较器答无人参选。生产装配因此必装评价口。
func TestTheSameZoneBoundCardStaysPendingWithoutTheCompletingEvaluator(t *testing.T) {
	query := parcelQuery(t)
	source, _ := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: declaredFacts(), found: true},
		map[string]ppdomain.PricingPlanVersion{"plan-a@v1": zoneBoundBuyPlan(t, "a", "8.00")})

	costs, err := costsThrough(t, source, nil, query, "cand-a")
	if err != nil || len(costs) != 1 {
		t.Fatalf("取成本：%d 格 %v", len(costs), err)
	}
	mustBePending(t, "不装评价口", costs[0])
	if _, evaluated := costs[0].Evaluation(); !evaluated {
		t.Fatal("待判断的那一格没有指回它的评价")
	}
	if _, err := psdomain.SelectChannelCandidateByCost(costs); !errors.Is(err, psdomain.ErrNoQualifiedChannelCandidate) {
		t.Fatalf("比较器 err = %v，want %v", err, psdomain.ErrNoQualifiedChannelCandidate)
	}
}

// Covers: dox/contexts/parcel-shipment.md「面单交易与继续尝试」择优那一条——「目录读数读不回都停下，不拿默认值顶」：在用
// 版本解析不了或读数读不回时，整批答读数不可用、一格成本都不交。读不回时哪张卡评得出并不知道，拿剩下的接着比等于让
// 一次读取失败决定谁赢；旁边那个没登卡的候选本来不必评价，同样不单独交回。
func TestUnreadableCatalogueReadingsStopTheWholeCostBatch(t *testing.T) {
	query := parcelQuery(t)
	unreadable := errors.New("synthetic: catalogue register unavailable")
	for name, sabotage := range map[string]func(*zoneCatalogueDouble){
		"in-force version cannot be resolved": func(catalogue *zoneCatalogueDouble) { catalogue.inForceErr = unreadable },
		"reading cannot be read back":         func(catalogue *zoneCatalogueDouble) { catalogue.readingErr = unreadable },
	} {
		source, _ := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: declaredFacts(), found: true},
			map[string]ppdomain.PricingPlanVersion{"plan-a@v1": zoneBoundBuyPlan(t, "a", "8.00")})
		catalogue := zoneCatalogue(t)
		sabotage(catalogue)

		costs, err := costsThrough(t, source, completingEvaluator(t, catalogue), query, "cand-a", "cand-z")
		if !errors.Is(err, adapter.ErrChannelCostReadingsUnavailable) || costs != nil {
			t.Errorf("%s：%d 格 err = %v，want 整批 %v", name, len(costs), err, adapter.ErrChannelCostReadingsUnavailable)
		}
	}
}

// Covers: dox/contexts/parcel-shipment.md「面单交易与继续尝试」择优那一条——「没绑目录的卡评不出」：择优的输入不带分区，
// 没绑分区目录的卡经评价口仍是待判断；它只坏自己那一格，旁边那张绑了目录的卡照样评出成本并被选中。没绑目录的那张标价
// 更低、又排在前面：它若被误评出来，或把整批带停，结果都会变。
func TestAnUnboundCardStaysPendingWithoutDraggingDownTheBoundCardBesideIt(t *testing.T) {
	query := parcelQuery(t)
	source, _ := registeredPricing(t, twoCardSourcing(t), parcelFacts{facts: declaredFacts(), found: true},
		map[string]ppdomain.PricingPlanVersion{
			"plan-a@v1": zoneBoundBuyPlan(t, "a", "8.00"),
			"plan-b@v1": buyPlan(t, "b", "5.00", nil, ppdomain.PricingPlanStructures{}),
		})

	costs, err := costsThrough(t, source, completingEvaluator(t, zoneCatalogue(t)), query, "cand-b", "cand-a")
	if err != nil || len(costs) != 2 || costs[0].Candidate() != candidate(t, "cand-b") || costs[1].Candidate() != candidate(t, "cand-a") {
		t.Fatalf("取成本：%d 格 %v", len(costs), err)
	}
	mustBePending(t, "没绑目录的卡", costs[0])
	if amount, established := costs[1].Amount(); !established || amount.String() != usd(t, "8.00").Amount().String() {
		t.Fatalf("绑了目录的卡 = %q（已确立 = %v），want 价表上的 %s", amount, established, usd(t, "8.00").Amount())
	}
	winner, err := psdomain.SelectChannelCandidateByCost(costs)
	if err != nil || winner != candidate(t, "cand-a") {
		t.Fatalf("比较器 = %q %v，want 选出 cand-a", winner, err)
	}
}
