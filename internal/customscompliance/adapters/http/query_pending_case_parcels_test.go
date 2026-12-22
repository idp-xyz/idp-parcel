package customshttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

type stubPendingCaseParcels struct {
	listed    application.PendingCaseParcels
	err       error
	gotTenant string
	gotLimit  int
}

func (stub *stubPendingCaseParcels) ListPendingCaseParcels(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int,
) (application.PendingCaseParcels, error) {
	stub.gotTenant, stub.gotLimit = tenant.String(), limit
	return stub.listed, stub.err
}

func servePendingCaseParcels(t *testing.T, stub *stubPendingCaseParcels, method string) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	customshttp.NewQueryPendingCaseParcelsEndpoint(grantedCatalogueIntake{tenant: "SYN-TENANT-01", limit: 7}, stub).
		ServeHTTP(response, httptest.NewRequest(method, "/customs-pending-case-parcels", nil))
	return response
}

// 行形逐字段透出，租户与行数上限只取自接入面；没有单据号的委托那一格缺席；读不动答 500，不交空清单。
func TestPendingCaseParcelQueryCarriesEachRowAndItsCandidates(t *testing.T) {
	stub := &stubPendingCaseParcels{listed: application.PendingCaseParcels{
		RequiredRules: 2,
		Truncated:     true,
		Rows: []application.PendingCaseParcel{{
			ShipmentRequest: "SYN-SR-01", DocumentNumber: "SYN-P-0001", Customer: "SYN-ACCOUNT-01", Parcel: "SYN-PCL-01",
			Direction: domain.ExportManifest, Country: "CN", SenderCountry: "CN", DeliveryCountry: "SG", SubmittedAt: catalogueBaseAt,
			Candidates: []application.PendingCaseCandidate{{Jurisdiction: "SYN-JUR-CN", Procedure: "SYN-PROC-CN-EXPORT", Basis: "SYN-BASIS", CoverageRegistered: true}},
		}, {
			ShipmentRequest: "SYN-SR-02", Customer: "SYN-ACCOUNT-01", Parcel: "SYN-PCL-02",
			Direction: domain.ImportManifest, Country: "SG", SenderCountry: "CN", DeliveryCountry: "SG", SubmittedAt: catalogueBaseAt,
			Candidates: []application.PendingCaseCandidate{{Jurisdiction: "SYN-JUR-SG", Procedure: "SYN-PROC-SG-IMPORT", Basis: "SYN-BASIS"}},
		}},
		EndedTotal: 9,
		Ended: []application.PendingCaseParcel{{
			ShipmentRequest: "SYN-SR-03", DocumentNumber: "SYN-P-0003", Customer: "SYN-ACCOUNT-01", Parcel: "SYN-PCL-03",
			Direction: domain.ExportManifest, Country: "CN", SenderCountry: "CN", DeliveryCountry: "SG", SubmittedAt: catalogueBaseAt,
			Candidates:   []application.PendingCaseCandidate{{Jurisdiction: "SYN-JUR-CN", Procedure: "SYN-PROC-CN-EXPORT", Basis: "SYN-BASIS"}},
			FinalOutcome: "EFFECTIVE_DELIVERY", FinalAt: catalogueBaseAt,
		}},
	}}
	response := servePendingCaseParcels(t, stub, http.MethodGet)
	if response.Code != http.StatusOK || stub.gotTenant != "SYN-TENANT-01" || stub.gotLimit != 7 {
		t.Fatalf("status = %d tenant = %q limit = %d", response.Code, stub.gotTenant, stub.gotLimit)
	}
	body := response.Body.String()
	for _, want := range []string{
		`"outcome":"PENDING_CASE_PARCELS_LISTED"`, `"requiredRules":2`, `"truncated":true`, `"olderUnscanned":false`,
		`"documentNumber":"SYN-P-0001"`, `"direction":"EXPORT"`, `"country":"CN"`, `"senderCountry":"CN"`, `"deliveryCountry":"SG"`,
		`"candidates":[{"jurisdiction":"SYN-JUR-CN","procedure":"SYN-PROC-CN-EXPORT","basis":"SYN-BASIS","coverageRegistered":true}]`,
		`"jurisdiction":"SYN-JUR-SG","procedure":"SYN-PROC-SG-IMPORT","basis":"SYN-BASIS","coverageRegistered":false`,
		`"direction":"IMPORT"`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("答复里没有 %s：%s", want, body)
		}
	}
	if !strings.Contains(body, `"endedCount":9,"endedParcels":[{"shipmentRequest":"SYN-SR-03"`) ||
		strings.Count(body, `"finalOutcome":"EFFECTIVE_DELIVERY"`) != 1 || strings.Count(body, `"finalAt"`) != 1 {
		t.Fatalf("走完的那一组单列，结局只在它的行上：%s", body)
	}
	if strings.Count(body, `"documentNumber"`) != 2 {
		t.Fatalf("没有单据号的那一行不该带这一格：%s", body)
	}

	// 更早受理的没扫到，与行数到上限分开交：空清单也要说得出不是「都建了」。
	unscanned := servePendingCaseParcels(t, &stubPendingCaseParcels{listed: application.PendingCaseParcels{
		Rows: []application.PendingCaseParcel{}, RequiredRules: 1, Truncated: true, OlderUnscanned: true,
	}}, http.MethodGet)
	if got := unscanned.Body.String(); !strings.Contains(got, `"truncated":true,"olderUnscanned":true,"parcels":[],"endedCount":0,"endedParcels":[]`) {
		t.Fatalf("更早的没扫到 = %s", got)
	}

	failing := servePendingCaseParcels(t, &stubPendingCaseParcels{err: errors.New("dependency down")}, http.MethodGet)
	if failing.Code != http.StatusInternalServerError || !strings.Contains(failing.Body.String(), "NO_ANSWER_FORMED") {
		t.Fatalf("读不动 = %d %s", failing.Code, failing.Body.String())
	}
	if refused := servePendingCaseParcels(t, stub, http.MethodPost); refused.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST = %d", refused.Code)
	}
}
