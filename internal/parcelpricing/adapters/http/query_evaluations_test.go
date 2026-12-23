package pricinghttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/pptest"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件对评价登记册端点（票 admin-skeleton-closure-batch/03）证传输面，判据与
// 本包两个目录端点同源：方法门、未配置 Intake 403、行体逐字段转写、空册答空数组、
// 读失败答 5xx。替身与断言助手复用 query_pricing_catalogue_test.go 的既有件。

type evaluationReaderDouble struct {
	pageProbe
	tenant domain.TenantID
	rows   []ports.EvaluationCatalogueRow
	err    error
	// contents 是能装载出来的评价；broken 里的标识只要被点到，整次读就失败，同一份坏快照拖垮成批读一个样。
	contents []domain.PricingEvaluation
	broken   string
}

func (double *evaluationReaderDouble) FindByIDs(_ context.Context, tenant domain.TenantID, ids []domain.EvaluationID) ([]domain.PricingEvaluation, error) {
	var found []domain.PricingEvaluation
	for _, id := range ids {
		if id.String() == double.broken {
			return nil, errors.New("快照读不出")
		}
		for _, evaluation := range double.contents {
			if evaluation.ID() == id && evaluation.Input().TenantID() == tenant {
				found = append(found, evaluation)
			}
		}
	}
	return found, nil
}

func (double *evaluationReaderDouble) ListEvaluations(
	_ context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.EvaluationCatalogueRow], error) {
	double.record(limit, query)
	if double.err != nil {
		return cataloguepage.Result[ports.EvaluationCatalogueRow]{}, double.err
	}
	if tenant != double.tenant {
		return cataloguepage.Result[ports.EvaluationCatalogueRow]{}, nil
	}
	return cataloguepage.Result[ports.EvaluationCatalogueRow]{Rows: double.rows, Next: double.next, Total: double.total}, nil
}

func TestEvaluationsEndpointOnlyAcceptsGet(t *testing.T) {
	endpoint := pricinghttp.NewQueryEvaluationsEndpoint(
		intakeDouble{query: catalogueQuery(t)},
		&evaluationReaderDouble{},
		&evaluationReaderDouble{},
	)
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/pricing-evaluations", nil))

	if recorder.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST 答 %d, want 405", recorder.Code)
	}
	if allow := recorder.Header().Get("Allow"); allow != http.MethodGet {
		t.Fatalf("Allow = %q, want GET", allow)
	}
}

func TestEvaluationsEndpointAnswersForbiddenWhenIntakeUnconfigured(t *testing.T) {
	endpoint := pricinghttp.NewQueryEvaluationsEndpoint(
		pricinghttp.UnconfiguredIntake{},
		&evaluationReaderDouble{},
		&evaluationReaderDouble{},
	)
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/pricing-evaluations", nil))

	if recorder.Code != http.StatusForbidden {
		t.Fatalf("未配置 Intake 答 %d, want 403", recorder.Code)
	}
}

func TestEvaluationsEndpointTranscribesRowsVerbatim(t *testing.T) {
	query := catalogueQuery(t)
	rows := []ports.EvaluationCatalogueRow{
		{
			EvaluationID:      "SYN-EVAL-002",
			Status:            "UNRATABLE",
			SemanticDigest:    "sha256:syn-semantic-2",
			PlanContentDigest: "sha256:syn-plan-2",
			Canonicalization:  "c14n-v1",
			RecordedAt:        pricingBaseAt.Add(time.Minute),
		},
		{
			EvaluationID:      "SYN-EVAL-001",
			Status:            "COMPLETED",
			SemanticDigest:    "sha256:syn-semantic-1",
			PlanContentDigest: "sha256:syn-plan-1",
			Canonicalization:  "c14n-v1",
			RecordedAt:        pricingBaseAt,
		},
	}
	endpoint := pricinghttp.NewQueryEvaluationsEndpoint(
		intakeDouble{query: query},
		&evaluationReaderDouble{tenant: query.Scope.Tenant(), rows: rows},
		&evaluationReaderDouble{},
	)
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/pricing-evaluations", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("上列答 %d, want 200\n%s", recorder.Code, recorder.Body.String())
	}
	body := decodeBody(t, recorder)
	if body["outcome"] != "EVALUATIONS_LISTED" {
		t.Fatalf("outcome = %v", body["outcome"])
	}
	evaluations, ok := body["evaluations"].([]any)
	if !ok || len(evaluations) != 2 {
		t.Fatalf("evaluations 形状变形：%v", body["evaluations"])
	}
	first, _ := evaluations[0].(map[string]any)
	if first["evaluationId"] != "SYN-EVAL-002" || first["status"] != "UNRATABLE" ||
		first["semanticDigest"] != "sha256:syn-semantic-2" ||
		first["planContentDigest"] != "sha256:syn-plan-2" ||
		first["canonicalization"] != "c14n-v1" {
		t.Fatalf("行体转写变形：%v", first)
	}
	if _, present := first["recordedAt"].(string); !present {
		t.Fatalf("登记时间没透出：%v", first)
	}
}

