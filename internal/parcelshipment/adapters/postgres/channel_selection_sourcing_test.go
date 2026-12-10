package postgres_test

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 16 证渠道择优取数登记册、并列裁决册，以及择优计价从委托资料上读的那几样申报。

func channelSelectionSourcingFixture(t *testing.T) (*adapter.ChannelSelectionSourcings, *adapter.ChannelTieRulings, bentoapp.Transactor, *pgxpool.Pool) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	sourcings, err := adapter.NewChannelSelectionSourcings(db)
	if err != nil {
		t.Fatal(err)
	}
	rulings, err := adapter.NewChannelTieRulings(db)
	if err != nil {
		t.Fatal(err)
	}
	return sourcings, rulings, db.Transactor(), pool
}

func channelSelectionSourcingOf(t *testing.T, tenant, scope string, reshape func(*domain.ChannelSelectionSourcingSpec)) domain.ChannelSelectionSourcing {
	t.Helper()
	spec := domain.ChannelSelectionSourcingSpec{
		Tenant:       mustBuild(t, domain.NewTenantID, tenant),
		Scope:        mustBuild(t, domain.NewCommercialScopeReference, scope),
		Constraint:   domain.ChannelsUnconstrained,
		PricingScope: "SYN-PRICING-SCOPE-LABEL-BUY",
		Candidates: []domain.ChannelCandidateSourcing{
			{Candidate: mustBuild(t, domain.NewChannelCandidateID, "SYN-CHANNEL-A"), Authorization: "SYN-AUTH-A", Agreement: "SYN-AGREEMENT-A", AgreementVersion: "v1", BuyPlan: "SYN-PLAN-A", BuyPlanVersion: "v1"},
			{Candidate: mustBuild(t, domain.NewChannelCandidateID, "SYN-CHANNEL-B"), Authorization: "SYN-AUTH-B", Agreement: "SYN-AGREEMENT-B", AgreementVersion: "v3", BuyPlan: "SYN-PLAN-B", BuyPlanVersion: "v2"},
		},
	}
	if reshape != nil {
		reshape(&spec)
	}
	sourcing, err := domain.NewChannelSelectionSourcing(spec)
	if err != nil {
		t.Fatalf("取数登记：%v", err)
	}
	return sourcing
}

