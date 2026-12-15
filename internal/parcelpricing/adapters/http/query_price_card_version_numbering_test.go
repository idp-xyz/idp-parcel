package pricinghttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

type versionLabelReaderDouble struct {
	labels ports.PriceCardVersionLabels
	err    error

	askedTenant domain.TenantID
	askedPlan   string
}

func (double *versionLabelReaderDouble) PriceCardVersionLabels(_ context.Context, tenant domain.TenantID, planID string) (ports.PriceCardVersionLabels, error) {
	double.askedTenant, double.askedPlan = tenant, planID
	return double.labels, double.err
}

type versionNumberingBody struct {
	Outcome              string   `json:"outcome"`
	PlanID               string   `json:"planId"`
	NextVersion          string   `json:"nextVersion"`
	ReplacesPendingDraft bool     `json:"replacesPendingDraft"`
	TakenVersions        []string `json:"takenVersions"`
}

func getVersionNumbering(t *testing.T, reader *versionLabelReaderDouble, target string) (*httptest.ResponseRecorder, versionNumberingBody) {
	t.Helper()
	endpoint := pricinghttp.NewQueryPriceCardVersionNumberingEndpoint(intakeDouble{query: catalogueQuery(t)}, reader)
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
	var body versionNumberingBody
	if recorder.Code == http.StatusOK {
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatalf("解答复：%v", err)
		}
	}
	return recorder, body
}

// Covers: 下一版接在已占住的号之后；租户只来自信封；没批准的草稿不占号，排到它头上时说出「会替换」。
func TestPriceCardVersionNumberingAnswersTheNextVersion(t *testing.T) {
	reader := &versionLabelReaderDouble{labels: ports.PriceCardVersionLabels{Taken: []string{"v1", "v2"}, Pending: []string{"v3"}}}
	recorder, body := getVersionNumbering(t, reader, "/pricing-price-cards/version-numbering?id=SYN-PLAN-CN-SG-01")

	if recorder.Code != http.StatusOK || body.Outcome != "PRICE_CARD_VERSION_NUMBERING_READ" {
		t.Fatalf("answer = %d %s", recorder.Code, recorder.Body.String())
	}
	if body.PlanID != "SYN-PLAN-CN-SG-01" || body.NextVersion != "v3" || !body.ReplacesPendingDraft {
		t.Fatalf("body = %+v", body)
	}
	if len(body.TakenVersions) != 2 || body.TakenVersions[0] != "v1" || body.TakenVersions[1] != "v2" {
		t.Fatalf("takenVersions = %v", body.TakenVersions)
	}
	if reader.askedTenant != catalogueQuery(t).Scope.Tenant() || reader.askedPlan != "SYN-PLAN-CN-SG-01" {
		t.Fatalf("asked = %v %q", reader.askedTenant, reader.askedPlan)
	}
}

// Covers: 没有任何一版的方案答第一版，已占住的号是空数组而不是 null。
func TestPriceCardVersionNumberingStartsANewPlanAtTheFirstVersion(t *testing.T) {
	recorder, body := getVersionNumbering(t, &versionLabelReaderDouble{}, "/pricing-price-cards/version-numbering?id=SYN-PLAN-NEW")
	if recorder.Code != http.StatusOK || body.NextVersion != "v1" || body.ReplacesPendingDraft || body.TakenVersions == nil || len(body.TakenVersions) != 0 {
		t.Fatalf("answer = %d %s", recorder.Code, recorder.Body.String())
	}
}

// Covers: 查询串封闭、标识不合法答坏请求；读不回是答案未形成，不伪装成「新方案」。
func TestPriceCardVersionNumberingRefusesWhatItCannotAnswer(t *testing.T) {
	for _, target := range []string{
		"/pricing-price-cards/version-numbering",
		"/pricing-price-cards/version-numbering?id=",
		"/pricing-price-cards/version-numbering?id=%20SYN-PLAN",
		"/pricing-price-cards/version-numbering?id=a&id=b",
		"/pricing-price-cards/version-numbering?id=SYN-PLAN&tenant=SYN-TENANT-02",
	} {
		reader := &versionLabelReaderDouble{}
		if recorder, _ := getVersionNumbering(t, reader, target); recorder.Code != http.StatusBadRequest || reader.askedPlan != "" {
			t.Fatalf("%s: answer = %d, asked %q", target, recorder.Code, reader.askedPlan)
		}
	}
	failing := &versionLabelReaderDouble{err: errors.New("库不可达")}
	if recorder, _ := getVersionNumbering(t, failing, "/pricing-price-cards/version-numbering?id=SYN-PLAN"); recorder.Code != http.StatusInternalServerError {
		t.Fatalf("读失败 = %d", recorder.Code)
	}
	endpoint := pricinghttp.NewQueryPriceCardVersionNumberingEndpoint(intakeDouble{query: catalogueQuery(t)}, &versionLabelReaderDouble{})
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/pricing-price-cards/version-numbering?id=SYN-PLAN", nil))
	if recorder.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST = %d", recorder.Code)
	}
}
