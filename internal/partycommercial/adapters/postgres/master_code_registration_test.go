package postgres_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// Covers: 带版本的每一类商业对象，编号都登进主数据编码册（迁移 0065、0067、0069）——发布的一版记为已登记，审批稿一提交就占用。
// 少登一类，那一类自动排号时会把已经用掉的编号再发一次。
func TestEveryCommercialObjectTakesItsCode(t *testing.T) {
	fixture := newCutFixture(t)
	ctx := t.Context()
	drafts := newDraftsOn(t, fixture.db)
	if outcome := mustSubmitDraft(t, fixture.transactor, ctx, drafts, pendingDraft(t, draftShellIn(t, "tenant-1", "scope-1", "SYN-CODE-DRAFT", "v1"), 100000, "OPERATOR/SYN-1")); outcome != ports.PublicationDraftSaved {
		t.Fatalf("录入审批稿 = %v", outcome)
	}
	for kind := domain.ServiceProductObject; kind <= domain.CustomerServiceRuleObject; kind++ {
		if kind != domain.CreditPolicyObject {
			// 各类正文形状不同，占不占号只看稿子上的类别：把上面那一份照抄成别的类别。
			if _, err := fixture.pool.Exec(ctx, `INSERT INTO party_commercial.publication_draft
				SELECT (jsonb_populate_record(draft, jsonb_build_object('object_kind', $1::int))).*
				  FROM party_commercial.publication_draft AS draft WHERE object_kind = $2`, uint8(kind), uint8(domain.CreditPolicyObject)); err != nil {
				t.Fatalf("%s 的审批稿：%v", kind, err)
			}
		}
		fixture.save(t, cutVersion(t, kind, "SYN-CODE-VERSION", "v1", cutRowPredecessorStart))

		for code, want := range map[string]string{"SYN-CODE-VERSION": "已登记", "SYN-CODE-DRAFT": "已占用"} {
			var got string
			if err := fixture.pool.QueryRow(ctx, `SELECT coalesce(max(CASE WHEN registered_at IS NOT NULL THEN '已登记' WHEN drafted_at IS NOT NULL THEN '已占用' END), '没登')
				  FROM document_numbering.master_code WHERE tenant_id = 'tenant-1' AND space = $1 AND kind = $1 AND code = $2`,
				kind.String(), code).Scan(&got); err != nil || got != want {
				t.Fatalf("%s 的 %s = %s（%v）, want %s", kind, code, got, err, want)
			}
		}
	}
}
