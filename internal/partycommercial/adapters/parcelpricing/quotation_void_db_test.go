package parcelpricing_test

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 真库：答复与作废各在一张表里，两边同时来只能留下一个。哪一边先提交算哪一边，后手答业务结论，不是库错误。
func TestAReplyAndAVoidAtTheSameTimeLeaveOnlyTheFirst(t *testing.T) {
	desk := newQuotationDesk(t)
	by := quoteValue(t, domain.NewOperatorSubjectReference, "https://id.syn.example/dex#SYN-OPERATOR-02")

	for _, voidFirst := range []bool{true, false} {
		planID := "SYN-PLAN-VOID-RACE-REPLY"
		if voidFirst {
			planID = "SYN-PLAN-VOID-RACE-VOID"
		}
		plan := desk.approve(t, planID, "12.00")
		sent, err := sendQuote(t, desk.db, desk.sender, quoteCommand(t, desk.tenant, desk.party, desk.entity, desk.sentAt, domain.QuotationPriceFromApprovedDraft, plan, plan.ContentDigest()))
		if err != nil || sent.Outcome != application.QuotationSent {
			t.Fatalf("发出 = %s %v", sent.Outcome, err)
		}
		var (
			voided  application.VoidQuotationResult
			replied application.RecordQuotationReplyResult
		)
		accept := replyCommand(t, sent, sent.Send.Validity().StartsAt().Add(time.Hour), by)
		retract := voidCommand(sent, by, "重复发出")
		void := func(txCtx context.Context) (handleErr error) {
			voided, handleErr = desk.voider.Handle(txCtx, retract)
			return handleErr
		}
		reply := func(txCtx context.Context) (handleErr error) {
			replied, handleErr = desk.recorder.Handle(txCtx, accept)
			return handleErr
		}
		first, second := reply, void
		wantVoid, wantReply := application.QuotationVoidAlreadyReplied, application.QuotationReplyRecorded
		if voidFirst {
			first, second = void, reply
			wantVoid, wantReply = application.QuotationVoidRecorded, application.QuotationReplyVoided
		}
		if firstErr, secondErr := raceQuotationTransactions(t, desk.pool, desk.db, first, second); firstErr != nil || secondErr != nil {
			t.Fatalf("作废先手 %v：先手 %v，后手 %v", voidFirst, firstErr, secondErr)
		}
		if voided.Outcome != wantVoid || replied.Outcome != wantReply {
			t.Fatalf("作废先手 %v：作废 %s，答复 %s", voidFirst, voided.Outcome, replied.Outcome)
		}
		_, voidKept, err := desk.voids.GetQuotationVoid(t.Context(), desk.tenant, sent.Send.ID())
		if err != nil || voidKept != voidFirst || replyExists(t, desk.replies, desk.tenant, sent.Send.ID()) == voidFirst {
			t.Fatalf("作废先手 %v：留下作废 %v，%v", voidFirst, voidKept, err)
		}
	}
}

func voidCommand(sent application.SendQuotationResult, by domain.OperatorSubjectReference, reason string) application.VoidQuotationCommand {
	return application.VoidQuotationCommand{
		Tenant: sent.Send.Tenant(), QuotationID: sent.Send.ID(), Reason: reason, VoidedBy: by, VoidedAt: sent.Send.SentAt().Add(time.Minute),
	}
}

func voidQuotation(t *testing.T, db *bentopg.DB, voider *application.VoidQuotationHandler, sent application.SendQuotationResult, by domain.OperatorSubjectReference, reason string) {
	t.Helper()
	mustQuotationTx(t, db, func(txCtx context.Context) error {
		result, err := voider.Handle(txCtx, voidCommand(sent, by, reason))
		if err == nil && result.Outcome != application.QuotationVoidRecorded {
			return errQuote(result.Outcome.String())
		}
		return err
	})
}
