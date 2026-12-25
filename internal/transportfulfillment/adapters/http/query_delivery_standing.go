package tfhttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件是查阅端点上按人要办的事收好的两册：一件货一行的派送状况，与一张单一行的交接单。

const (
	outcomeDeliveryStandingsListed = "DELIVERY_STANDINGS_LISTED"
	outcomeHandoverSheetsListed    = "HANDOVER_SHEETS_LISTED"
)

func serveDeliveryStandings(
	response http.ResponseWriter,
	request *http.Request,
	reader ReviewCatalogueReader,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListDeliveryStandings(request.Context(), tenant, customers, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]deliveryStandingBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, deliveryStandingBodyOf(row))
	}
	writeJSON(response, http.StatusOK, deliveryStandingListResponse{
		Outcome: outcomeDeliveryStandingsListed, Goods: bodies, Page: page.Page(limit), Facets: page.Facets,
	})
}

type deliveryStandingListResponse struct {
	Outcome string                 `json:"outcome"`
	Goods   []deliveryStandingBody `json:"goods"`
	Page    cataloguepage.Page     `json:"page"`
	Facets  cataloguepage.Facets   `json:"facets,omitempty"`
}

type deliveryStandingBody struct {
	Object       string                 `json:"object"`
	NextStep     string                 `json:"nextStep"`
	WaitingSince string                 `json:"waitingSince"`
	UpdatedAt    string                 `json:"updatedAt"`
	Segment      string                 `json:"segment,omitempty"`
	Carrier      string                 `json:"carrier,omitempty"`
	HandedTo     string                 `json:"handedTo,omitempty"`
	Left         *deliveryDepartureBody `json:"left,omitempty"`
	Pending      *deliveryPendingBody   `json:"pending,omitempty"`
	Task         *deliveryTaskBody      `json:"task,omitempty"`
	Attempts     int64                  `json:"attempts"`
	Attempt      *deliveryAttemptBody   `json:"attempt,omitempty"`
	Delivery     *effectiveDeliveryBody `json:"delivery,omitempty"`
}

type deliveryDepartureBody struct {
	Kind string `json:"kind"`
	At   string `json:"at"`
}

type deliveryPendingBody struct {
	Segment         string   `json:"segment"`
	Missing         []string `json:"missing"`
	FirstAnsweredAt string   `json:"firstAnsweredAt"`
	LastAskedAt     string   `json:"lastAskedAt"`
}

type deliveryTaskBody struct {
	Task       string `json:"task"`
	State      string `json:"state"`
	Place      string `json:"place"`
	WindowFrom string `json:"windowFrom"`
	WindowTo   string `json:"windowTo"`
	Conditions string `json:"conditions"`
	OpenedAt   string `json:"openedAt"`
	OpenedBy   string `json:"openedBy,omitempty"`
}

type deliveryAttemptBody struct {
	Attempt     string           `json:"attempt"`
	Task        string           `json:"task"`
	ExecutedBy  string           `json:"executedBy"`
	Place       string           `json:"place"`
	PlannedFrom string           `json:"plannedFrom"`
	PlannedTo   string           `json:"plannedTo"`
	ArrivedAt   string           `json:"arrivedAt"`
	Evidence    string           `json:"evidence"`
	Outcome     string           `json:"outcome"`
	Basis       string           `json:"basis,omitempty"`
	Source      string           `json:"source,omitempty"`
	OccurredAt  string           `json:"occurredAt"`
	ConfirmedAt string           `json:"confirmedAt,omitempty"`
	ConfirmedBy string           `json:"confirmedBy,omitempty"`
	ManualEntry *manualEntryBody `json:"manualEntry,omitempty"`
}

