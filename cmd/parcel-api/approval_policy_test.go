package main

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	pppg "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pp "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	pcpg "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pc "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
)

func TestApprovalPolicyLifecycle(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	registry, err := aipg.NewOperatorRegistry(db)
	if err != nil {
		t.Fatal(err)
	}
	p := ai.ApprovalPolicies{Roster: registry, Books: map[string]ruleversion.Book{ai.CommercialApproval: pcpg.CommercialRuleVersions(db), ai.PriceCardApproval: pppg.PriceCardRuleVersions(db), ai.ReferenceReview: pppg.ReferenceRuleVersions(db)}}
	const tenant = "SYN-ADMIN"
	ctx := t.Context()
	if _, err := registry.ApprovalAccess(ctx, tenant); err != nil {
		t.Fatal(err)
	}
	change := func(actor string, c ai.ApprovalChange, want string) {
		t.Helper()
		subject, err := ai.NewOperatorSubject("https://syn.example.invalid", actor)
		if err != nil {
			t.Fatal(err)
		}
		var outcome string
		if err := db.Transactor().WithinTransaction(ctx, func(tx context.Context) error {
			var e error
			outcome, e = p.Change(tx, tenant, subject, c)
			return e
		}); err != nil || outcome != want {
			t.Fatalf("%s 得到 %s %v，预期 %s", c.RequestID, outcome, err, want)
		}
	}
	yes, no := true, false
	c := ai.ApprovalChange{RequestID: "syn-1", Action: "SUBMIT", Reason: "初始化", Items: []ai.PolicyItem{
		{Kind: ai.CommercialApproval, Distinct: &yes}, {Kind: ai.PriceCardApproval, Distinct: &yes, RequireRead: true}, {Kind: ai.ReferenceReview, Distinct: &no}}}
	change("SYN-A", c, "RECORDED")
	change("SYN-A", c, "ALREADY_REGISTERED")
	change("SYN-B", c, "CONTENT_CONFLICT")
	faces, err := p.DedicatedApprovals(ctx, tenant)
	if err != nil || !faces[ai.CapabilityCommercialApproval] || !faces[ai.CapabilityPriceCardApproval] || !faces[ai.CapabilityReferenceReview] {
		t.Fatal(faces, err)
	}
	c.RequestID = "syn-2"
	c.Items = c.Items[:2]
	c.Items[0].Version = 1
	c.Items[0].Distinct = &no
	change("SYN-A", c, "CONTENT_CONFLICT")
	c.Items = c.Items[:1]
	change("SYN-A", c, "RECORDED")
	review := ai.ApprovalChange{RequestID: "syn-3", Reason: "复核", Action: "APPROVE", Items: []ai.PolicyItem{{Kind: ai.CommercialApproval, Version: 2}}}
	change("SYN-A", review, "SELF_REVIEW")
	check := func(want int) {
		t.Helper()
		var got int
		if err := pool.QueryRow(ctx, "SELECT revision FROM party_commercial.active_publication_approval_duty_rule WHERE tenant_id=$1", tenant).Scan(&got); err != nil || got != want {
			t.Fatal(got, err)
		}
	}
	check(1)
	change("SYN-B", review, "RECORDED")
	change("SYN-B", review, "ALREADY_REGISTERED")
	check(2)
	future := time.Now().UTC().Add(time.Hour)
	c.Items[0].Version = 2
	c.Items[0].Distinct = &yes
	c.EffectiveAt = &future
	c.RequestID = "syn-4"
	change("SYN-A", c, "RECORDED")
	check(2)
	commercial, err := pcpg.NewApprovalDutyRules(db)
	if err != nil {
		t.Fatal(err)
	}
	pcTenant, _ := pc.NewTenantID(tenant)
	future = future.Truncate(time.Microsecond)
	for _, at := range []time.Time{future.Add(-time.Microsecond), future} {
		rule, found, err := commercial.LoadApprovalDutyRule(ctx, pcTenant, at)
		if err != nil || !found || rule.RequiresDistinctSubjects() != at.Equal(future) {
			t.Fatalf("生效边界 %s %v %v", at, rule, err)
		}
	}
	ppTenant, _ := pp.NewTenantID(tenant)
	cards, _ := pppg.NewPriceCardApprovalDutyRules(db)
	references, _ := pppg.NewReferenceReviewDutyRules(db)
	card, found, err := cards.LoadPriceCardApprovalDutyRule(ctx, ppTenant, future)
	if err != nil || !found || card.Revision() != 1 {
		t.Fatal(card, err)
	}
	ref, found, err := references.LoadReferenceReviewDutyRule(ctx, ppTenant, future)
	if err != nil || !found || ref.Revision() != 1 {
		t.Fatal(ref, err)
	}
	review.RequestID = "syn-5"
	review.Action = "CANCEL"
	review.Items[0].Version = 3
	// 撤回尚未提交时，另一笔审批事务即使已到预约时刻，也不能读到将被撤回的一版。
	actor, _ := ai.NewOperatorSubject("https://syn.example.invalid", "SYN-A")
	if err := db.Transactor().WithinTransaction(ctx, func(tx context.Context) error {
		outcome, err := p.Change(tx, tenant, actor, review)
		if err != nil || outcome != "RECORDED" {
			return fmt.Errorf("撤回结果 %s，错误 %v", outcome, err)
		}
		blocked := db.Transactor().WithinTransaction(ctx, func(other context.Context) error {
			q, e := db.RequireExecutor(other)
			if e != nil {
				return e
			}
			if _, e = q.Exec(other, "SET LOCAL lock_timeout='150ms'"); e != nil {
				return e
			}
			_, _, e = commercial.LoadApprovalDutyRule(other, pcTenant, future)
			return e
		})
		var pgErr *pgconn.PgError
		if !errors.As(blocked, &pgErr) || pgErr.Code != "55P03" {
			return fmt.Errorf("审批应等待撤回提交，实际 %v", blocked)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	active, found, err := commercial.LoadApprovalDutyRule(ctx, pcTenant, future)
	if err != nil || !found || active.Revision() != 2 {
		t.Fatal(active, err)
	}
	check(2)
	rows, err := p.History(ctx, tenant)
	if err != nil || len(rows[ai.CommercialApproval]) != 3 || rows[ai.CommercialApproval][2].State != "CANCELLED" {
		t.Fatal(rows, err)
	}
	other, err := p.History(ctx, "SYN-OTHER")
	if err != nil || len(other[ai.CommercialApproval]) != 0 {
		t.Fatal(other, err)
	}
}
