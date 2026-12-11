package commercialhttp_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/registrationjson"
)

// Covers: 产品模板查阅口——先认方法、再过接入（未配置、没有授予、凭证被拒各答各的，且不答内容），然后把交进来的每一份
// 逐字段转写；模板不带的那张表答空数组不答 null，页面不必分两种空。读口读不出答没形成答案，不答一张空表。
func TestProductTemplatesEndpoint(t *testing.T) {
	templates := []registrationjson.ProductTemplate{{
		Citation:         "REFCFG-1:party-commercial/product-templates/SYN-PRODUCT@2",
		Identifier:       "party-commercial/product-templates/SYN-PRODUCT",
		Version:          2,
		Title:            "合成产品",
		Note:             "合成说明",
		ServiceForm:      "NETWORK_SERVICE",
		Rules:            []registrationjson.ProductTemplateRule{{Category: "CROSS_FIELD_CONDITION", Reference: "REFCFG-1:parcel-shipment/submission-conditions/SYN-LINE@2"}},
		ApplicableGroups: []string{"PRODUCT_AND_SERVICE", "REQUIRED_DOCUMENT"},
	}}
	serve := func(intake commercialhttp.CommercialCatalogueIntake, method string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		handler := commercialhttp.NewQueryProductTemplatesEndpoint(intake, commercialhttp.ReleasedProductTemplates(templates))
		handler.ServeHTTP(recorder, httptest.NewRequest(method, "/commercial-product-templates", nil))
		return recorder
	}

	if response := serve(intakeDouble{}, http.MethodPost); response.Code != http.StatusMethodNotAllowed || response.Header().Get("Allow") != http.MethodGet {
		t.Fatalf("方法不对：%d allow %q", response.Code, response.Header().Get("Allow"))
	}
	for name, refusal := range map[string]struct {
		err    error
		status int
	}{
		"渠道未配置": {commercialhttp.ErrAccessChannelNotConfigured, http.StatusForbidden},
		"没有授予":  {commercialhttp.ErrOperatorNotGranted, http.StatusForbidden},
		"凭证被拒":  {commercialhttp.ErrOperatorCredentialRejected, http.StatusUnauthorized},
	} {
		response := serve(intakeDouble{err: refusal.err}, http.MethodGet)
		var body map[string]any
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s：答复不是 JSON：%v", name, err)
		}
		if response.Code != refusal.status || body["templates"] != nil || body["outcome"] != nil {
			t.Errorf("%s：%d %s", name, response.Code, response.Body.String())
		}
	}

	failing := httptest.NewRecorder()
	commercialhttp.NewQueryProductTemplatesEndpoint(intakeDouble{}, unreadableProductTemplates{}).
		ServeHTTP(failing, httptest.NewRequest(http.MethodGet, "/commercial-product-templates", nil))
	if failing.Code != http.StatusInternalServerError || !strings.Contains(failing.Body.String(), "NO_ANSWER_FORMED") {
		t.Fatalf("读口读不出：%d %s", failing.Code, failing.Body.String())
	}

	response := serve(intakeDouble{}, http.MethodGet)
	want := `{"outcome":"PRODUCT_TEMPLATES_LISTED","templates":[{"citation":"REFCFG-1:party-commercial/product-templates/SYN-PRODUCT@2",` +
		`"identifier":"party-commercial/product-templates/SYN-PRODUCT","version":2,"title":"合成产品","note":"合成说明","serviceForm":"NETWORK_SERVICE",` +
		`"acceptanceRulePackage":{"rules":[{"category":"CROSS_FIELD_CONDITION","reference":"REFCFG-1:parcel-shipment/submission-conditions/SYN-LINE@2"}],` +
		`"applicableGroups":["PRODUCT_AND_SERVICE","REQUIRED_DOCUMENT"],"asOfPolicies":[]}}]}`
	if got := strings.TrimSpace(response.Body.String()); response.Code != http.StatusOK || got != want {
		t.Fatalf("答复：%d\n得到 %s\n应是 %s", response.Code, got, want)
	}
}

type unreadableProductTemplates struct{}

func (unreadableProductTemplates) ProductTemplates() ([]registrationjson.ProductTemplate, error) {
	return nil, errors.New("product template unreadable")
}
