package postgres_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// insertAdvancedDraft 直接插一份已过了待批准的载体（已批准或已发布）；insertSigningTarget 只插待批准的。
func insertAdvancedDraft(t *testing.T, db *bentopg.DB, transactor bentoapp.Transactor, kind domain.CommercialObjectKind, objectID, version string, status domain.PublicationDraftStatus) {
	t.Helper()
	at := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	var publishedAt *time.Time
	if status == domain.PublicationDraftPublished {
		publishedAt = &at
	}
	mustWithinPublicationTransaction(t, transactor, t.Context(), func(txCtx context.Context) error {
		executor, err := db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		_, err = executor.Exec(txCtx,
			`INSERT INTO party_commercial.publication_draft (
			    tenant_id, object_kind, object_id, version_label, scope_ref,
			    effective_starts_at, declared_references, content_canonicalization, content_digest,
			    content_document, submitter_ref, submitted_at, status, approver_ref, approved_at, published_at)
			 VALUES ($1, $2, $3, $4, 'scope-1', $5, '[]'::jsonb, 'PCC-1', 'PCC-1:abc',
			         '{}'::jsonb, 'op-1', $5, $6, 'op-2', $5, $7)`,
			"tenant-1", int16(kind), objectID, version, at, int16(status), publishedAt)
		return err
	})
}

func labelTexts(labels []domain.CommercialVersionLabel) []string {
	texts := make([]string, 0, len(labels))
	for _, label := range labels {
		texts = append(texts, label.String())
	}
	return texts
}

// Covers: 排号读的占用情况（真实 PostgreSQL）——已发布的各版与已批准的载体占住号，待批准的载体单列；已发布载体与它发布
// 出来的那一版不重复数；只认（租户、类别、对象）三格全同的行。
func TestCommercialVersionLabelsSeparateTakenFromPendingForOneObject(t *testing.T) {
	_, catalogue, transactor, db := newSigningEvidences(t)
	ctx := t.Context()
	kind := domain.SupplierAgreementObject

	insertSigningTarget(t, db, transactor, kind, "agreement-1", "v1", false)
	insertSigningTarget(t, db, transactor, kind, "agreement-1", "v2", false)
	// v1 是经载体发布出来的：载体册上留着同一个号的已发布载体。
	insertAdvancedDraft(t, db, transactor, kind, "agreement-1", "v1", domain.PublicationDraftPublished)
	insertAdvancedDraft(t, db, transactor, kind, "agreement-1", "v3", domain.PublicationDraftApproved)
	insertSigningTarget(t, db, transactor, kind, "agreement-1", "v4", true)
	// 别的对象、别的类别下同名的对象，都不该混进来。
	insertSigningTarget(t, db, transactor, kind, "agreement-2", "v7", false)
	insertSigningTarget(t, db, transactor, domain.CustomerContractObject, "agreement-1", "v8", false)

	labels, err := catalogue.CommercialVersionLabels(ctx, pcTenant(t, "tenant-1"), kind, pcValue(t, domain.NewCommercialObjectID, "agreement-1"))
	if err != nil {
		t.Fatalf("读占用情况：%v", err)
	}
	if got, want := labelTexts(labels.Taken), []string{"v1", "v2", "v3"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("占住的号 = %v，要 %v", got, want)
	}
	if got, want := labelTexts(labels.Pending), []string{"v4"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("待批准的号 = %v，要 %v", got, want)
	}
	next, err := domain.NextCommercialVersionLabel(labels.Taken)
	if err != nil || next.String() != "v4" {
		t.Fatalf("下一版 = %q（%v），要 v4", next.String(), err)
	}

	foreign, err := catalogue.CommercialVersionLabels(ctx, pcTenant(t, "tenant-2"), kind, pcValue(t, domain.NewCommercialObjectID, "agreement-1"))
	if err != nil || len(foreign.Taken) != 0 || len(foreign.Pending) != 0 {
		t.Fatalf("别的租户读到了 %+v（%v）", foreign, err)
	}
}
