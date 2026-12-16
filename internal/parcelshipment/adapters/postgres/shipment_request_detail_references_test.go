package postgres_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	pspartycommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证委托详情上的三格引用：已接受的委托带回指、客户账户解析键上的商业范围与收件地点规范串，收件资料修订过
// 就钉到采用的那一版、与按包裹的读口答同一串；没接受的委托一格不带。运单详情拿这三格预填手工派送任务与按映射择优出面单。

func TestAnAcceptedRequestDetailCarriesItsResolutionScopeAndDeliveryPlace(t *testing.T) {
	pool := pgtest.Pool(t)
	views, repository, transactor := newShipmentRequestViewsOn(t, pool)
	acceptedRequestWithDeliveryPlaceChain(t, repository, transactor, "req-key-1", "request-1")
	registerResolutionKeyScope(t, pool, "tenant-1", "customer-1", "scope-1")

	detail, found, err := views.FindVisibleByID(t.Context(), viewScope(t, "tenant-1", "customer-1"),
		mustBuild(t, domain.NewShipmentRequestID, "request-1"))
	if err != nil || !found {
		t.Fatalf("查阅详情：found=%v err=%v", found, err)
	}
	if detail.CommercialResolution != "RES-1" || detail.CommercialScope != "scope-1" ||
		detail.DeliveryPlace != "DPR-1:tenant-1/request-1/DELIVERY_PLACE/baseline" {
		t.Fatalf("三格引用 = %q / %q / %q", detail.CommercialResolution, detail.CommercialScope, detail.DeliveryPlace)
	}
}

// 账户后来换了口径，已接受委托的详情仍显接受时那一版的范围：那份闭包、对它的授权判断都按那一版。新版的起用时刻排得比这票
// 提交还早也一样。
func TestAnAcceptedRequestDetailKeepsTheScopeItWasAcceptedUnder(t *testing.T) {
	pool := pgtest.Pool(t)
	views, repository, transactor := newShipmentRequestViewsOn(t, pool)
	acceptedRequestWithDeliveryPlaceChain(t, repository, transactor, "req-key-1", "request-1")
	registerResolutionKeyScope(t, pool, "tenant-1", "customer-1", "scope-1")
	registerResolutionKeyRevision(t, pool, "tenant-1", "customer-1", "scope-2",
		pspartycommercial.ResolutionKeyRevision{BaseVersion: 1, EffectiveFrom: time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)})

	detail, found, err := views.FindVisibleByID(t.Context(), viewScope(t, "tenant-1", "customer-1"),
		mustBuild(t, domain.NewShipmentRequestID, "request-1"))
	if err != nil || !found {
		t.Fatalf("查阅详情：found=%v err=%v", found, err)
	}
	if detail.CommercialScope != "scope-1" {
		t.Fatalf("详情上的范围 = %q, want 接受时那一版的 scope-1", detail.CommercialScope)
	}
}

func TestADeliveryPlaceOnTheDetailFollowsTheAdoptedRevision(t *testing.T) {
	views, repository, transactor := newShipmentRequestViews(t)
	acceptedRequestWithDeliveryPlaceChain(t, repository, transactor, "req-key-1", "request-1", [2]string{"dp-ver-1", ""})

	detail, found, err := views.FindVisibleByID(t.Context(), viewScope(t, "tenant-1", "customer-1"),
		mustBuild(t, domain.NewShipmentRequestID, "request-1"))
	if err != nil || !found {
		t.Fatalf("查阅详情：found=%v err=%v", found, err)
	}
	resolution, err := repository.LoadDeliveryPlaceReference(t.Context(),
		mustBuild(t, domain.NewTenantID, "tenant-1"), mustBuild(t, domain.NewDeclaredParcelID, "parcel-1"))
	if err != nil {
		t.Fatalf("按包裹取收件地点：%v", err)
	}
	reference, referenced := resolution.Reference()
	if !referenced || detail.DeliveryPlace != reference.String() || detail.DeliveryPlace == "DPR-1:tenant-1/request-1/DELIVERY_PLACE/baseline" {
		t.Fatalf("详情上的收件地点 %q，按包裹的读口答 %q", detail.DeliveryPlace, reference.String())
	}
	// 解析键没登：商业范围如实空着，不拿别的顶。
	if detail.CommercialScope != "" || detail.CommercialResolution != "RES-1" {
		t.Fatalf("没登解析键时 scope = %q、回指 = %q", detail.CommercialScope, detail.CommercialResolution)
	}
}

func TestAMerelySubmittedRequestDetailCarriesNoReferences(t *testing.T) {
	pool := pgtest.Pool(t)
	views, repository, transactor := newShipmentRequestViewsOn(t, pool)
	mustInsert(t, transactor, t.Context(), repository, submittedShipmentRequest(t, "req-key-1", "request-1"))
	registerResolutionKeyScope(t, pool, "tenant-1", "customer-1", "scope-1")

	detail, found, err := views.FindVisibleByID(t.Context(), viewScope(t, "tenant-1", "customer-1"),
		mustBuild(t, domain.NewShipmentRequestID, "request-1"))
	if err != nil || !found {
		t.Fatalf("查阅详情：found=%v err=%v", found, err)
	}
	if detail.CommercialResolution != "" || detail.CommercialScope != "" || detail.DeliveryPlace != "" {
		t.Fatalf("仅已提交的委托带了引用：%q / %q / %q", detail.CommercialResolution, detail.CommercialScope, detail.DeliveryPlace)
	}
}

func registerResolutionKeyScope(t *testing.T, pool *pgxpool.Pool, tenant, customer, scope string) {
	t.Helper()
	registerResolutionKeyRevision(t, pool, tenant, customer, scope, pspartycommercial.ResolutionKeyRevision{})
}

func registerResolutionKeyRevision(
	t *testing.T, pool *pgxpool.Pool, tenant, customer, scope string, revision pspartycommercial.ResolutionKeyRevision,
) {
	t.Helper()
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	store, err := adapter.NewCommercialResolutionKeyStore(db)
	if err != nil {
		t.Fatalf("构造解析键持久化面：%v", err)
	}
	var outcome pspartycommercial.ResolutionKeySaveOutcome
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		var err error
		outcome, err = store.RegisterResolutionKey(txCtx, pspartycommercial.ResolutionKeyRow{
			TenantID: tenant, CustomerAccountID: customer, Scope: scope, LegalEntity: "legal-1",
			AnchorPolicy: "anchor-policy/v1", RequiredBases: []string{"CUSTOMER_CONTRACT"},
		}, revision)
		return err
	}); err != nil || outcome != pspartycommercial.ResolutionKeySaved {
		t.Fatalf("登记解析键：outcome=%s err=%v", outcome, err)
	}
}
