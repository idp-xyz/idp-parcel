package application_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// labelDocumentStoreDouble 记下落过的本体，按摘要答回。
type labelDocumentStoreDouble struct {
	stored     map[string]ports.LabelDocumentBody
	provenance map[string]ports.LabelDocumentProvenance
	storeCalls int
}

func newLabelDocumentStoreDouble() *labelDocumentStoreDouble {
	return &labelDocumentStoreDouble{stored: map[string]ports.LabelDocumentBody{}, provenance: map[string]ports.LabelDocumentProvenance{}}
}

func (store *labelDocumentStoreDouble) StoreLabelDocument(_ context.Context, _ domain.TenantID, body ports.LabelDocumentBody, provenance ports.LabelDocumentProvenance) (ports.StoredLabelDocument, error) {
	store.storeCalls++
	digest, err := domain.DigestLabelDocumentBody(body.Bytes)
	if err != nil {
		return ports.StoredLabelDocument{}, err
	}
	store.stored[digest.String()] = body
	store.provenance[digest.String()] = provenance
	locator, _ := domain.NewLabelDocumentLocator("double:" + digest.String())
	return ports.StoredLabelDocument{Digest: digest, Locator: locator}, nil
}

func (store *labelDocumentStoreDouble) FindLabelDocument(_ context.Context, _ domain.TenantID, digest domain.LabelDocumentDigest) (ports.LabelDocumentBody, bool, error) {
	body, found := store.stored[digest.String()]
	return body, found, nil
}

var _ ports.LabelDocumentStore = (*labelDocumentStoreDouble)(nil)

func newAttachFixture(t *testing.T) (*labelTransactionFixture, *application.AttachLabelDocumentHandler, *labelDocumentStoreDouble) {
	t.Helper()
	fixture := newLabelTransactionFixture(t)
	store := newLabelDocumentStoreDouble()
	handler, err := application.NewAttachLabelDocumentHandler(application.AttachLabelDocumentDeps{
		Documents: store,
		Steps:     fixture.handler,
		Clock:     fixedClock{at: handlerClockAt},
	})
	if err != nil {
		t.Fatalf("构造追加编排：%v", err)
	}
	return fixture, handler, store
}

func attachCommand(t *testing.T, fixture *labelTransactionFixture, id string, body []byte) application.AttachLabelDocumentCommand {
	t.Helper()
	return application.AttachLabelDocumentCommand{
		Tenant:         fixture.tenant,
		TransactionID:  mustValue(t, domain.NewLabelTransactionID, id),
		Role:           mustValue(t, domain.NewLabelDocumentRole, "LABEL"),
		Format:         mustValue(t, domain.NewLabelDocumentFormat, "PDF"),
		MediaType:      "application/pdf",
		Granularity:    domain.LabelDocumentPerParcel,
		CoveredParcels: fixture.parcels[:1],
		Body:           body,
		ObservedAt:     handlerClockAt.Add(time.Minute),
		Entry:          application.ManualLabelEntry{EnteredBy: "OPERATOR/SYN-OPERATOR-01", Original: "USPS-PORTAL/ORDER-7"},
	}
}

// Covers: ADR-0092 决定二的那个文件组件——本体经存放口落下、摘要由本体算出、定位符进载荷记录，读面上 BodyStored 为真；
// 录入人与原件随本体留痕。
func TestAttachingALabelDocumentStoresTheBodyAndRecordsItsLocator(t *testing.T) {
	fixture, handler, store := newAttachFixture(t)
	fixture.mustEstablish(t, "LT-1")
	fixture.mustSubmit(t, "LT-1")

	result, err := handler.Attach(context.Background(), attachCommand(t, fixture, "LT-1", []byte("%PDF-1.4 synthetic")))
	if err != nil {
		t.Fatalf("attach: %v", err)
	}
	if result.Outcome() != application.LabelTransactionApplied {
		t.Fatalf("outcome = %q, want APPLIED", result.Outcome())
	}
	transaction, _ := result.Transaction()
	documents := transaction.LabelDocuments()
	if len(documents) != 1 {
		t.Fatalf("载荷记录 %d 条，want 1", len(documents))
	}
	record := documents[0]
	expected, _ := domain.DigestLabelDocumentBody([]byte("%PDF-1.4 synthetic"))
	if record.Digest() != expected || !record.BodyStored() || record.Locator().String() != "double:"+expected.String() {
		t.Fatalf("记录 = %+v", record)
	}
	if body, found := store.stored[expected.String()]; !found || string(body.Bytes) != "%PDF-1.4 synthetic" || body.MediaType != "application/pdf" {
		t.Fatalf("本体没落进存放口：%+v", body)
	}
	if provenance := store.provenance[expected.String()]; provenance.EnteredBy != "OPERATOR/SYN-OPERATOR-01" || provenance.Original != "USPS-PORTAL/ORDER-7" || !provenance.StoredAt.Equal(handlerClockAt) {
		t.Fatalf("来历 = %+v", provenance)
	}
}

// Covers: 聚合不收`已建立`上的载荷（还没提交渠道，没有渠道会交回件）——这一格答`状态不允许`，且本体**不**落进存放口：
// 被拒的追加不该在存放口留下一个没人指着的孤本。
func TestAttachingBeforeSubmissionIsRefusedWithoutStoringTheBody(t *testing.T) {
	fixture, handler, store := newAttachFixture(t)
	fixture.mustEstablish(t, "LT-1")

	result, err := handler.Attach(context.Background(), attachCommand(t, fixture, "LT-1", []byte("%PDF-1.4 early")))
	if err != nil {
		t.Fatalf("attach: %v", err)
	}
	if result.Outcome() != application.LabelTransactionStepNotAdmitted {
		t.Fatalf("outcome = %q, want STATE_NOT_ADMITTED", result.Outcome())
	}
	if store.storeCalls != 0 {
		t.Fatal("被拒的追加仍把本体落进了存放口")
	}
}

// Covers: 空本体、只给了录入人没给原件、交易不在，都是`输入未受理`，存放口一次都不碰。
func TestAttachingWithAnIncompleteCommandIsNotAccepted(t *testing.T) {
	fixture, handler, store := newAttachFixture(t)
	fixture.mustEstablish(t, "LT-1")
	fixture.mustSubmit(t, "LT-1")

	empty := attachCommand(t, fixture, "LT-1", nil)
	halfProvenance := attachCommand(t, fixture, "LT-1", []byte("x"))
	halfProvenance.Entry.Original = ""
	unknown := attachCommand(t, fixture, "LT-9", []byte("x"))
	for name, command := range map[string]application.AttachLabelDocumentCommand{"empty body": empty, "half provenance": halfProvenance, "unknown transaction": unknown} {
		result, err := handler.Attach(context.Background(), command)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if result.Outcome() != application.LabelTransactionNotAccepted {
			t.Fatalf("%s: outcome = %q, want INPUT_NOT_ACCEPTED", name, result.Outcome())
		}
	}
	if store.storeCalls != 0 {
		t.Fatal("未受理的命令碰了存放口")
	}
}
