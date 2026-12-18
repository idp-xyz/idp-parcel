package main

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	pppg "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pcpg "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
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
	review.RequestID = "syn-5"
	review.Action = "CANCEL"
	review.Items[0].Version = 3
	change("SYN-A", review, "RECORDED")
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