func TestEvaluationsEndpointAnswersEmptyRegistryAsEmptyArray(t *testing.T) {
	query := catalogueQuery(t)
	endpoint := pricinghttp.NewQueryEvaluationsEndpoint(
		intakeDouble{query: query},
		&evaluationReaderDouble{tenant: query.Scope.Tenant(), rows: nil},
		&evaluationReaderDouble{},
	)
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/pricing-evaluations", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("空册答 %d, want 200", recorder.Code)
	}
	evaluations, ok := decodeBody(t, recorder)["evaluations"].([]any)
	if !ok {
		t.Fatal("空册没交回数组")
	}
	if len(evaluations) != 0 {
		t.Fatalf("空册交回 %d 行", len(evaluations))
	}
}

func TestEvaluationsEndpointAnswersServerErrorWhenReadFails(t *testing.T) {
	endpoint := pricinghttp.NewQueryEvaluationsEndpoint(
		intakeDouble{query: catalogueQuery(t)},
		&evaluationReaderDouble{err: errors.New("寄了")},
		&evaluationReaderDouble{},
	)
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/pricing-evaluations", nil))

	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("读失败答 %d, want 500", recorder.Code)
	}
	if code := errorCode(t, recorder); code != "NO_ANSWER_FORMED" {
		t.Fatalf("错误码 = %q", code)
	}
}

// Covers: 列表逐行带出算的是哪件货、哪边的价、哪张价卡、收多少；有一份内容装载不出来时那一行照样上列、只缺内容，别的几行不受连累；
// 没算成的那一行带着后来算成的那一份。
func TestEvaluationsEndpointCarriesWhatEachRowPriced(t *testing.T) {
	plan := estimatePlan(t)
	priced := estimatedEvaluation(t, plan)
	query := evaluationTenantQuery(t)
	reader := &evaluationReaderDouble{
		tenant: query.Scope.Tenant(), contents: []domain.PricingEvaluation{priced}, broken: "SYN-EVAL-BROKEN",
		rows: []ports.EvaluationCatalogueRow{
			{EvaluationID: "SYN-EVAL-BROKEN", Status: "PENDING", RecordedAt: pricingBaseAt, LaterCompletion: priced.ID().String()},
			{EvaluationID: priced.ID().String(), Status: "COMPLETED", RecordedAt: pricingBaseAt},
		},
	}
	recorder := httptest.NewRecorder()
	pricinghttp.NewQueryEvaluationsEndpoint(intakeDouble{query: query}, reader, reader).
		ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/pricing-evaluations", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("上列答 %d\n%s", recorder.Code, recorder.Body.String())
	}
	rows, _ := decodeBody(t, recorder)["evaluations"].([]any)
	if len(rows) != 2 {
		t.Fatalf("上列 %d 行", len(rows))
	}
	broken, _ := rows[0].(map[string]any)
	if _, present := broken["facts"]; present || broken["laterCompletion"] != priced.ID().String() {
		t.Fatalf("读不出的那一行 = %v", broken)
	}
	facts, _ := rows[1].(map[string]any)["facts"].(map[string]any)
	subject, _ := facts["subject"].(map[string]any)
	card, _ := facts["plan"].(map[string]any)
	total, _ := facts["total"].(map[string]any)
	if subject["kind"] != "ACCEPTED_PACKAGE" || subject["id"] != "SYN-PKG-EST" || facts["direction"] != "SELL" ||
		card["id"] != "SYN-PLAN-EST" || card["version"] != "v1" || total["amount"] != "55" || total["currency"] != "CNY" {
		t.Fatalf("算的那几样 = %v", facts)
	}
}

