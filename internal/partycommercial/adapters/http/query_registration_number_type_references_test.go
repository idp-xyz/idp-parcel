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

// Covers: 注册号类型参考配置查阅口——先认方法、再过接入（未配置、没有授予各答各的，且不答内容），然后把交进来的每一份逐字段
// 转写：reference 是采用时填进 adopt 的那个串，样例缺席时答空数组而不是 null。读口读不出答没形成答案，不答一张空表。
func TestRegistrationNumberTypeReferencesEndpoint(t *testing.T) {
	references := []registrationjson.RegistrationNumberTypeReference{
		{
			Reference: "party-commercial/registration-number-types/XA@2", CountryCode: "XA", Version: 2,
			Title: "合成国家：合成注册号", Source: "合成出处",
			Types: []registrationjson.RegistrationNumberTypeReferenceItem{
				{TypeCode: "SYN-ID", Name: "合成终身注册号", Layer: "IDENTITY", Format: "SYN-[0-9]{6}", CheckDigit: "LUHN", Samples: []string{"SYN-000001"}},
				{TypeCode: "SYN-TAX", Name: "合成税号", Layer: "PROFILE", Format: "T[0-9]{4}"},
			},
		},
	}
	serve := func(intake commercialhttp.CommercialCatalogueIntake, method string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		handler := commercialhttp.NewQueryRegistrationNumberTypeReferencesEndpoint(intake, commercialhttp.ReleasedRegistrationNumberTypeReferences(references))
		handler.ServeHTTP(recorder, httptest.NewRequest(method, "/commercial-registration-number-type-references", nil))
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
	commercialhttp.NewQueryRegistrationNumberTypeReferencesEndpoint(intakeDouble{}, unreadableRegistrationNumberTypeReferences{}).
		ServeHTTP(failing, httptest.NewRequest(http.MethodGet, "/commercial-registration-number-type-references", nil))
	if failing.Code != http.StatusInternalServerError || !strings.Contains(failing.Body.String(), "NO_ANSWER_FORMED") {
		t.Fatalf("读口读不出：%d %s", failing.Code, failing.Body.String())
	}

	response := serve(intakeDouble{}, http.MethodGet)
	var body struct {
		Outcome    string `json:"outcome"`
		References []struct {
			Reference   string `json:"reference"`
			CountryCode string `json:"countryCode"`
			Version     int    `json:"version"`
			Title       string `json:"title"`
			Source      string `json:"source"`
			Types       []struct {
				TypeCode string `json:"typeCode"`
				Name     string `json:"name"`
				Layer    string `json:"layer"`
				Format   string `json:"format"`
				// 指针：不核对校验位的类型这一格要缺席，不是空串。
				CheckDigit *string   `json:"checkDigit"`
				Samples    *[]string `json:"samples"`
			} `json:"types"`
		} `json:"references"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("答复不是 JSON：%v（%s）", err, response.Body)
	}
	if response.Code != http.StatusOK || body.Outcome != "REGISTRATION_NUMBER_TYPE_REFERENCES_LISTED" || len(body.References) != 1 {
		t.Fatalf("答复：%d %s", response.Code, response.Body.String())
	}
	listed := body.References[0]
	if listed.Reference != "party-commercial/registration-number-types/XA@2" || listed.CountryCode != "XA" || listed.Version != 2 ||
		listed.Title != "合成国家：合成注册号" || listed.Source != "合成出处" || len(listed.Types) != 2 {
		t.Fatalf("这一份：%+v", listed)
	}
	identity, tax := listed.Types[0], listed.Types[1]
	if identity.TypeCode != "SYN-ID" || identity.Name != "合成终身注册号" || identity.Layer != "IDENTITY" || identity.Format != "SYN-[0-9]{6}" ||
		identity.Samples == nil || len(*identity.Samples) != 1 || (*identity.Samples)[0] != "SYN-000001" {
		t.Fatalf("身份层那一类：%+v", identity)
	}
	if identity.CheckDigit == nil || *identity.CheckDigit != "LUHN" || tax.CheckDigit != nil {
		t.Fatalf("校验位算法只在点了名的类型上出现：%+v / %+v", identity, tax)
	}
	if tax.Samples == nil || len(*tax.Samples) != 0 {
		t.Fatalf("没有样例时要答空数组：%+v", tax)
	}
}

type unreadableRegistrationNumberTypeReferences struct{}

func (unreadableRegistrationNumberTypeReferences) RegistrationNumberTypeReferences() ([]registrationjson.RegistrationNumberTypeReference, error) {
	return nil, errors.New("reference configuration unreadable")
}
