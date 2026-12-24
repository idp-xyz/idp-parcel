package shipmenthttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

type unlabelledReaderDouble struct {
	rows  []ports.UnlabelledShipmentRecord
	err   error
	limit int
	query cataloguepage.Query
}

func (double *unlabelledReaderDouble) ListUnlabelledShipments(
	_ context.Context, _ domain.ShipmentReadScope, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.UnlabelledShipmentRecord], error) {
	double.limit, double.query = limit, query
	if double.err != nil {
		return cataloguepage.Result[ports.UnlabelledShipmentRecord]{}, double.err
	}
	return cataloguepage.Result[ports.UnlabelledShipmentRecord]{Rows: double.rows, Total: int64(len(double.rows))}, nil
}

// Covers: 一票一行，只带还要出面单的那几件；没出过的件两格都缺席，渠道没收的带那一笔的结果与原因，并列的带那一次择优；客户要停的
// 带申请时刻；委托没报服务产品时那一格缺席。
func TestUnlabelledShipmentsTranscribeWhatStoppedEachParcel(t *testing.T) {
	at := viewSubmittedAt.Add(time.Hour)
	reader := &unlabelledReaderDouble{rows: []ports.UnlabelledShipmentRecord{{
		ShipmentRequestSummaryRecord: viewSummaryRecord(t, "SYN-REQ-1"),
		AcceptedAt:                   at,
		DestinationCountry:           "US",
		DestinationPostalCode:        "90001",
		Parcels: []ports.UnlabelledParcelRecord{
			{Parcel: mustValue(t, domain.NewDeclaredParcelID, "SYN-PARCEL-1"), CustomerParcelNumber: "SYN-BOX-1"},
			{
				Parcel: mustValue(t, domain.NewDeclaredParcelID, "SYN-PARCEL-2"), StopRequestedAt: at,
				LastTransaction: &ports.LastLabelTransaction{
					TransactionID: mustValue(t, domain.NewLabelTransactionID, "SYN-LT-1"), State: domain.LabelTransactionFailed,
					ChannelAccount: "SYN-ACCOUNT-1", EstablishedAt: at, Reason: "SYN-ADDRESS",
				},
				LastSelection: &ports.LastChannelSelection{
					DecisionID: mustValue(t, domain.NewChannelSelectionDecisionID, "SYN-CSD-1"), Conclusion: domain.ChannelSelectionConcludedTied,
					Mapping: "SYN-MAP-1", DecidedAt: at,
				},
			},
		},
	}}}
	endpoint := shipmenthttp.NewQueryUnlabelledShipmentsEndpoint(&viewsIntakeDouble{scope: viewsScope(t)}, reader)
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/unlabelled-shipments?pageSize=20&serviceProduct=SYN-PRODUCT-1&serviceProduct=*", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if reader.limit != 20 || !reflect.DeepEqual(reader.query.Filters, map[string][]string{"serviceProduct": {ports.UndeclaredServiceProduct, "SYN-PRODUCT-1"}}) {
		t.Fatalf("读口收到 limit %d、筛选 %v", reader.limit, reader.query.Filters)
	}
	var body struct {
		Outcome string `json:"outcome"`
		Entries []struct {
			ShipmentRequestID string           `json:"shipmentRequestId"`
			AcceptedAt        string           `json:"acceptedAt"`
			ServiceProduct    *string          `json:"serviceProduct"`
			Parcels           []map[string]any `json:"parcels"`
		} `json:"entries"`
		Page struct{ Total *int64 } `json:"page"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Outcome != "UNLABELLED_SHIPMENTS_LISTED" || len(body.Entries) != 1 || body.Page.Total == nil || *body.Page.Total != 1 {
		t.Fatalf("body = %s", recorder.Body.String())
	}
	entry, instant := body.Entries[0], at.Format(time.RFC3339Nano)
	if entry.ShipmentRequestID != "SYN-REQ-1" || entry.AcceptedAt != instant || entry.ServiceProduct != nil {
		t.Fatalf("entry = %+v", entry)
	}
	want := []map[string]any{
		{"parcelId": "SYN-PARCEL-1", "customerParcelNumber": "SYN-BOX-1"},
		{
			"parcelId": "SYN-PARCEL-2", "stopRequestedAt": instant,
			"lastTransaction": map[string]any{
				"transactionId": "SYN-LT-1", "transactionResult": "FAILED", "channelAccount": "SYN-ACCOUNT-1", "establishedAt": instant,
				"parcelAccepted": false, "parcelResultReason": "SYN-ADDRESS", "followUpKinds": []any{},
			},
			"lastSelection": map[string]any{"decisionId": "SYN-CSD-1", "conclusion": "TIED", "mapping": "SYN-MAP-1", "decidedAt": instant},
		},
	}
	if !reflect.DeepEqual(entry.Parcels, want) {
		t.Fatalf("parcels：\n got %v\nwant %v", entry.Parcels, want)
	}
}

func TestUnlabelledShipmentsAnswersSplitByRecoveryAction(t *testing.T) {
	for name, probe := range map[string]struct {
		method, target string
		err            error
		want           int
	}{
		"方法不对":    {http.MethodPost, "/unlabelled-shipments", nil, http.StatusMethodNotAllowed},
		"没有的筛选维":  {http.MethodGet, "/unlabelled-shipments?state=ACCEPTED", nil, http.StatusBadRequest},
		"读不动":     {http.MethodGet, "/unlabelled-shipments", errors.New("db down"), http.StatusInternalServerError},
		"空的也照常答回": {http.MethodGet, "/unlabelled-shipments", nil, http.StatusOK},
	} {
		recorder := httptest.NewRecorder()
		shipmenthttp.NewQueryUnlabelledShipmentsEndpoint(&viewsIntakeDouble{scope: viewsScope(t)}, &unlabelledReaderDouble{err: probe.err}).
			ServeHTTP(recorder, httptest.NewRequest(probe.method, probe.target, nil))
		if recorder.Code != probe.want {
			t.Errorf("%s：status = %d，应为 %d；%s", name, recorder.Code, probe.want, recorder.Body.String())
		}
	}
}