// Covers: 取数登记与并列裁决只在事务里写。
func TestChannelSelectionSourcingWritesRefuseToRunOutsideATransaction(t *testing.T) {
	sourcings, rulings, _, _ := channelSelectionSourcingFixture(t)
	if _, err := sourcings.Register(t.Context(), channelSelectionSourcingOf(t, "tenant-a", "scope-a", nil), time.Now(), "OPERATOR/SYN-OPERATOR-01"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登记应返回 ErrTransactionRequired，实得：%v", err)
	}
	tied := decisionFixture(t, "decision-1", "tenant-a", selectionSubjectFixture(t, "scope-a", "mapping-1"), time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC),
		pricedCandidateFixture(t, "SYN-CHANNEL-A", "10.00", "eval-a"), pricedCandidateFixture(t, "SYN-CHANNEL-B", "10.00", "eval-b"))
	ruling, err := domain.RuleChannelTie(tied, mustBuild(t, domain.NewChannelCandidateID, "SYN-CHANNEL-A"), "SYN-BASIS", "OPERATOR/SYN-RULER", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if err := rulings.Append(t.Context(), ruling); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务裁决应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优取数登记」——登记只增修订：同一范围再登一条是修订 2，旧的留着；读口
// 取最新一条并原样读回各格（约束、限定的渠道、采购计价范围、被授权人、各候选的指名、登记人与时刻）；没登过的范围
// 与别的租户答 found=false；列表每个范围只列最新一条、按范围排序。
func TestChannelSelectionSourcingsKeepEveryRevisionAndReadTheLatest(t *testing.T) {
	sourcings, _, transactor, _ := channelSelectionSourcingFixture(t)
	ctx := t.Context()
	tenant := mustBuild(t, domain.NewTenantID, "tenant-a")
	registeredAt := time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)
	limited := channelSelectionSourcingOf(t, "tenant-a", "scope-a", func(spec *domain.ChannelSelectionSourcingSpec) {
		spec.Constraint = domain.ChannelsConstrained
		spec.AllowedChannels = []domain.ChannelCandidateID{mustBuild(t, domain.NewChannelCandidateID, "SYN-CHANNEL-B")}
		spec.Candidates = spec.Candidates[1:]
		// 两格版本不登（随协议换版、随价卡调价）的候选原样读回空串，不补成哪一版。
		spec.Candidates[0].AgreementVersion, spec.Candidates[0].BuyPlanVersion = "", ""
	})

	registrations := []domain.ChannelSelectionSourcing{
		channelSelectionSourcingOf(t, "tenant-a", "scope-a", nil),
		limited,
		channelSelectionSourcingOf(t, "tenant-a", "scope-0", func(spec *domain.ChannelSelectionSourcingSpec) { spec.Candidates = nil }),
		channelSelectionSourcingOf(t, "tenant-b", "scope-a", nil),
	}
	var revisions []int64
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		for index, sourcing := range registrations {
			revision, err := sourcings.Register(txCtx, sourcing, registeredAt.Add(time.Duration(index)*time.Hour), "OPERATOR/SYN-OPERATOR-01")
			if err != nil {
				return err
			}
			revisions = append(revisions, revision)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(revisions, []int64{1, 2, 1, 1}) {
		t.Fatalf("修订号 = %v", revisions)
	}

	current, found, err := sourcings.FindCurrent(ctx, tenant, mustBuild(t, domain.NewCommercialScopeReference, "scope-a"))
	if err != nil || !found || current.Revision != 2 || !reflect.DeepEqual(current.Sourcing, limited) ||
		!current.RegisteredAt.Equal(registeredAt.Add(time.Hour)) || current.RegisteredBy != "OPERATOR/SYN-OPERATOR-01" {
		t.Fatalf("最新一条：found = %v %+v %v", found, current, err)
	}
	if _, found, err := sourcings.FindCurrent(ctx, tenant, mustBuild(t, domain.NewCommercialScopeReference, "scope-z")); err != nil || found {
		t.Fatalf("没登过的范围：found = %v %v", found, err)
	}
	if _, found, err := sourcings.FindCurrent(ctx, mustBuild(t, domain.NewTenantID, "tenant-c"), mustBuild(t, domain.NewCommercialScopeReference, "scope-a")); err != nil || found {
		t.Fatalf("别的租户：found = %v %v", found, err)
	}
	listed, err := sourcings.ListCurrent(ctx, tenant)
	if err != nil || len(listed) != 2 || listed[0].Sourcing.Scope().String() != "scope-0" || len(listed[0].Sourcing.Candidates()) != 0 ||
		listed[1].Sourcing.Scope().String() != "scope-a" || listed[1].Revision != 2 {
		t.Fatalf("列表 = %+v %v", listed, err)
	}
}

// Covers: 并列裁决挂在一条择优决定上，一条决定至多一条：第二条撞主键被库拒下；所裁的决定不在册的裁决落不进去。
func TestAChannelTieRulingIsAppendedOncePerDecision(t *testing.T) {
	_, rulings, transactor, pool := channelSelectionSourcingFixture(t)
	ctx := t.Context()
	tied := decisionFixture(t, "decision-1", "tenant-a", selectionSubjectFixture(t, "scope-a", "mapping-1"), time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC),
		pricedCandidateFixture(t, "SYN-CHANNEL-A", "10.00", "eval-a"), pricedCandidateFixture(t, "SYN-CHANNEL-B", "10.00", "eval-b"))
	ruling, err := domain.RuleChannelTie(tied, mustBuild(t, domain.NewChannelCandidateID, "SYN-CHANNEL-B"), "SYN-BASIS-CAPACITY", "OPERATOR/SYN-RULER", time.Date(2026, 12, 2, 9, 5, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error { return rulings.Append(txCtx, ruling) }); err == nil {
		t.Fatal("所裁的决定不在册，裁决却落进去了")
	}
	decisionsDB, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := adapter.NewChannelSelectionDecisions(decisionsDB)
	if err != nil {
		t.Fatal(err)
	}
	mustAppendDecision(t, decisionsDB.Transactor(), ctx, decisions, tied)
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error { return rulings.Append(txCtx, ruling) }); err != nil {
		t.Fatalf("追加裁决：%v", err)
	}
	var candidate, basis, ruledBy string
	if err := pool.QueryRow(ctx, `SELECT candidate, basis, ruled_by FROM parcel_shipment.channel_tie_ruling WHERE tenant_id = 'tenant-a' AND decision_id = 'decision-1'`).
		Scan(&candidate, &basis, &ruledBy); err != nil || candidate != "SYN-CHANNEL-B" || basis != "SYN-BASIS-CAPACITY" || ruledBy != "OPERATOR/SYN-RULER" {
		t.Fatalf("库上的裁决 = %s %s %s %v", candidate, basis, ruledBy, err)
	}
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error { return rulings.Append(txCtx, ruling) }); err == nil {
		t.Fatal("同一条决定的第二条裁决没被拒")
	}
}

// Covers: 择优计价要的申报从包裹所属的已接受委托上读——两端邮编取地址要素，重量与外廓取申报的字面值与单位；没有画像的
// 那一件只有邮编；不属任何已接受委托的包裹答 found=false。
func TestChannelSelectionParcelFactsAreReadFromTheAcceptedRequest(t *testing.T) {
	repository, transactor, _ := newShipmentRequests(t)
	sender := map[domain.AddressElementName]string{
		domain.ContactNameElement: "SYN Hub", domain.AddressLineElement: "1 Hub Rd", domain.CityElement: "Carson", domain.RegionElement: "CA",
		domain.PostalCodeElement: "90745", domain.CountryCodeElement: "US",
	}
	acceptedRequestWithLabelContent(t, repository, transactor, sender, labelContentAddress)
	var source ports.ChannelSelectionParcelFactsSource = repository
	tenant := mustBuild(t, domain.NewTenantID, "tenant-1")

	facts, found, err := source.LoadChannelSelectionParcelFacts(t.Context(), tenant, mustBuild(t, domain.NewDeclaredParcelID, "parcel-1"))
	want := ports.ChannelSelectionParcelFacts{
		OriginPostalCode: "90745", DestinationPostalCode: "73301",
		WeightValue: "2.5", WeightUnit: "kg", Length: "30", Width: "20", Height: "10", DimensionUnit: "cm",
	}
	if err != nil || !found || facts != want {
		t.Fatalf("parcel-1：found = %v %+v %v", found, facts, err)
	}
	bare, found, err := source.LoadChannelSelectionParcelFacts(t.Context(), tenant, mustBuild(t, domain.NewDeclaredParcelID, "parcel-2"))
	if err != nil || !found || bare != (ports.ChannelSelectionParcelFacts{OriginPostalCode: "90745", DestinationPostalCode: "73301"}) {
		t.Fatalf("没有画像的 parcel-2：found = %v %+v %v", found, bare, err)
	}
	if _, found, err := source.LoadChannelSelectionParcelFacts(t.Context(), tenant, mustBuild(t, domain.NewDeclaredParcelID, "parcel-unknown")); err != nil || found {
		t.Fatalf("不属任何已接受委托的包裹：found = %v %v", found, err)
	}
}
