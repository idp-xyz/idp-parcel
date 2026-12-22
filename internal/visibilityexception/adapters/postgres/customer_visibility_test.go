package postgres_test

import (
	"context"
	"slices"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// Covers: 追踪投影、异常案件与索赔按客户收窄（ADR-0385）——列表与总数只有看得见的客户那几行；按包裹或版本指名别家的投影，同没形成过
// 一样答。其余各册在同一份收窄下答得出。
func TestVisibilityRegistersShowOnlyVisibleCustomersAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), statement, args...); err != nil {
			t.Fatalf("播种：%v\n%s", err, statement)
		}
	}
	for account, parcel := range map[string]string{"SYN-ACC-1": "SYN-PARCEL-1", "SYN-ACC-2": "SYN-PARCEL-2"} {
		exec(`INSERT INTO parcel_shipment.shipment_request
			(tenant_id, customer_account_id, source, source_request_key, shipment_request_id, revision, state, snapshot, submitted_at,
			 current_submission_version_id, declared_parcel_ids, task_waiting_on)
			VALUES ('SYN-TENANT-01', $1, 'SYN-SOURCE', $2, $2, 1, 2, '{}', now(), 'SYN-V1', ARRAY[$2], 0)`, account, parcel)
		exec(`INSERT INTO visibility_exception.exception_case
			(tenant_id, case_id, root_parcel, impact_scope, responsible_team, phase, established_at)
			VALUES ('SYN-TENANT-01', 'CASE-' || $1::text, $1, 'SYN-I', 'SYN-TEAM', 'AWAITING_RESPONSE', now())`, parcel)
		exec(`INSERT INTO visibility_exception.claim_item
			(tenant_id, batch_ref, item_id, customer_ref, contract_ref, target_ref, kind_ref, submitted_at)
			VALUES ('SYN-TENANT-01', 'SYN-B', 'CLAIM-' || $2::text, $1, 'SYN-C', $2, 'SYN-K', now())`, account, parcel)
	}
	projections, err := adapter.NewProjections(db)
	if err != nil {
		t.Fatal(err)
	}
	review, err := adapter.NewCaseReview(db)
	if err != nil {
		t.Fatal(err)
	}
	etas, err := adapter.NewETAs(db)
	if err != nil {
		t.Fatal(err)
	}
	fixture := &projectionFixture{projections: projections, transactor: db.Transactor(), pool: pool}
	tenant := projectionTenant(t, "SYN-TENANT-01")
	versions := map[string]domain.ProjectionVersionID{}
	for _, n := range []int{1, 2} {
		projection := pagedProjection(t, n)
		versions[projection.Parcel().String()] = projection.Version()
		fixture.inTx(t, t.Context(), func(ctx context.Context) error { return projections.Save(ctx, tenant, projection) })
	}
	for who, test := range map[string]struct {
		customers customerscope.Visibility
		want      []string
	}{
		"只看得见头一家的": {customerscope.New(false, []string{"SYN-ACC-1"}), []string{"SYN-PARCEL-1"}},
		"看得见全部的":   {customerscope.All(), []string{"SYN-PARCEL-1", "SYN-PARCEL-2"}},
		"什么都没授的":   {customerscope.Visibility{}, []string{}},
	} {
		t.Run(who, func(t *testing.T) {
			ctx, customers := t.Context(), test.customers
			listed, err := projections.ListCurrent(ctx, tenant, customers, 50, firstPage(t, ports.TrackingProjectionPages))
			sameParcels(t, "追踪投影", listed, err, test.want, func(row domain.TrackingProjection) string { return row.Parcel().String() })
			cases, err := review.ListExceptionCases(ctx, tenant, customers, 50, firstPage(t, ports.ExceptionCasePages))
			sameParcels(t, "异常案件", cases, err, test.want, func(row ports.ExceptionCaseCatalogueRow) string { return row.RootParcel })
			claims, err := review.ListClaimItems(ctx, tenant, customers, 50, firstPage(t, ports.ClaimItemPages))
			sameParcels(t, "索赔项", claims, err, test.want, func(row ports.ClaimItemCatalogueRow) string { return row.Target })
			for parcel, version := range versions {
				visible := slices.Contains(test.want, parcel)
				_, current, err := projections.ReadCurrent(ctx, tenant, customers, mustParcel(t, parcel))
				if err != nil || current != visible {
					t.Errorf("按包裹 %s 取投影 = %v（%v），应为 %v", parcel, current, err, visible)
				}
				_, kept, err := projections.ReadByVersion(ctx, tenant, customers, version)
				if err != nil || kept != visible {
					t.Errorf("按版本取 %s 的投影 = %v（%v），应为 %v", parcel, kept, err, visible)
				}
			}
			for register, err := range map[string]error{
				"信号发作期": lastOf(review.ListSignalEpisodes(ctx, tenant, customers, 50, firstPage(t, ports.SignalEpisodePages))),
				"处置请求":  lastOf(review.ListDispositionRequests(ctx, tenant, customers, 50, firstPage(t, ports.DispositionRequestPages))),
				"客户通知":  lastOf(review.ListCustomerNotifications(ctx, tenant, customers, 50, firstPage(t, ports.CustomerNotificationPages))),
				"追偿事项":  lastOf(review.ListRecoveryMatters(ctx, tenant, customers, 50, firstPage(t, ports.RecoveryMatterPages))),
				"预计时间":  lastOf(etas.ListCurrentETAPredictions(ctx, tenant, customers, 50, firstPage(t, ports.ETAPredictionPages))),
			} {
				if err != nil {
					t.Errorf("%s 收窄后答不出：%v", register, err)
				}
			}
		})
	}
}

func sameParcels[Row any](t *testing.T, register string, page cataloguepage.Result[Row], err error, want []string, key func(Row) string) {
	t.Helper()
	if err != nil {
		t.Errorf("%s 收窄后答不出：%v", register, err)
		return
	}
	got := []string{}
	for _, row := range page.Rows {
		got = append(got, key(row))
	}
	slices.Sort(got)
	if !slices.Equal(got, want) || int(page.Total) != len(want) {
		t.Errorf("%s = %v、总数 %d，应为 %v", register, got, page.Total, want)
	}
}

func mustParcel(t *testing.T, parcel string) domain.TrackedParcelReference {
	t.Helper()
	reference, err := domain.NewTrackedParcelReference(parcel)
	if err != nil {
		t.Fatal(err)
	}
	return reference
}

func lastOf[Answer any](_ Answer, err error) error { return err }
