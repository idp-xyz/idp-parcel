package postgres_test

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// Covers: node-operations「手工登记收寄」——收寄册照来源文档转写录入人与原件；设备上报的行两格都空。
func TestReviewCatalogueTranscribesWhoEnteredAManualReception(t *testing.T) {
	catalogue, receptions, _, transactor := newReviewCatalogue(t)
	ctx := t.Context()

	manual := formedRecord(t, "tenant-a", "manual-1")
	manual.RecordedAt = receivedAt.Add(2 * time.Minute)
	manual.Source = domain.DeliverySource{
		Unit:             manual.Intake.Unit(),
		Mark:             "SYN-MARK-MANUAL-1",
		Claim:            "RECEIVED",
		Evidence:         ref(t, domain.NewReceptionEvidenceReference, "SYN-SIGN-MANUAL-1"),
		DeliveredBy:      manual.Intake.DeliveredBy(),
		Node:             manual.Intake.Node(),
		OccurredAt:       receivedAt,
		EnteredBy:        "https://id.syn.example#SYN-CLERK",
		OriginalDocument: "SYN-COUNTER-SLIP-1",
	}
	device := formedRecord(t, "tenant-a", "device-1")
	device.RecordedAt = receivedAt.Add(time.Minute)
	saveReceptions(t, transactor, ctx, receptions, manual, device)

	rows, err := rowsOf(catalogue.ListReceptions(ctx, ref(t, domain.NewTenantID, "tenant-a"), customerscope.All(), 10, firstPage(t, ports.ReceptionPages)))
	if err != nil {
		t.Fatalf("上列收寄册：%v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("册面行数 = %d，want 2：%+v", len(rows), rows)
	}
	if rows[0].SourceID != "manual-1" || rows[0].EnteredBy != "https://id.syn.example#SYN-CLERK" || rows[0].OriginalDocument != "SYN-COUNTER-SLIP-1" {
		t.Fatalf("手工那行 = %+v", rows[0])
	}
	if rows[1].SourceID != "device-1" || rows[1].EnteredBy != "" || rows[1].OriginalDocument != "" {
		t.Fatalf("设备那行 = %+v", rows[1])
	}
}
