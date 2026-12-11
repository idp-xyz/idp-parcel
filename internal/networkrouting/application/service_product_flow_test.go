package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// requiredWithProduct 是商业侧答「要求判断」并带上委托采用的服务产品。
func requiredWithProduct(t *testing.T, product string) domain.NetworkEligibility {
	t.Helper()
	required, err := domain.NewNetworkEligibility(domain.NetworkJudgmentRequired, domain.EligibilityBasisReference{})
	if err != nil {
		t.Fatalf("new eligibility: %v", err)
	}
	eligibility, err := required.WithServiceProduct(value(t, domain.NewServiceProductReference, product))
	if err != nil {
		t.Fatalf("with service product: %v", err)
	}
	return eligibility
}

// Covers: 初始路由按适用性那份商业闭包里的服务产品圈线路——产品交到证据视图，并随判断落册：形成的计划与停住的登记行
// 各记一份，复核与裁决按它重判。
func TestTheInitialRouteCarriesTheAdoptedProductIntoEvidenceAndRecords(t *testing.T) {
	fixture := newRouteFixture(t)
	fixture.applicability.eligibility = requiredWithProduct(t, "SYN-PRODUCT-EXPRESS")
	fixture.evidence.byParcel["parcel-1"] = routableEvidence(t)

	if _, err := fixture.handler.Handle(context.Background(), routeCommand(t, "parcel-1")); err != nil {
		t.Fatalf("handle: %v", err)
	}
	if got := fixture.evidence.carried.ServiceProduct.String(); got != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("证据视图收到的产品 = %q，want 适用性交来的 SYN-PRODUCT-EXPRESS", got)
	}
	if len(fixture.store.records) != 1 {
		t.Fatalf("判断库 %d 行，want 1", len(fixture.store.records))
	}
	for _, record := range fixture.store.records {
		if record.ServiceProduct.String() != "SYN-PRODUCT-EXPRESS" {
			t.Fatalf("落册的产品 = %q，复核要按它圈线路", record.ServiceProduct.String())
		}
	}

	stalled := newRouteFixture(t)
	stalled.applicability.eligibility = requiredWithProduct(t, "SYN-PRODUCT-EXPRESS")
	stalled.evidence.unconfigured["parcel-1"] = true
	if _, err := stalled.handler.Handle(context.Background(), routeCommand(t, "parcel-1")); err != nil {
		t.Fatalf("handle: %v", err)
	}
	if record := stalled.notFormed.only(t); record.ServiceProduct.String() != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("未形成登记的产品 = %q，并列裁决要按它重判", record.ServiceProduct.String())
	}
}

// Covers: 适用性没交产品时，证据视图收到的就是零值——只认登成服务目的的线路，不编一个产品。
func TestWithoutAnAdoptedProductTheInitialRouteCarriesNone(t *testing.T) {
	fixture := newRouteFixture(t)
	fixture.evidence.byParcel["parcel-1"] = routableEvidence(t)
	if _, err := fixture.handler.Handle(context.Background(), routeCommand(t, "parcel-1")); err != nil {
		t.Fatalf("handle: %v", err)
	}
	if fixture.evidence.carried.ServiceProduct.Valid() {
		t.Fatalf("没有产品可圈却交了 %q", fixture.evidence.carried.ServiceProduct.String())
	}
}

// Covers: 可达性判断同一条——产品从商业适用那一问来，交到证据视图，并随判断落册。
func TestReachabilityCarriesTheAdoptedProduct(t *testing.T) {
	eligibility := &eligibilityDouble{eligibility: requiredWithProduct(t, "SYN-PRODUCT-EXPRESS")}
	evidence := &productRecordingNetworkEvidence{inner: newCatalogEvidence(t, syntheticCatalog(t), satisfiedCustoms())}
	store := &storeDouble{}
	handler := application.NewAssessParcelReachabilityHandler(
		eligibility, evidence, store, &handoffDouble{}, fixedClock{at: judgedAt})
	result, err := handler.Handle(t.Context(), application.AssessParcelReachabilityCommand{
		Correlation: value(t, domain.NewRequestCorrelationID, "SYN-CORRELATION-1"),
		Key:         catalogJudgmentKey(t),
		Carried:     carriedGeo("CN", "", "SG", "100200"),
	})
	if err != nil || result.Outcome() != application.JudgmentFormed {
		t.Fatalf("outcome = %s err = %v", result.Outcome(), err)
	}
	if evidence.product.String() != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("证据视图收到的产品 = %q", evidence.product.String())
	}
	if len(store.saved) != 1 || store.saved[0].ServiceProduct.String() != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("落册 = %+v，want 带上 SYN-PRODUCT-EXPRESS", store.saved)
	}
}

type productRecordingNetworkEvidence struct {
	inner   ports.NetworkEvidenceView
	product domain.ServiceProductReference
}

func (double *productRecordingNetworkEvidence) LoadNetworkEvidence(
	ctx context.Context, key domain.ReachabilityJudgmentKey, carried ports.RequestCarriedContent,
) (ports.NetworkEvidence, bool, error) {
	double.product = carried.ServiceProduct
	return double.inner.LoadNetworkEvidence(ctx, key, carried)
}