// Covers: 一份评价的全部内容带着当时冻结的输入与每笔费用；别的租户的、不存在的都答查无；带查询串与别的方法照拒。
func TestEvaluationContentEndpointAnswersOneEvaluation(t *testing.T) {
	priced := estimatedEvaluation(t, estimatePlan(t))
	query := evaluationTenantQuery(t)
	reader := &evaluationReaderDouble{contents: []domain.PricingEvaluation{priced}, broken: "SYN-EVAL-BROKEN"}
	mux := http.NewServeMux()
	mux.Handle("/pricing-evaluations/{evaluationId}", pricinghttp.NewQueryEvaluationContentEndpoint(intakeDouble{query: query}, reader))
	ask := func(method, target string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, httptest.NewRequest(method, target, nil))
		return recorder
	}
	body := decodeBody(t, ask(http.MethodGet, "/pricing-evaluations/"+priced.ID().String()))
	content, _ := body["evaluation"].(map[string]any)
	input, _ := content["input"].(map[string]any)
	weight, _ := content["weight"].(map[string]any)
	priceWeight, _ := content["pricedWeight"].(map[string]any)
	lines, _ := content["chargeLines"].([]any)
	explanation, _ := content["explanation"].([]any)
	if body["outcome"] != "EVALUATION_FOUND" || content["evaluationId"] != priced.ID().String() || content["direction"] != "SELL" ||
		input["zone"] != "Z1" || weight["value"] != "1" || weight["unit"] != "KG" || priceWeight["value"] == nil || len(lines) != 1 || len(explanation) == 0 {
		t.Fatalf("评价内容 = %v", body)
	}
	if missing := decodeBody(t, ask(http.MethodGet, "/pricing-evaluations/SYN-EVAL-NONE")); missing["outcome"] != "NOT_FOUND" || missing["evaluation"] != nil {
		t.Fatalf("查无 = %v", missing)
	}
	theirs := httptest.NewRecorder()
	others := http.NewServeMux()
	others.Handle("/pricing-evaluations/{evaluationId}", pricinghttp.NewQueryEvaluationContentEndpoint(intakeDouble{query: catalogueQuery(t)}, reader))
	others.ServeHTTP(theirs, httptest.NewRequest(http.MethodGet, "/pricing-evaluations/"+priced.ID().String(), nil))
	if body := decodeBody(t, theirs); body["outcome"] != "NOT_FOUND" {
		t.Fatalf("别的租户问 = %v", body)
	}
	for target, want := range map[string]int{
		"/pricing-evaluations/" + priced.ID().String() + "?tenant=other": http.StatusBadRequest,
		"/pricing-evaluations/SYN-EVAL-BROKEN":                           http.StatusInternalServerError,
	} {
		if got := ask(http.MethodGet, target).Code; got != want {
			t.Fatalf("%s 答 %d, want %d", target, got, want)
		}
	}
	if got := ask(http.MethodPost, "/pricing-evaluations/"+priced.ID().String()).Code; got != http.StatusMethodNotAllowed {
		t.Fatalf("POST 答 %d", got)
	}
}

// Covers: 一袋几件邮编不同时各件路线都交出来，不带那一条「袋子的路线」；只有这样才分得清是没带邮编，还是各件分到了不同的区。
func TestEvaluationContentCarriesMemberRoutes(t *testing.T) {
	subject, err := domain.NewConsolidationUnitSubject("SYN-CU-1")
	if err != nil {
		t.Fatal(err)
	}
	actual, err := domain.NewWeight(pricingValue(t, domain.ParseDecimal, "5"), domain.WeightUnitKilogram)
	if err != nil {
		t.Fatal(err)
	}
	bag, err := domain.NewConsolidationUnitPricingInputSnapshot(pricingValue(t, domain.NewTenantID, "SYN-TENANT-01"),
		pricingValue(t, domain.NewPricingScopeID, "SYN-SCOPE-01"), subject, actual, nil, pricingBaseAt)
	if err != nil {
		t.Fatal(err)
	}
	var routes []domain.PostalRoute
	for _, destination := range []string{"90210", "10001"} {
		route, err := domain.NewPostalRoute("200000", destination)
		if err != nil {
			t.Fatal(err)
		}
		routes = append(routes, route)
	}
	if bag, err = bag.WithMemberRoutes(routes...); err != nil {
		t.Fatal(err)
	}
	evaluation := pptest.Evaluate(t, "SYN-EVAL-BAG", estimatePlan(t), bag)
	mux := http.NewServeMux()
	mux.Handle("/pricing-evaluations/{evaluationId}", pricinghttp.NewQueryEvaluationContentEndpoint(
		intakeDouble{query: evaluationTenantQuery(t)}, &evaluationReaderDouble{contents: []domain.PricingEvaluation{evaluation}}))
	recorder := httptest.NewRecorder()
	mux.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/pricing-evaluations/SYN-EVAL-BAG", nil))
	content, _ := decodeBody(t, recorder)["evaluation"].(map[string]any)
	input, _ := content["input"].(map[string]any)
	carried, _ := input["memberRoutes"].([]any)
	if _, single := input["postalRoute"]; single || len(carried) != 2 || carried[0].(map[string]any)["destination"] != "10001" || carried[1].(map[string]any)["origin"] != "200000" {
		t.Fatalf("各件路线 = %v", input)
	}
}

// evaluationTenantQuery 的租户与 estimatedEvaluation 造的那份评价同一个。
func evaluationTenantQuery(t *testing.T) pricinghttp.CatalogueQuery {
	t.Helper()
	scope, err := domain.NewOperationsQueryScope(
		pricingValue(t, domain.NewOperationsScopeReference, "ops-scope-1"),
		pricingValue(t, domain.NewTenantID, "SYN-TENANT-01"),
	)
	if err != nil {
		t.Fatalf("构造作用域：%v", err)
	}
	return pricinghttp.CatalogueQuery{Scope: scope, Limit: 50}
}
