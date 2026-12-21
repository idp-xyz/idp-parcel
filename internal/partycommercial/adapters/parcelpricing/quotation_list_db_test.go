package parcelpricing_test

import (
	"context"
	"testing"
	"time"

	pricingpostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/pricecardtemplate"
	quotedprice "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/parcelpricing"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

func listQuotes(
	t *testing.T,
	store *pcpostgres.QuotationSends,
	tenant domain.TenantID,
	raw string,
	now time.Time,
	withdrawn []ports.QuotedPlanReference,
) cataloguepage.Result[ports.QuotationSendRow] {
	t.Helper()
	query, err := ports.QuotationSendPages.DecodeRaw(raw)
	if err != nil {
		t.Fatal(err)
	}
	limit := 100
	if query.PageSize > 0 {
		limit = query.PageSize
	}
	page, err := store.ListQuotationSends(t.Context(), tenant, ports.QuotationSendListing{
		Now: now, WithdrawnDrafts: withdrawn, Limit: limit, Page: query,
	})
	if err != nil {
		t.Fatal(err)
	}
	return page
}

// 列表上的状态要与单条读法一字不差，筛选与各状态的条数也要对得上同一判断：两边任一边改了先后或端点，这里就断。
func TestQuotationListStatusAgreesWithTheDomain(t *testing.T) {
	db := newQuotationDB(t)
	tenant := quoteValue(t, domain.NewTenantID, "SYN-TENANT-01")
	party := quoteValue(t, domain.NewPartyID, "SYN-PARTY-SHIPPER-01")
	entity := quoteValue(t, domain.NewLegalEntityReference, "SYN-LE-01")
	sentAt := time.Date(2026, 11, 23, 4, 0, 0, 0, time.UTC)
	mustQuotationTx(t, db, func(txCtx context.Context) error {
		return saveQuotationIdentities(txCtx, db, tenant, party, entity, sentAt.Add(-24*time.Hour))
	})
	drafts := must(pricingpostgres.NewPriceCardDrafts(db))(t)
	cards := must(pricingpostgres.NewPriceCards(db))(t)
	prices := must(quotedprice.NewQuotedPrices(drafts, cards, pricecardtemplate.Reader{}))(t)
	sends := must(pcpostgres.NewQuotationSends(db))(t)
	replies := must(pcpostgres.NewQuotationReplies(db))(t)
	voids := must(pcpostgres.NewQuotationVoids(db))(t)
	voider := must(application.NewVoidQuotationHandler(sends, voids))(t)
	identities := must(pcpostgres.NewPartyIdentityRegistrations(db))(t)
	sender := must(application.NewSendQuotationHandler(prices, identities, sends))(t)
	recorder := must(application.NewRecordQuotationReplyHandler(sends, replies, voids, prices))(t)
	reader := must(application.NewReadQuotationHandler(sends, replies, voids, prices, nil, nil))(t)
	withdrawnDrafts := must(quotedprice.NewWithdrawnDrafts(drafts))(t)
	lister := must(application.NewQueryQuotationSendsHandler(sends, withdrawnDrafts))(t)
	by := quoteValue(t, domain.NewOperatorSubjectReference, "https://id.syn.example/dex#SYN-OPERATOR-02")

	inside := sentAt.Add(time.Hour)
	reply := func(sent application.SendQuotationResult, decision domain.QuotationReplyDecision, reason string) {
		t.Helper()
		command := replyCommand(t, sent, inside, by)
		command.Decision, command.RejectionReason = decision, reason
		if result, err := recordReply(t, db, recorder, command); err != nil || result.Outcome != application.QuotationReplyRecorded {
			t.Fatalf("答复 = %s %v", result.Outcome, err)
		}
	}
	send := func(planID string, offset time.Duration) (application.SendQuotationResult, func()) {
		t.Helper()
		sent, approved := sendApproved(t, db, drafts, sender, tenant, party, entity, sentAt.Add(offset), planID, "12.00", planID+".xlsx", "SYN-AUTH-"+planID)
		return sent, func() {
			mustQuotationTx(t, db, func(txCtx context.Context) error {
				_, err := drafts.AdvancePriceCardDraft(txCtx, quoteWithdraw(t, approved, sentAt.Add(time.Minute)))
				return err
			})
		}
	}
	quiet, _ := send("SYN-PLAN-LIST-QUIET", 0)
	accepted, _ := send("SYN-PLAN-LIST-ACCEPTED", time.Second)
	reply(accepted, domain.QuotationReplyAccepted, "")
	acceptedThenGone, withdrawAccepted := send("SYN-PLAN-LIST-ACCEPTED-GONE", 2*time.Second)
	reply(acceptedThenGone, domain.QuotationReplyAccepted, "")
	withdrawAccepted()
	rejected, _ := send("SYN-PLAN-LIST-REJECTED", 3*time.Second)
	reply(rejected, domain.QuotationReplyRejected, "偏远附加费偏高")
	voidedThenGone, withdrawVoided := send("SYN-PLAN-LIST-VOIDED", 3500*time.Millisecond)
	voidQuotation(t, db, voider, voidedThenGone, by, "有效期填错")
	withdrawVoided()
	gone, withdrawGone := send("SYN-PLAN-LIST-GONE", 4*time.Second)
	withdrawGone()

	const everyRow = 6
	endsAt := quiet.Send.Validity().EndsAt()
	for _, item := range []struct {
		name  string
		now   time.Time
		quiet domain.QuotationReadingStatus
	}{
		{"起点前", quiet.Send.Validity().StartsAt().Add(-time.Microsecond), domain.QuotationReadingNotYetValid},
		{"起点", quiet.Send.Validity().StartsAt(), domain.QuotationReadingPending},
		{"终点前", endsAt.Add(-time.Microsecond), domain.QuotationReadingPending},
		{"终点", endsAt, domain.QuotationReadingExpired},
	} {
		t.Run(item.name, func(t *testing.T) {
			query := must(ports.QuotationSendPages.DecodeRaw(""))(t)
			list, err := lister.List(t.Context(), tenant, 100, query, item.now)
			if err != nil || len(list.Rows) != everyRow || list.Total != everyRow {
				t.Fatalf("列表 %d 行，共 %d %v", len(list.Rows), list.Total, err)
			}
			tally := map[string]int64{}
			for _, row := range list.Rows {
				one, err := reader.Get(t.Context(), tenant, row.Send.ID(), item.now)
				if err != nil {
					t.Fatal(err)
				}
				if one.Status != row.Reading.Status || one.ReferencedDraftWithdrawn != row.Reading.ReferencedDraftWithdrawn {
					t.Fatalf("%s：列表 %s，单条 %s", row.Send.PlanID(), row.Reading.Status, one.Status)
				}
				if row.Send.ID() == quiet.Send.ID() && row.Reading.Status != item.quiet {
					t.Fatalf("没答复的那一条 = %s，想要 %s", row.Reading.Status, item.quiet)
				}
				tally[row.Reading.Status.String()]++
				filtered, err := lister.List(t.Context(), tenant, 100, must(ports.QuotationSendPages.DecodeRaw("status="+row.Reading.Status.String()))(t), item.now)
				if err != nil {
					t.Fatal(err)
				}
				inFilter := false
				for _, candidate := range filtered.Rows {
					inFilter = inFilter || candidate.Send.ID() == row.Send.ID()
					if candidate.Reading.Status != row.Reading.Status {
						t.Fatalf("按 %s 筛出了 %s", row.Reading.Status, candidate.Reading.Status)
					}
				}
				if !inFilter {
					t.Fatalf("按 %s 筛不出 %s", row.Reading.Status, row.Send.PlanID())
				}
			}
			for _, count := range list.Facets["status"] {
				if count.Count != tally[count.Value] {
					t.Fatalf("%s 记了 %d 条，行上 %d 条", count.Value, count.Count, tally[count.Value])
				}
			}
		})
	}

	withdrawn, err := withdrawnDrafts.ListWithdrawnQuotedDrafts(t.Context(), tenant)
	if err != nil || len(withdrawn) != 3 {
		t.Fatalf("已撤下的草稿 %d 版 %v", len(withdrawn), err)
	}
	found := listQuotes(t, sends, tenant, "q=list-rejected", inside, withdrawn)
	if len(found.Rows) != 1 || found.Rows[0].Reply.RejectionReason().Text() != "偏远附加费偏高" {
		t.Fatalf("按价格表检索到 %d 行", len(found.Rows))
	}
	if rows := listQuotes(t, sends, tenant, "status=VOIDED", inside, withdrawn).Rows; len(rows) != 1 || !rows[0].HasVoid || rows[0].Void.Reason().Text() != "有效期填错" || rows[0].Void.VoidedBy() != by {
		t.Fatalf("已作废的 %d 行", len(rows))
	}
	if rows := listQuotes(t, sends, tenant, "planId="+gone.Send.PlanID(), inside, withdrawn).Rows; len(rows) != 1 || rows[0].Reading.Status != domain.QuotationReadingPriceWithdrawn {
		t.Fatalf("撤下的那一版 = %d 行", len(rows))
	}
	if other := listQuotes(t, sends, quoteValue(t, domain.NewTenantID, "SYN-TENANT-02"), "", inside, withdrawn); other.Total != 0 {
		t.Fatalf("别的租户看到了 %d 行", other.Total)
	}

	first := listQuotes(t, sends, tenant, "pageSize=20", inside, withdrawn)
	if first.Next != "" || first.Rows[0].Send.ID() != gone.Send.ID() || first.Rows[everyRow-1].Send.ID() != quiet.Send.ID() {
		t.Fatal("缺省次序应当是新发出的在前")
	}
	var walked []string
	cursor := ""
	for range everyRow {
		query := must(ports.QuotationSendPages.DecodeRaw(cursor))(t)
		page, err := sends.ListQuotationSends(t.Context(), tenant, ports.QuotationSendListing{Now: inside, WithdrawnDrafts: withdrawn, Limit: 2, Page: query})
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range page.Rows {
			walked = append(walked, row.Send.PlanID())
		}
		if page.Next == "" {
			break
		}
		cursor = "after=" + page.Next
	}
	if len(walked) != everyRow || walked[0] != gone.Send.PlanID() || walked[everyRow-1] != quiet.Send.PlanID() {
		t.Fatalf("翻页走过 %v", walked)
	}
}

func must[T any](value T, err error) func(*testing.T) T {
	return func(t *testing.T) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
}
