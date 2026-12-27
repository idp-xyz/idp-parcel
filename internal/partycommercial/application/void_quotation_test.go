package application_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

func TestVoidingAQuotationStopsFurtherReplies(t *testing.T) {
	book := newReplyBook(t)
	voider := book.voider(t)
	sent := book.sendOne(t)
	inside := sent.Send.Validity().StartsAt().Add(time.Hour)

	blank := book.voidCommand(t, sent, "  ")
	if result, err := voider.Handle(context.Background(), blank); err != nil || result.Outcome != application.QuotationVoidNotAccepted || book.voids.appends != 0 {
		t.Fatalf("没写原因 = %s %v，行 %d", result.Outcome, err, book.voids.appends)
	}
	missing := book.voidCommand(t, sent, "填错")
	missing.QuotationID = commercialAppValue(t, domain.NewQuotationID, "QTS-MISSING")
	if result, err := voider.Handle(context.Background(), missing); err != nil || result.Outcome != application.QuotationVoidNotFound || book.voids.appends != 0 {
		t.Fatalf("没有这条 = %s %v，行 %d", result.Outcome, err, book.voids.appends)
	}

	voided, err := voider.Handle(context.Background(), book.voidCommand(t, sent, "有效期填错"))
	if err != nil || voided.Outcome != application.QuotationVoidRecorded || voided.Void.VoidedBy().String() != "op-void" || book.voids.appends != 1 {
		t.Fatalf("作废 = %s %v，行 %d", voided.Outcome, err, book.voids.appends)
	}
	again := book.voidCommand(t, sent, "有效期填错")
	again.VoidedBy = commercialAppValue(t, domain.NewOperatorSubjectReference, "op-other")
	if result, err := voider.Handle(context.Background(), again); err != nil || result.Outcome != application.QuotationVoidReplay || result.Void.VoidedBy().String() != "op-void" {
		t.Fatalf("同一条再交 = %s %v，作废人 %s", result.Outcome, err, result.Void.VoidedBy())
	}
	if result, err := voider.Handle(context.Background(), book.voidCommand(t, sent, "重复发出")); err != nil || result.Outcome != application.QuotationVoidAlreadyVoided || result.Void.Reason().Text() != "有效期填错" || book.voids.appends != 1 {
		t.Fatalf("换原因再交 = %s %v，原因 %s", result.Outcome, err, result.Void.Reason().Text())
	}

	// 草稿也撤下、客户时刻也在有效期外时，仍说作废：那才是这一条不能再答复的缘由。
	book.prices.facts["PLAN"] = standingFact(ports.QuotedPriceWithdrawn)
	for _, at := range []time.Time{inside, sent.Send.Validity().EndsAt()} {
		if result, err := book.recorder.Handle(context.Background(), book.accept(t, sent, at)); err != nil || result.Outcome != application.QuotationReplyVoided || book.replies.appends != 0 {
			t.Fatalf("作废之后答复 = %s %v，行 %d", result.Outcome, err, book.replies.appends)
		}
	}
	reading, err := book.reader.Get(context.Background(), book.tenant, sent.Send.ID(), inside)
	if err != nil || reading.Status != domain.QuotationReadingVoided || reading.Conclusion != "已作废" || !reading.HasVoid || !reading.Send.SameFact(sent.Send) {
		t.Fatalf("读法 = %s %s %v", reading.Status, reading.Conclusion, err)
	}
}

func TestARepliedQuotationCannotBeVoided(t *testing.T) {
	book := newReplyBook(t)
	sent := book.sendOne(t)
	if _, err := book.recorder.Handle(context.Background(), book.accept(t, sent, sent.Send.Validity().StartsAt())); err != nil {
		t.Fatal(err)
	}
	result, err := book.voider(t).Handle(context.Background(), book.voidCommand(t, sent, "想收回"))
	if err != nil || result.Outcome != application.QuotationVoidAlreadyReplied || book.voids.appends != 0 {
		t.Fatalf("已有答复 = %s %v，行 %d", result.Outcome, err, book.voids.appends)
	}
}

// 作废的报价单仍能下载留底，封面与文件名写明作废；原因是内部的话，不出现在给客户看的文件里。
func TestAVoidedQuotationWorkbookSaysSo(t *testing.T) {
	book := newReplyBook(t)
	sent := book.sendOne(t)
	before, err := book.exporter.Handle(context.Background(), book.tenant, sent.Send.ID(), time.UTC)
	if err != nil || before.Outcome != application.QuotationExportReady || bytesContain(before.Body, "已作废") || bytesContain(before.Body, "线路") {
		t.Fatalf("作废前 = %s %v", before.Outcome, err)
	}
	if _, err := book.voider(t).Handle(context.Background(), book.voidCommand(t, sent, "底价算错")); err != nil {
		t.Fatal(err)
	}
	after, err := book.exporter.Handle(context.Background(), book.tenant, sent.Send.ID(), time.UTC)
	if err != nil || after.Outcome != application.QuotationExportReady || !bytesContain(after.Body, "已作废") || bytesContain(after.Body, "底价算错") {
		t.Fatalf("作废后 = %s %v", after.Outcome, err)
	}
	if after.FileName != "rate-sheet-"+sent.Send.ID().String()+"-VOIDED.xlsx" {
		t.Fatalf("文件名 = %s", after.FileName)
	}
}

func (book *replyBook) voider(t *testing.T) *application.VoidQuotationHandler {
	t.Helper()
	voider, err := application.NewVoidQuotationHandler(book.store, book.voids)
	if err != nil {
		t.Fatal(err)
	}
	return voider
}

func (book *replyBook) voidCommand(t *testing.T, sent application.SendQuotationResult, reason string) application.VoidQuotationCommand {
	t.Helper()
	return application.VoidQuotationCommand{
		Tenant: book.tenant, QuotationID: sent.Send.ID(), Reason: reason,
		VoidedBy: commercialAppValue(t, domain.NewOperatorSubjectReference, "op-void"),
		VoidedAt: sent.Send.SentAt().Add(time.Hour),
	}
}

type fakeVoidStore struct {
	rows    map[string]domain.QuotationVoid
	replies *fakeReplyStore
	appends int
}

func (store *fakeVoidStore) AppendQuotationVoid(ctx context.Context, void domain.QuotationVoid) (ports.QuotationVoidAppendOutcome, error) {
	if store.replies != nil {
		if _, replied, _ := store.replies.GetQuotationReply(ctx, void.Tenant(), void.QuotationID()); replied {
			return ports.QuotationVoidAppendReplied, nil
		}
	}
	if existing, found, _ := store.GetQuotationVoid(ctx, void.Tenant(), void.QuotationID()); found {
		if existing.SameFact(void) {
			return ports.QuotationVoidAppendReplay, nil
		}
		return ports.QuotationVoidAppendConflict, nil
	}
	if store.rows == nil {
		store.rows = map[string]domain.QuotationVoid{}
	}
	store.rows[void.Tenant().String()+"/"+void.QuotationID().String()] = void
	store.appends++
	return ports.QuotationVoidAppended, nil
}

func (store *fakeVoidStore) GetQuotationVoid(_ context.Context, tenant domain.TenantID, id domain.QuotationID) (domain.QuotationVoid, bool, error) {
	void, found := store.rows[tenant.String()+"/"+id.String()]
	return void, found, nil
}
