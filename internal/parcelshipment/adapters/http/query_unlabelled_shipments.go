package shipmenthttp

import (
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 还要出面单的委托（GET /unlabelled-shipments）：一票一行，逐件说上一回停在哪。只读；出面单在 `/label-transactions/…` 各口。
//
// 作用域与页大小由委托查阅那一只 Intake 裁：它是委托查阅面的又一个子集视图，与各委托队列同一套。

const outcomeUnlabelledShipmentsListed = "UNLABELLED_SHIPMENTS_LISTED"

// UnlabelledShipmentsReader 是本端点消费的读口。
type UnlabelledShipmentsReader = ports.UnlabelledShipments

type unlabelledShipmentsResponse struct {
	Outcome string                   `json:"outcome"`
	Entries []unlabelledShipmentBody `json:"entries"`
	Page    cataloguepage.Page       `json:"page"`
}

// unlabelledShipmentBody 的 serviceProduct 缺席即委托没报服务产品；parcels 只有还要出面单的那几件，委托一共几件看 declaredParcelCount。
type unlabelledShipmentBody struct {
	requestSummaryBody
	AcceptedAt            string                 `json:"acceptedAt"`
	ServiceProduct        string                 `json:"serviceProduct,omitempty"`
	DestinationCountry    string                 `json:"destinationCountry,omitempty"`
	DestinationPostalCode string                 `json:"destinationPostalCode,omitempty"`
	Parcels               []unlabelledParcelBody `json:"parcels"`
}

type unlabelledParcelBody struct {
	ParcelID             string `json:"parcelId"`
	CustomerParcelNumber string `json:"customerParcelNumber,omitempty"`
	// StopRequestedAt 在场即客户要这一件停下，还没有人定去向。
	StopRequestedAt string                    `json:"stopRequestedAt,omitempty"`
	LastTransaction *lastLabelTransactionBody `json:"lastTransaction,omitempty"`
	LastSelection   *lastChannelSelectionBody `json:"lastSelection,omitempty"`
}

type lastLabelTransactionBody struct {
	TransactionID      string   `json:"transactionId"`
	TransactionResult  string   `json:"transactionResult"`
	ChannelAccount     string   `json:"channelAccount"`
	EstablishedAt      string   `json:"establishedAt"`
	ParcelAccepted     bool     `json:"parcelAccepted"`
	ParcelIdentifier   string   `json:"parcelIdentifier,omitempty"`
	ParcelResultReason string   `json:"parcelResultReason,omitempty"`
	FollowUpKinds      []string `json:"followUpKinds"`
}

type lastChannelSelectionBody struct {
	DecisionID string `json:"decisionId"`
	Conclusion string `json:"conclusion"`
	Mapping    string `json:"mapping"`
	DecidedAt  string `json:"decidedAt"`
}

func unlabelledShipmentBodyOf(record ports.UnlabelledShipmentRecord) unlabelledShipmentBody {
	instant := func(at time.Time) string { return at.UTC().Format(time.RFC3339Nano) }
	body := unlabelledShipmentBody{
		requestSummaryBody:    summaryBodyOf(record.ShipmentRequestSummaryRecord),
		AcceptedAt:            instant(record.AcceptedAt),
		ServiceProduct:        record.ServiceProduct,
		DestinationCountry:    record.DestinationCountry,
		DestinationPostalCode: record.DestinationPostalCode,
		Parcels:               make([]unlabelledParcelBody, 0, len(record.Parcels)),
	}
	for _, parcel := range record.Parcels {
		row := unlabelledParcelBody{ParcelID: parcel.Parcel.String(), CustomerParcelNumber: parcel.CustomerParcelNumber}
		if !parcel.StopRequestedAt.IsZero() {
			row.StopRequestedAt = instant(parcel.StopRequestedAt)
		}
		if last := parcel.LastTransaction; last != nil {
			row.LastTransaction = &lastLabelTransactionBody{
				TransactionID: last.TransactionID.String(), TransactionResult: last.State.String(), ChannelAccount: last.ChannelAccount,
				EstablishedAt: instant(last.EstablishedAt), ParcelAccepted: last.Accepted, ParcelIdentifier: last.Identifier,
				ParcelResultReason: last.Reason, FollowUpKinds: followUpKindNames(last.FollowUpKinds),
			}
		}
		if last := parcel.LastSelection; last != nil {
			row.LastSelection = &lastChannelSelectionBody{
				DecisionID: last.DecisionID.String(), Conclusion: last.Conclusion.String(), Mapping: last.Mapping, DecidedAt: instant(last.DecidedAt),
			}
		}
		body.Parcels = append(body.Parcels, row)
	}
	return body
}

// NewQueryUnlabelledShipmentsEndpoint 交回 GET /unlabelled-shipments，查询参数按 ports.UnlabelledShipmentPages 解码。空列表照常答
// UNLABELLED_SHIPMENTS_LISTED。
func NewQueryUnlabelledShipmentsEndpoint(intake ShipmentRequestViewsIntake, reader UnlabelledShipmentsReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeListQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		pageQuery, err := ports.UnlabelledShipmentPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListUnlabelledShipments(request.Context(), query.Scope, query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		entries := make([]unlabelledShipmentBody, 0, len(page.Rows))
		for _, record := range page.Rows {
			entries = append(entries, unlabelledShipmentBodyOf(record))
		}
		writeJSON(response, http.StatusOK, unlabelledShipmentsResponse{
			Outcome: outcomeUnlabelledShipmentsListed,
			Entries: entries,
			Page:    page.Page(query.Limit),
		})
	})
}