func deliveryStandingBodyOf(row ports.DeliveryStandingRow) deliveryStandingBody {
	body := deliveryStandingBody{
		Object: row.Object, NextStep: string(row.NextStep), WaitingSince: rfc3339(row.WaitingSince), UpdatedAt: rfc3339(row.UpdatedAt),
		Segment: row.Segment, Carrier: row.Carrier, HandedTo: row.HandedTo, Attempts: row.Attempts,
	}
	if left := row.Left; left != nil {
		body.Left = &deliveryDepartureBody{Kind: left.Kind, At: rfc3339(left.At)}
	}
	if pending := row.Pending; pending != nil {
		body.Pending = &deliveryPendingBody{
			Segment: pending.Segment, Missing: append([]string{}, pending.Missing...),
			FirstAnsweredAt: rfc3339(pending.FirstAnsweredAt), LastAskedAt: rfc3339(pending.LastAskedAt),
		}
	}
	if task := row.Task; task != nil {
		body.Task = &deliveryTaskBody{
			Task: task.Task, State: task.State, Place: task.Place, WindowFrom: rfc3339(task.WindowFrom), WindowTo: rfc3339(task.WindowTo),
			Conditions: task.Conditions, OpenedAt: rfc3339(task.OpenedAt), OpenedBy: task.OpenedBy,
		}
	}
	if attempt := row.Attempt; attempt != nil {
		body.Attempt = &deliveryAttemptBody{
			Attempt: attempt.Attempt, Task: attempt.Task, ExecutedBy: attempt.ExecutedBy, Place: attempt.Place,
			PlannedFrom: rfc3339(attempt.PlannedFrom), PlannedTo: rfc3339(attempt.PlannedTo), ArrivedAt: rfc3339(attempt.ArrivedAt),
			Evidence: attempt.Evidence, Outcome: attempt.Outcome, Basis: attempt.Basis, Source: attempt.Source,
			OccurredAt: rfc3339(attempt.OccurredAt), ConfirmedAt: optionalInstant(attempt.ConfirmedAt), ConfirmedBy: attempt.ConfirmedBy,
			ManualEntry: manualEntryBodyOf(attempt.ManualEntry),
		}
	}
	if delivery := row.Delivery; delivery != nil {
		signed := effectiveDeliveryBodyOf(*delivery)
		body.Delivery = &signed
	}
	return body
}

func serveHandoverSheets(
	response http.ResponseWriter,
	request *http.Request,
	reader ReviewCatalogueReader,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListHandoverSheets(request.Context(), tenant, customers, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]handoverSheetBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, handoverSheetBody{
			Scope: row.Scope, Standing: row.Standing, JudgedAt: rfc3339(row.JudgedAt),
			Objects: row.Objects, HandedOver: row.HandedOver, Refused: row.Refused, Pending: row.Pending,
			ReleasedBy: append([]string{}, row.ReleasedBy...), ReceivedBy: append([]string{}, row.ReceivedBy...),
			ReleasingNodes: append([]string{}, row.ReleasingNodes...), ReceivingNodes: append([]string{}, row.ReceivingNodes...),
			OnwardNodes: append([]string{}, row.OnwardNodes...), ServiceActions: append([]string{}, row.ServiceActions...),
			Segments: append([]string{}, row.Segments...), EnteredBy: append([]string{}, row.EnteredBy...),
			Originals: append([]string{}, row.Originals...),
		})
	}
	writeJSON(response, http.StatusOK, handoverSheetListResponse{
		Outcome: outcomeHandoverSheetsListed, Sheets: bodies, Page: page.Page(limit), Facets: page.Facets,
	})
}

type handoverSheetListResponse struct {
	Outcome string               `json:"outcome"`
	Sheets  []handoverSheetBody  `json:"sheets"`
	Page    cataloguepage.Page   `json:"page"`
	Facets  cataloguepage.Facets `json:"facets,omitempty"`
}

type handoverSheetBody struct {
	Scope          string   `json:"scope"`
	Standing       string   `json:"standing"`
	JudgedAt       string   `json:"judgedAt"`
	Objects        int64    `json:"objects"`
	HandedOver     int64    `json:"handedOver"`
	Refused        int64    `json:"refused"`
	Pending        int64    `json:"pending"`
	ReleasedBy     []string `json:"releasedBy"`
	ReceivedBy     []string `json:"receivedBy"`
	ReleasingNodes []string `json:"releasingNodes"`
	ReceivingNodes []string `json:"receivingNodes"`
	OnwardNodes    []string `json:"onwardNodes"`
	ServiceActions []string `json:"serviceActions"`
	Segments       []string `json:"segments"`
	EnteredBy      []string `json:"enteredBy"`
	Originals      []string `json:"originals"`
}
