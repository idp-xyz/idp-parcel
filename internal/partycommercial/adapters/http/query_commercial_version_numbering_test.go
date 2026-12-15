package commercialhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件对「这个对象下一版叫什么」的读口证传输面：答的号是领域排的那一个；下一版上有待批准的录入时说出来；还没有任何一版
// 的对象答第一版；类别按领域原词判；读失败不答成「没有版本」。

type versionLabelReaderDouble struct {
	tenant domain.TenantID
	kind   domain.CommercialObjectKind
	object string
	labels ports.CommercialVersionLabels
	err    error
}

func (double *versionLabelReaderDouble) CommercialVersionLabels(
	_ context.Context, tenant domain.TenantID, kind domain.CommercialObjectKind, objectID domain.CommercialObjectID,
) (ports.CommercialVersionLabels, error) {
	if double.err != nil {
		return ports.CommercialVersionLabels{}, double.err
	}
	// 与真库同形：租户、类别、对象三格全同才有号，别的都读到空对象。
	if tenant != double.tenant || kind != double.kind || objectID.String() != double.object {
		return ports.CommercialVersionLabels{}, nil
	}
	return double.labels, nil
}

func versionLabels(t *testing.T, texts ...string) []domain.CommercialVersionLabel {
	t.Helper()
	labels := make([]domain.CommercialVersionLabel, 0, len(texts))
	for _, text := range texts {
		label, err := domain.NewCommercialVersionLabel(text)
		if err != nil {
			t.Fatalf("标签 %q：%v", text, err)
		}
		labels = append(labels, label)
	}
	return labels
}

type versionNumberingBody struct {
	Outcome              string   `json:"outcome"`
	Kind                 string   `json:"kind"`
	ObjectID             string   `json:"objectId"`
	NextVersion          string   `json:"nextVersion"`
	ReplacesPendingDraft bool     `json:"replacesPendingDraft"`
	TakenVersions        []string `json:"takenVersions"`
}

func askVersionNumbering(t *testing.T, handler http.Handler, kind, objectID string) (*httptest.ResponseRecorder, versionNumberingBody) {
	t.Helper()
	request := httptest.NewRequest(http.MethodGet, "/commercial-version-numbering/"+kind+"/"+objectID, nil)
	// 单测不经路由，路径参数按路由会做的方式填进去。
	request.SetPathValue("kind", kind)
	request.SetPathValue("objectId", objectID)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	var body versionNumberingBody
	if recorder.Code == http.StatusOK {
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode %s: %v", recorder.Body, err)
		}
	}
	return recorder, body
}

// Covers: 版本号由系统排——已占住的号之后的那一个；下一版上有待批准的录入时 replacesPendingDraft 为真；
// 待批准的号不算占住，也不进 takenVersions。
func TestTheNextCommercialVersionFollowsTheTakenOnesAndNamesAPendingDraftOnIt(t *testing.T) {
	query := catalogueQuery(t)
	reader := &versionLabelReaderDouble{
		tenant: query.Scope.Tenant(), kind: domain.SupplierAgreementObject, object: "agreement-1",
		labels: ports.CommercialVersionLabels{Taken: versionLabels(t, "v1", "v2"), Pending: versionLabels(t, "v3")},
	}
	handler := commercialhttp.NewQueryCommercialVersionNumberingEndpoint(intakeDouble{query: query}, reader)

	recorder, body := askVersionNumbering(t, handler, "SUPPLIER_AGREEMENT", "agreement-1")
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body)
	}
	want := versionNumberingBody{
		Outcome: "COMMERCIAL_VERSION_NUMBERING_READ", Kind: "SUPPLIER_AGREEMENT", ObjectID: "agreement-1",
		NextVersion: "v3", ReplacesPendingDraft: true, TakenVersions: []string{"v1", "v2"},
	}
	if !reflect.DeepEqual(body, want) {
		t.Fatalf("body = %+v，要 %+v", body, want)
	}

	// 待批准的录入不在下一版上：不提替换。
	reader.labels.Pending = versionLabels(t, "v9")
	if _, body := askVersionNumbering(t, handler, "SUPPLIER_AGREEMENT", "agreement-1"); body.NextVersion != "v3" || body.ReplacesPendingDraft {
		t.Fatalf("body = %+v", body)
	}
}

// Covers: 还没有任何一版的对象、别的类别下同名的对象，都答第一版，takenVersions 是空数组不是 null。
func TestAnObjectWithoutVersionsIsNumberedFromItsFirst(t *testing.T) {
	query := catalogueQuery(t)
	reader := &versionLabelReaderDouble{
		tenant: query.Scope.Tenant(), kind: domain.SupplierAgreementObject, object: "agreement-1",
		labels: ports.CommercialVersionLabels{Taken: versionLabels(t, "v1")},
	}
	handler := commercialhttp.NewQueryCommercialVersionNumberingEndpoint(intakeDouble{query: query}, reader)
	for _, target := range [][2]string{{"SUPPLIER_AGREEMENT", "agreement-2"}, {"CUSTOMER_CONTRACT", "agreement-1"}} {
		recorder, body := askVersionNumbering(t, handler, target[0], target[1])
		if recorder.Code != http.StatusOK || body.NextVersion != "v1" || body.ReplacesPendingDraft {
			t.Fatalf("%v: status = %d, body = %s", target, recorder.Code, recorder.Body)
		}
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(recorder.Body.Bytes(), &raw); err != nil || string(raw["takenVersions"]) != "[]" {
			t.Fatalf("%v: takenVersions = %s", target, raw["takenVersions"])
		}
	}
}

// Covers: 类别按领域原词判（目录页签名不算）答 400；读失败答 500，不答成「没有版本」——那会把已有的号再排一次；方法门。
func TestVersionNumberingRefusesWhatItCannotAnswer(t *testing.T) {
	query := catalogueQuery(t)
	reader := &versionLabelReaderDouble{tenant: query.Scope.Tenant(), kind: domain.PriceRuleObject, object: "price-1"}
	handler := commercialhttp.NewQueryCommercialVersionNumberingEndpoint(intakeDouble{query: query}, reader)

	if recorder, _ := askVersionNumbering(t, handler, "PRICE_POLICY", "price-1"); recorder.Code != http.StatusBadRequest {
		t.Fatalf("目录页签名：status = %d", recorder.Code)
	}
	if recorder, body := askVersionNumbering(t, handler, "PRICE_RULE", "price-1"); recorder.Code != http.StatusOK || body.NextVersion != "v1" {
		t.Fatalf("领域原词：status = %d, body = %s", recorder.Code, recorder.Body)
	}

	reader.err = errors.New("读不到")
	if recorder, _ := askVersionNumbering(t, handler, "PRICE_RULE", "price-1"); recorder.Code != http.StatusInternalServerError {
		t.Fatalf("读失败：status = %d, body = %s", recorder.Code, recorder.Body)
	}

	post := httptest.NewRequest(http.MethodPost, "/commercial-version-numbering/PRICE_RULE/price-1", nil)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, post)
	if recorder.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST：status = %d", recorder.Code)
	}
}
