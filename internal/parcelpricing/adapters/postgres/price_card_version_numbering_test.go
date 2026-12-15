package postgres_test

import (
	"context"
	"slices"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 版本号占用对真实 PostgreSQL——版本册上的各版占号；草稿册里已批准与已撤下的占号、还能替换的不占；发布了的草稿与
// 它发布出来的那一版不重复数；别的方案与别的租户读不进来；没有任何一版的方案两格皆空。夹具全部为 SYN 合成值（S 级）。
func TestPriceCardVersionLabelsSeparateHeldNumbersFromReplaceableDrafts(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	catalogue, err := adapter.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatalf("构造目录读面：%v", err)
	}
	cards, err := adapter.NewPriceCards(db)
	if err != nil {
		t.Fatalf("构造价卡仓储：%v", err)
	}
	drafts, err := adapter.NewPriceCardDrafts(db)
	if err != nil {
		t.Fatalf("构造草稿册：%v", err)
	}
	transactor := db.Transactor()
	ctx := t.Context()
	const planID = "SYN-PLAN-NUMBERING-01"
	source := draftSourceOf(t, "card.xlsx", catalogSourceSHA)

	submit := func(tenant, plan, version string) {
		t.Helper()
		draft := validatedDraftOf(t, tenant, catalogPlan(t, plan, version, domain.PricingDirectionBuy, "30"), source, draftAt)
		inCatalogTx(t, transactor, ctx, func(txCtx context.Context) error {
			_, submitErr := drafts.SubmitDraft(txCtx, draft)
			return submitErr
		})
	}
	advance := func(version, status, extra string) {
		t.Helper()
		tag, execErr := pool.Exec(ctx,
			`UPDATE parcel_pricing.price_card_draft
			    SET status = $3, approver = 'https://id.syn.example/dex#SYN-APPROVER', approved_at = submitted_at`+extra+`
			  WHERE tenant_id = 'SYN-TENANT-01' AND plan_id = $1 AND plan_version = $2`,
			planID, version, status)
		if execErr != nil || tag.RowsAffected() != 1 {
			t.Fatalf("推进 %s 到 %s：%v（%d 行）", version, status, execErr, tag.RowsAffected())
		}
	}

	// v1：登记在版本册上，草稿册里也留着发布了的那一份——只数一次。
	registerCard(t, cards, transactor, ctx, cardRegistration(t, "SYN-TENANT-01", catalogPlan(t, planID, "v1", domain.PricingDirectionBuy, "30")))
	submit("SYN-TENANT-01", planID, "v1")
	advance("v1", "PUBLISHED", ", published_at = submitted_at")
	// v2 已批准、v3 已撤下：都占号。v4 只是已校验：不占。
	submit("SYN-TENANT-01", planID, "v2")
	advance("v2", "APPROVED", "")
	submit("SYN-TENANT-01", planID, "v3")
	advance("v3", "WITHDRAWN", ", withdrawn_by = 'https://id.syn.example/dex#SYN-APPROVER', withdrawn_at = submitted_at, withdrawal_reason = '价格录错'")
	submit("SYN-TENANT-01", planID, "v4")
	// 别的方案、别的租户。
	submit("SYN-TENANT-01", "SYN-PLAN-NUMBERING-02", "v9")
	submit("SYN-TENANT-02", planID, "v8")

	read := func(tenant, plan string) ports.PriceCardVersionLabels {
		t.Helper()
		labels, readErr := catalogue.PriceCardVersionLabels(ctx, evaluationValue(t, domain.NewTenantID, tenant), plan)
		if readErr != nil {
			t.Fatalf("读版本号占用：%v", readErr)
		}
		return labels
	}

	labels := read("SYN-TENANT-01", planID)
	if !slices.Equal(labels.Taken, []string{"v1", "v2", "v3"}) || !slices.Equal(labels.Pending, []string{"v4"}) {
		t.Fatalf("labels = %+v", labels)
	}
	if next := domain.NextPriceCardVersion(labels.Taken); next != "v4" {
		t.Fatalf("下一版 = %q，要 v4（排到没批准的那一份头上）", next)
	}
	if other := read("SYN-TENANT-02", planID); len(other.Taken) != 0 || !slices.Equal(other.Pending, []string{"v8"}) {
		t.Fatalf("别的租户 = %+v", other)
	}
	if fresh := read("SYN-TENANT-01", "SYN-PLAN-NEVER-SEEN"); len(fresh.Taken) != 0 || len(fresh.Pending) != 0 {
		t.Fatalf("没有任何一版的方案 = %+v", fresh)
	}
}