// Covers: 复核按初始路由当时采用的服务产品圈线路，产品取自初始路由那一行，不去商业侧重问；那一行没有这一格时照旧只认
// 登成服务目的的线路。
func TestReassessmentScopesLinesByTheProductOnTheInitialRoute(t *testing.T) {
	for name, product := range map[string]string{"初始路由记了产品": "SYN-PRODUCT-EXPRESS", "初始路由没有这一格": ""} {
		t.Run(name, func(t *testing.T) {
			fixture := newReassessFixture(t)
			record := currentPlanRecord(t)
			if product != "" {
				record.ServiceProduct = value(t, domain.NewServiceProductReference, product)
			}
			fixture.routes.records[record.Key] = record
			fixture.evidence.byParcel["parcel-1"] = routableEvidence(t)

			if _, err := fixture.handler.Handle(context.Background(), reassessCommand(t, "node-actual-elsewhere")); err != nil {
				t.Fatalf("handle: %v", err)
			}
			if fixture.evidence.loaded == 0 {
				t.Fatal("复核没取证据")
			}
			if got := fixture.evidence.carried.ServiceProduct.String(); got != product {
				t.Fatalf("复核交到证据视图的产品 = %q，want %q", got, product)
			}
		})
	}
}

// suggestionWithProduct 在失效线上形成一份改路建议，初始路由那一行记着快线产品。
func suggestionWithProduct(t *testing.T) *decideFixture {
	t.Helper()
	fixture := rerouteFixture(t)
	for key, record := range fixture.routes.records {
		record.ServiceProduct = value(t, domain.NewServiceProductReference, "SYN-PRODUCT-EXPRESS")
		fixture.routes.records[key] = record
	}
	fixture.evidence.byParcel["parcel-1"] = declareCostImprovement(cheaperAlternative(t, 100), 1000)
	result := handleOK(t, fixture, reassessCommand(t, "node-actual-elsewhere"))
	record, _ := result.Record()
	if result.Outcome() != application.ReassessedPlanLapsed || !record.HasSuggestion {
		t.Fatalf("夹具没形成建议：outcome = %q", result.Outcome())
	}
	fixture.evidence.carried = ports.RequestCarriedContent{}
	return wireDecide(t, fixture, record.Correlation)
}

// Covers: 改路决定重判与复核同一条：产品取自初始路由那一行。复核册上有建议、初始路由册上却没有那一行，是路由历史与
// 复核册对不上，响亮报错。
func TestARerouteDecisionScopesLinesByTheProductOnTheInitialRoute(t *testing.T) {
	decide := suggestionWithProduct(t)
	if outcome := decide.decideOK(t, decide.command(t, "candidate-2")).Outcome(); outcome != application.RerouteDecided {
		t.Fatalf("outcome = %q", outcome)
	}
	if got := decide.evidence.carried.ServiceProduct.String(); got != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("改路决定交到证据视图的产品 = %q，want 初始路由上那一个", got)
	}

	orphan := suggestionWithProduct(t)
	clear(orphan.routes.records)
	if _, err := orphan.decide.Decide(context.Background(), orphan.command(t, "candidate-2")); !errors.Is(err, application.ErrInconsistentRouteStart) {
		t.Fatalf("初始路由那一行不在 err = %v，want ErrInconsistentRouteStart", err)
	}
}

// Covers: 并列裁决按停住那一判圈线路所用的产品重判，产品取自未形成登记那一行。
func TestATieDecisionScopesLinesByTheProductOnTheNotFormedRegistration(t *testing.T) {
	fixture := newTieFixture(t)
	for key, registered := range fixture.notFormed.records {
		registered.ServiceProduct = value(t, domain.NewServiceProductReference, "SYN-PRODUCT-EXPRESS")
		fixture.notFormed.records[key] = registered
	}
	fixture.decideOK(t, fixture.command(t, "candidate-1"))
	if got := fixture.evidence.carried.ServiceProduct.String(); got != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("裁决交到证据视图的产品 = %q，want 登记行上那一个", got)
	}
	stored, found := fixture.routes.records[reassessKey(t)]
	if !found || !stored.HasPlan || stored.ServiceProduct.String() != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("裁成的初始路由 found = %v 产品 = %q，want 照记登记行上的产品", found, stored.ServiceProduct.String())
	}
}

// Covers: 重校可达性判断时带上判断落册的服务产品——只登给这个产品的路由策略要靠它才算已配置。
func TestRevalidatingAReachabilityJudgmentCarriesItsRecordedProduct(t *testing.T) {
	recorded := recordedJudgment(t, "parcel-1", "net-view-rev-1")
	recorded.ServiceProduct = value(t, domain.NewServiceProductReference, "SYN-PRODUCT-EXPRESS")
	evidence := &productRecordingNetworkEvidence{inner: &evidenceDouble{areas: coveringAreas(t, "candidate-2")}}
	handler := application.NewValidateReachabilityJudgmentHandler(evidence, &storeDouble{found: true, existing: recorded})
	result, err := handler.Handle(t.Context(), validateCommand(t, "parcel-1"))
	if err != nil || result.Outcome() != application.JudgmentStillCurrent {
		t.Fatalf("outcome = %s err = %v", result.Outcome(), err)
	}
	if evidence.product.String() != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("重校交到证据视图的产品 = %q，want 判断落册的那一个", evidence.product.String())
	}
}
