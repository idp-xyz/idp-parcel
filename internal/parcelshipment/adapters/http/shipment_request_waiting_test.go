package shipmenthttp_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// Covers: 待办行带上包裹所在的那票委托；没查到那一票的行这几格整个不出现，不答空串。
func TestAQueuedParcelCarriesItsShipmentOnlyWhenItIsKnown(t *testing.T) {
	known := conflictRow(t, "PARCEL-1", "NODE_INTAKE/v1", domain.NetworkIntakeBoundary)
	reader := &conflictCatalogueDouble{listed: ports.UnresolvedCancellationOrderConflicts{
		Conflicts: []ports.CancellationOrderConflictEntry{known, conflictRow(t, "PARCEL-2", "NODE_INTAKE/v1", domain.NetworkIntakeBoundary)},
		Shipments: map[domain.DeclaredParcelID]ports.ParcelShipment{known.Parcel: {
			ShipmentRequestID: mustValue(t, domain.NewShipmentRequestID, "SYN-REQ-1"),
			CustomerAccountID: mustValue(t, domain.NewCustomerAccountID, "SYN-ACCOUNT-1"),
		}},
		Total: 2, Count: 2,
	}}
	response := getConflicts(t, conflictIntakeDouble{tenant: mustValue(t, domain.NewTenantID, "TENANT-1"), limit: 10}, reader, http.MethodGet)
	var body struct {
		Conflicts []map[string]any `json:"conflicts"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || len(body.Conflicts) != 2 {
		t.Fatalf("%d %s（%v）", response.Code, response.Body, err)
	}
	if body.Conflicts[0]["shipmentRequestId"] != "SYN-REQ-1" || body.Conflicts[0]["customerAccountId"] != "SYN-ACCOUNT-1" {
		t.Errorf("第一行 = %v", body.Conflicts[0])
	}
	for _, absent := range []string{"shipmentRequestId", "documentNumber", "customerAccountId"} {
		if _, present := body.Conflicts[1][absent]; present {
			t.Errorf("没查到那一票时 %s 要缺席：%v", absent, body.Conflicts[1])
		}
	}
}

// Covers: 列表行写在等谁与从什么时候起；没有人在被等时只有起点、没有 waitingOn；决定了的两格都不出现。
func TestAnUndecidedRowSaysWhoItWaitsOn(t *testing.T) {
	stopped, supplement, decided := viewSummaryRecord(t, "SYN-REQ-STOPPED"), viewSummaryRecord(t, "SYN-REQ-CUSTOMER"), viewSummaryRecord(t, "SYN-REQ-DECIDED")
	stopped.Waiting = &ports.ShipmentWaitingRecord{Since: viewSubmittedAt}
	supplement.Waiting = &ports.ShipmentWaitingRecord{
		On: domain.ResumeByCustomerSupplement, Since: viewSubmittedAt, LastAttemptReason: "REACHABILITY_INSUFFICIENT_INPUT",
	}
	response := getViews(t, &viewsIntakeDouble{scope: viewsScope(t)},
		&viewsReaderDouble{rows: []ports.ShipmentRequestSummaryRecord{stopped, supplement, decided}}, http.MethodGet, "/shipment-request-views")
	var body struct {
		Requests []map[string]any `json:"requests"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || len(body.Requests) != 3 {
		t.Fatalf("%d %s（%v）", response.Code, response.Body, err)
	}
	if _, present := body.Requests[0]["waitingOn"]; present || body.Requests[0]["waitingSince"] == nil {
		t.Errorf("没有人在被等的行 = %v", body.Requests[0])
	}
	if body.Requests[1]["waitingOn"] != "CUSTOMER_SUPPLEMENT" || body.Requests[1]["lastAttemptReason"] != "REACHABILITY_INSUFFICIENT_INPUT" {
		t.Errorf("等客户补资料的行 = %v", body.Requests[1])
	}
	for _, absent := range []string{"waitingOn", "waitingSince", "lastAttemptReason"} {
		if _, present := body.Requests[2][absent]; present {
			t.Errorf("决定了的行不该有 %s：%v", absent, body.Requests[2])
		}
	}
}
