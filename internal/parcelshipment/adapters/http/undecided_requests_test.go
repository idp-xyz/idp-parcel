package shipmenthttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

type undecidedReaderDouble struct {
	rows []ports.UndecidedRequestRecord
	err  error
}

func (double undecidedReaderDouble) ListUndecidedRequests(
	_ context.Context, _ domain.ShipmentReadScope, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.UndecidedRequestRecord], error) {
	if double.err != nil {
		return cataloguepage.Result[ports.UndecidedRequestRecord]{}, double.err
	}
	return cataloguepage.Finish(query, double.rows, limit, int64(len(double.rows)),
		func(record ports.UndecidedRequestRecord, _ string) cataloguepage.Position {
			return cataloguepage.Position{Value: record.ShipmentRequestID.String(), Identity: []string{record.ShipmentRequestID.String()}}
		})
}

func TestUndecidedRequestsSayWhoEachIsWaitingOnAndOmitWhatIsNotThere(t *testing.T) {
	serve := func(reader undecidedReaderDouble) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		shipmenthttp.NewQueryUndecidedRequestsEndpoint(&viewsIntakeDouble{scope: viewsScope(t)}, reader).
			ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/undecided-shipment-requests", nil))
		return recorder
	}
	recorder := serve(undecidedReaderDouble{rows: []ports.UndecidedRequestRecord{
		{ShipmentRequestSummaryRecord: viewSummaryRecord(t, "SYN-REQ-SILENT"), WaitingSince: viewSubmittedAt},
		{ShipmentRequestSummaryRecord: viewSummaryRecord(t, "SYN-REQ-CUSTOMER"), WaitingOn: domain.ResumeByCustomerSupplement,
			WaitingSince: viewSubmittedAt, HasAttempt: true, LastAttemptReason: "REACHABILITY_INSUFFICIENT_INPUT",
			LastAttemptedAt: viewSubmittedAt.Add(time.Hour)},
	}})
	var body struct {
		Outcome string                 `json:"outcome"`
		Entries []map[string]any       `json:"entries"`
		Page    struct{ Total *int64 } `json:"page"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil || recorder.Code != http.StatusOK {
		t.Fatalf("%d %s（%v）", recorder.Code, recorder.Body, err)
	}
	if body.Outcome != "UNDECIDED_REQUESTS_LISTED" || len(body.Entries) != 2 || body.Page.Total == nil || *body.Page.Total != 2 {
		t.Fatalf("body = %s", recorder.Body)
	}
	for _, absent := range []string{"waitingOn", "lastAttemptReason", "lastAttemptedAt"} {
		if _, present := body.Entries[0][absent]; present {
			t.Errorf("没有的格要缺席：%s 在 %v", absent, body.Entries[0])
		}
	}
	if body.Entries[1]["waitingOn"] != "CUSTOMER_SUPPLEMENT" || body.Entries[1]["lastAttemptReason"] != "REACHABILITY_INSUFFICIENT_INPUT" {
		t.Errorf("第二行 = %v", body.Entries[1])
	}
	if broken := serve(undecidedReaderDouble{err: errors.New("db down")}); broken.Code != http.StatusInternalServerError {
		t.Fatalf("读不动要答 500，实得 %d", broken.Code)
	}
}
