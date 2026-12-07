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

// Covers: 参考配置查阅口——先认方法、再过接入（未配置、没有授予、凭证被拒各答各的，且不答内容），然后把交进来的每一版
// 逐字段转写。读口读不出答没形成答案，不答一张空表。
func TestReferenceConfigurationsEndpoint(t *testing.T) {
	references := []registrationjson.ReferenceConfiguration{{
		Citation:   "REFCFG-1:parcel-shipment/submission-conditions/SYN-LINE@2",
		Identifier: "parcel-shipment/submission-conditions/SYN-LINE",
		Version:    2,
		Title:      "合成线路的提交条件",
	}}
	serve := func(intake commercialhttp.CommercialCatalogueIntake, method string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		handler := commercialhttp.NewQueryReferenceConfigurationsEndpoint(intake, commercialhttp.ReleasedReferenceConfigurations(references))
		handler.ServeHTTP(recorder, httptest.NewRequest(method, "/commercial-reference-configurations", nil))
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
		if response.Code != refusal.status || body["references"] != nil || body["outcome"] != nil {
			t.Errorf("%s：%d %s", name, response.Code, response.Body.String())
		}
	}

	failing := httptest.NewRecorder()
	commercialhttp.NewQueryReferenceConfigurationsEndpoint(intakeDouble{}, unreadableReferenceConfigurations{}).
		ServeHTTP(failing, httptest.NewRequest(http.MethodGet, "/commercial-reference-configurations", nil))
	if failing.Code != http.StatusInternalServerError || !strings.Contains(failing.Body.String(), "NO_ANSWER_FORMED") {
		t.Fatalf("读口读不出：%d %s", failing.Code, failing.Body.String())
	}

	response := serve(intakeDouble{}, http.MethodGet)
	var body struct {
		Outcome    string `json:"outcome"`
		References []struct {
			Citation   string `json:"citation"`
			Identifier string `json:"identifier"`
			Version    int    `json:"version"`
			Title      string `json:"title"`
		} `json:"references"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("答复不是 JSON：%v（%s）", err, response.Body)
	}
	if response.Code != http.StatusOK || body.Outcome != "REFERENCE_CONFIGURATIONS_LISTED" || len(body.References) != 1 {
		t.Fatalf("答复：%d %s", response.Code, response.Body.String())
	}
	listed := body.References[0]
	if listed.Citation != "REFCFG-1:parcel-shipment/submission-conditions/SYN-LINE@2" ||
		listed.Identifier != "parcel-shipment/submission-conditions/SYN-LINE" || listed.Version != 2 || listed.Title != "合成线路的提交条件" {
		t.Fatalf("这一版：%+v", listed)
	}
}

type unreadableReferenceConfigurations struct{}

func (unreadableReferenceConfigurations) ReferenceConfigurations() ([]registrationjson.ReferenceConfiguration, error) {
	return nil, errors.New("reference configuration unreadable")
}
