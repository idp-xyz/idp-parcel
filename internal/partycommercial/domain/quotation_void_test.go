package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func TestAQuotationVoidNeedsAReason(t *testing.T) {
	send := quotationSend(t, "")
	at := send.SentAt().Add(time.Hour)
	void := quotationVoid(t, send, "  有效期填错，已重新发出  ", at)
	if void.QuotationID() != send.ID() || void.Reason().Text() != "有效期填错，已重新发出" || void.VoidedBy().String() != "op-void" || !void.VoidedAt().Equal(at) {
		t.Fatal("没有指名这条发出，或原因、作废人、时刻没记下")
	}
	for _, reason := range []string{"", "  \n ", "填\u0007错"} {
		if _, err := domain.NewQuotationVoid(voidSpec(t, send, reason, at)); !errors.Is(err, domain.ErrQuotationNotAccepted) {
			t.Fatalf("原因 %q = %v，想要未受理", reason, err)
		}
	}
	if _, err := domain.NewQuotationVoid(voidSpec(t, send, "填错", time.Time{})); !errors.Is(err, domain.ErrInvalidQuotationVoid) {
		t.Fatalf("缺时刻 = %v", err)
	}
	again := voidSpec(t, send, "有效期填错，已重新发出", at.Add(time.Hour))
	again.VoidedBy = commercialValue(t, domain.NewOperatorSubjectReference, "op-other")
	replay, err := domain.NewQuotationVoid(again)
	if err != nil || !void.SameFact(replay) {
		t.Fatalf("换个人在别的时刻再交同一条，应当是同一件事：%v", err)
	}
	if void.SameFact(quotationVoid(t, send, "重复发出", at)) {
		t.Fatal("原因不同不是同一件事")
	}
}

func TestAVoidedQuotationReadsVoidedWhateverElseHappened(t *testing.T) {
	send := quotationSend(t, "")
	start, end := send.Validity().StartsAt(), send.Validity().EndsAt()
	void := quotationVoid(t, send, "重复发出", start)
	for name, now := range map[string]time.Time{"起点前": start.Add(-time.Microsecond), "有效期内": start, "终点": end} {
		reading, err := domain.ReadQuotation(send, domain.QuotationReadingFacts{Void: void, HasVoid: true, DraftWithdrawnNow: true}, now)
		if err != nil || reading.Status != domain.QuotationReadingVoided || reading.ReferencedDraftWithdrawn {
			t.Fatalf("%s = %+v, %v", name, reading, err)
		}
	}
	reply := quotationReply(t, send, domain.QuotationReplyAccepted, start, start, "SYN-EVIDENCE-01", "")
	if _, err := domain.ReadQuotation(send, domain.QuotationReadingFacts{Reply: reply, HasReply: true, Void: void, HasVoid: true}, start); err == nil {
		t.Fatal("同一条既有答复又有作废，不能挑一个当没看见")
	}
	if _, err := domain.ReadQuotation(send, domain.QuotationReadingFacts{HasVoid: true}, start); !errors.Is(err, domain.ErrInvalidQuotationVoid) {
		t.Fatalf("空的作废 = %v", err)
	}
}

func quotationVoid(t *testing.T, send domain.QuotationSend, reason string, at time.Time) domain.QuotationVoid {
	t.Helper()
	void, err := domain.NewQuotationVoid(voidSpec(t, send, reason, at))
	if err != nil {
		t.Fatal(err)
	}
	return void
}

func voidSpec(t *testing.T, send domain.QuotationSend, reason string, at time.Time) domain.QuotationVoidSpec {
	t.Helper()
	return domain.QuotationVoidSpec{
		QuotationID: send.ID(), Tenant: send.Tenant(), Reason: reason,
		VoidedBy: commercialValue(t, domain.NewOperatorSubjectReference, "op-void"), VoidedAt: at,
	}
}
