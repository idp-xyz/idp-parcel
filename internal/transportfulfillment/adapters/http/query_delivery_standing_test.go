package tfhttp_test

import (
	"net/http"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// Covers: 派送状况逐字段透出——任务没建成的、等结果的、结果待确认的、签收又撤销的、离开派送段的；没有的格整个缺席。答复体与契约夹具
// 逐字节一致。
func TestTheDeliveryStandingRegistryTranscribesEachParcel(t *testing.T) {
	at := time.Date(2026, 8, 20, 2, 0, 0, 0, time.UTC)
	later := at.Add(2 * time.Hour)
	task := &ports.DeliveryTaskRow{
		Task: "SYN-TASK-1", State: "OPEN", Place: "SYN-PLACE-1", WindowFrom: at, WindowTo: at.Add(4 * time.Hour), Conditions: "SYN-COND-1",
		OpenedAt: at, OpenedBy: "OPERATOR/https://id.syn.example#SYN-OPERATOR-1",
	}
	attempt := func(outcome string) ports.DeliveryAttemptRow {
		return ports.DeliveryAttemptRow{
			Attempt: "SYN-ATT-1", Task: "SYN-TASK-1", ExecutedBy: "SYN-COURIER-1", Place: "SYN-PLACE-1", PlannedFrom: at,
			PlannedTo: at.Add(4 * time.Hour), ArrivedAt: at.Add(time.Hour), Evidence: "SYN-EVIDENCE-1", Outcome: outcome, OccurredAt: at.Add(time.Hour),
		}
	}
	unsure := attempt("PENDING_CONFIRMATION")
	unsure.Basis, unsure.Source = "SYN-CONFLICT-1", "SYN-SOURCE-1"
	unsure.ManualEntry = &ports.ManualEntryNote{EnteredBy: "SYN-OPERATOR-1", Original: "SYN-SHEET-1", EnteredAt: later}
	confirmed := attempt("DELIVERED")
	confirmed.Source, confirmed.ConfirmedAt, confirmed.ConfirmedBy = "SYN-SOURCE-2", &later, "SYN-OPERATOR-1"
	reader := &stubReviewCatalogue{
		facets: cataloguepage.Facets{"nextStep": {{Value: "OPEN_TASK", Count: 1}, {Value: "RECORD_RESULT", Count: 1}}},
		standings: []ports.DeliveryStandingRow{
			{Object: "SYN-PARCEL-1", NextStep: ports.DeliveryOpenTask, WaitingSince: at, UpdatedAt: later, Segment: "SYN-SEG-1", Carrier: "SYN-CARRIER-1", HandedTo: "SYN-CARRIER-1",
				Pending: &ports.DeliveryPendingRow{Segment: "SYN-SEG-1", Missing: []string{"DELIVERY_WINDOW"}, FirstAnsweredAt: at, LastAskedAt: later}},
			{Object: "SYN-PARCEL-2", NextStep: ports.DeliveryRecordResult, WaitingSince: at, UpdatedAt: at, Task: task},
			{Object: "SYN-PARCEL-3", NextStep: ports.DeliveryConfirmResult, WaitingSince: at, UpdatedAt: later, Task: task, Attempts: 1, Attempt: &unsure},
			{Object: "SYN-PARCEL-4", NextStep: ports.DeliveryRedeliver, WaitingSince: later, UpdatedAt: later, Task: task, Attempts: 2, Attempt: &confirmed,
				Delivery: &ports.EffectiveDeliveryCatalogueRow{
					Object: "SYN-PARCEL-4", Attempt: "SYN-ATT-1", Version: "SYN-DRV-1", Place: "SYN-PLACE-1", Method: "SYN-METHOD-1", Recipient: "SYN-RECIPIENT-1",
					Proof: "SYN-POD-1", OccurredAt: at.Add(time.Hour), RecordedAt: later, GateReading: "NOT_GUARDED",
					Revocation: &ports.DeliveryRevocation{RevokedAt: later, Reason: "SYN-WRONG-DOOR", Original: "SYN-LETTER-1", RevokedBy: "SYN-OPERATOR-1", RecordedAt: later},
				}},
			{Object: "SYN-PARCEL-5", NextStep: ports.DeliveryNone, WaitingSince: later, UpdatedAt: later, Segment: "SYN-SEG-1",
				Left: &ports.DeliveryDepartureRow{Kind: ports.DeliveryDepartureVoided, At: later}},
		},
	}
	answer := serveGet(recordsEndpoint(reader), "/transport-fulfillment-records?registry=delivery-standing&nextStep=OPEN_TASK&object=SYN-PARCEL-1")
	if answer.Code != http.StatusOK || reader.gotTenant == "" {
		t.Fatalf("status = %d tenant = %q body = %s", answer.Code, reader.gotTenant, answer.Body.String())
	}
	assertContractFixture(t, "delivery_standings.json", answer.Body.Bytes())
	if refused := serveGet(recordsEndpoint(reader), "/transport-fulfillment-records?registry=delivery-standing&nextStep=WHATEVER"); refused.Code != http.StatusBadRequest {
		t.Errorf("词表以外的一步 status = %d，应为 400", refused.Code)
	}
}

// Covers: 交接单一张一行，各列不重复的值照列；一样都没有的列是空列不是缺席。答复体与契约夹具逐字节一致。
func TestTheHandoverSheetRegistryTranscribesEachSheet(t *testing.T) {
	at := time.Date(2026, 8, 20, 2, 0, 0, 0, time.UTC)
	reader := &stubReviewCatalogue{
		facets: cataloguepage.Facets{"standing": {{Value: "PENDING_CONFIRMATION", Count: 1}, {Value: "HANDED_OVER", Count: 1}}},
		sheets: []ports.HandoverSheetRow{
			{Scope: "SYN-SHEET-1", Standing: ports.HandoverSheetHandedOver, JudgedAt: at, Objects: 2, HandedOver: 2,
				ReleasedBy: []string{"SYN-NODE-1"}, ReceivedBy: []string{"SYN-CARRIER-1"}, ReleasingNodes: []string{"SYN-NODE-1"},
				OnwardNodes: []string{"SYN-NODE-2"}, ServiceActions: []string{"LINEHAUL"}, Segments: []string{"SYN-SEG-1"},
				EnteredBy: []string{"SYN-OPERATOR-1"}, Originals: []string{"SYN-PAPER-1"}},
			{Scope: "SYN-SHEET-2", Standing: ports.HandoverSheetPending, JudgedAt: at, Objects: 3, HandedOver: 1, Refused: 1, Pending: 1,
				ReleasedBy: []string{"SYN-CARRIER-1"}, ReceivedBy: []string{"SYN-CARRIER-2", "SYN-NODE-2"}},
		},
	}
	answer := serveGet(recordsEndpoint(reader), "/transport-fulfillment-records?registry=handover-sheet")
	if answer.Code != http.StatusOK || reader.gotTenant == "" {
		t.Fatalf("status = %d tenant = %q body = %s", answer.Code, reader.gotTenant, answer.Body.String())
	}
	assertContractFixture(t, "handover_sheets.json", answer.Body.Bytes())
}
