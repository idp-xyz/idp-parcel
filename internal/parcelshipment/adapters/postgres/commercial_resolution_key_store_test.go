package postgres_test

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pspartycommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 16 证解析键（接单依据）登记行的持久化面：一版口径逐字落库读回、按提交时刻与接受时刻选版、
// 登记的三格落点，以及列表。名集的翻译半边（译回领域类别）由 adapters/partycommercial 证。

type resolutionKeyStore struct {
	*adapter.CommercialResolutionKeyStore
	db *bentopg.DB
}

func newResolutionKeyStore(t *testing.T) (resolutionKeyStore, *pgxpool.Pool) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	store, err := adapter.NewCommercialResolutionKeyStore(db)
	if err != nil {
		t.Fatalf("构造解析键持久化面：%v", err)
	}
	return resolutionKeyStore{CommercialResolutionKeyStore: store, db: db}, pool
}

// register 各在自己的事务里登一版；断言留在闭包外。
func (store resolutionKeyStore) register(
	t *testing.T,
	row pspartycommercial.ResolutionKeyRow,
	revision pspartycommercial.ResolutionKeyRevision,
	want pspartycommercial.ResolutionKeySaveOutcome,
) {
	t.Helper()
	outcome, err := store.tryRegister(t.Context(), row, revision)
	if err != nil {
		t.Fatalf("登记一版口径：%v", err)
	}
	if outcome != want {
		t.Fatalf("登记落点 = %s, want %s", outcome, want)
	}
}

func (store resolutionKeyStore) tryRegister(
	ctx context.Context,
	row pspartycommercial.ResolutionKeyRow,
	revision pspartycommercial.ResolutionKeyRevision,
) (pspartycommercial.ResolutionKeySaveOutcome, error) {
	var outcome pspartycommercial.ResolutionKeySaveOutcome
	err := store.db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		var registerErr error
		outcome, registerErr = store.RegisterResolutionKey(txCtx, row, revision)
		return registerErr
	})
	return outcome, err
}

// scopeAsOf 交回那一刻作数的一版的商业范围；各用例拿范围区分版本。
func (store resolutionKeyStore) scopeAsOf(t *testing.T, asOf pspartycommercial.ResolutionKeyAsOf) string {
	t.Helper()
	row, found, err := store.FindResolutionKey(t.Context(), "tenant-1", "customer-1", asOf)
	if err != nil || !found {
		t.Fatalf("按 %+v 找口径：found=%v err=%v", asOf, found, err)
	}
	return row.Scope
}

func resolutionKeyRow(scope string) pspartycommercial.ResolutionKeyRow {
	return pspartycommercial.ResolutionKeyRow{
		TenantID: "tenant-1", CustomerAccountID: "customer-1", Scope: scope, LegalEntity: "legal-1",
		AnchorPolicy: pspartycommercial.SubmissionOccurrenceAnchorPolicy, RequiredBases: []string{"CUSTOMER_CONTRACT"},
	}
}

// Covers: ADR-0136 决定三「客户合同版本与客户服务规则版本都必须在接受时闭包的必需依据里」——含 CUSTOMER_SERVICE_RULE 与
// CUSTOMER_CONTRACT 的一行登得进去（白名单收它），required_bases 逐字、按登记顺序读回；其余各维照登记值。
func TestAResolutionKeyRowRequiringACustomerServiceRuleRoundTrips(t *testing.T) {
	store, _ := newResolutionKeyStore(t)
	row := resolutionKeyRow("scope-1")
	row.RequiredBases = []string{"CUSTOMER_CONTRACT", "CUSTOMER_SERVICE_RULE"}
	store.register(t, row, pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeySaved)

	found, present, err := store.FindResolutionKey(t.Context(), "tenant-1", "customer-1",
		pspartycommercial.ResolutionKeyAsOf{SubmittedAt: time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)})
	if err != nil || !present {
		t.Fatalf("读回解析键行：present=%v err=%v", present, err)
	}
	if !slices.Equal(found.RequiredBases, row.RequiredBases) {
		t.Fatalf("required_bases 读回 = %v, want %v 逐字同", found.RequiredBases, row.RequiredBases)
	}
	if found.Scope != row.Scope || found.LegalEntity != row.LegalEntity || found.AnchorPolicy != row.AnchorPolicy {
		t.Fatalf("其余各维读回变形：%+v", found)
	}
	if found.SettlementCounterparty != "" || found.SettlementChargeScope != "" || found.SettlementCurrency != "" ||
		found.CreditLevel != "" || found.CreditChargeType != "" {
		t.Fatalf("没登结算 / 信用维却读回了值：%+v", found)
	}
}

// 提交按它的来源发生时间落到各版：起用之前的照旧按前一版，起用那一刻起按新版；排在将来的版本不影响现在。第一版没有起用
// 时刻，多早的提交都按它。
func TestASubmissionIsJudgedByTheVersionInForceWhenItWasMade(t *testing.T) {
	store, _ := newResolutionKeyStore(t)
	cut := time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC)
	future := time.Now().UTC().Add(240 * time.Hour).Truncate(time.Second)
	store.register(t, resolutionKeyRow("scope-1"), pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeySaved)
	store.register(t, resolutionKeyRow("scope-2"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 1, EffectiveFrom: cut}, pspartycommercial.ResolutionKeySaved)
	store.register(t, resolutionKeyRow("scope-3"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 2, EffectiveFrom: future}, pspartycommercial.ResolutionKeySaved)

	for name, sample := range map[string]struct {
		submittedAt time.Time
		want        string
	}{
		"远早于登记": {time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC), "scope-1"},
		"起用前一刻": {cut.Add(-time.Microsecond), "scope-1"},
		"正好起用":  {cut, "scope-2"},
		"现在":    {time.Now().UTC(), "scope-2"},
		"将来起用后": {future.Add(time.Hour), "scope-3"},
	} {
		if got := store.scopeAsOf(t, pspartycommercial.ResolutionKeyAsOf{SubmittedAt: sample.submittedAt}); got != sample.want {
			t.Errorf("%s：范围 = %s, want %s", name, got, sample.want)
		}
	}
}

// 登错的版本由后登的一版盖住：排错在将来的那一版，再登一版从现在起用就不再轮到它；起用时刻排得比前一版早，也照后登的算。
func TestALaterRegistrationCoversAnEarlierMistakeFromItsStart(t *testing.T) {
	store, _ := newResolutionKeyStore(t)
	future := time.Now().UTC().Add(240 * time.Hour).Truncate(time.Second)
	store.register(t, resolutionKeyRow("scope-1"), pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeySaved)
	store.register(t, resolutionKeyRow("scope-mistake"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 1, EffectiveFrom: future}, pspartycommercial.ResolutionKeySaved)
	store.register(t, resolutionKeyRow("scope-1"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 2}, pspartycommercial.ResolutionKeySaved)

	if got := store.scopeAsOf(t, pspartycommercial.ResolutionKeyAsOf{SubmittedAt: future.Add(time.Hour)}); got != "scope-1" {
		t.Fatalf("排错的将来版本仍然作数：范围 = %s", got)
	}

	backdated := time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC)
	store.register(t, resolutionKeyRow("scope-4"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 3, EffectiveFrom: backdated}, pspartycommercial.ResolutionKeySaved)
	if got := store.scopeAsOf(t, pspartycommercial.ResolutionKeyAsOf{SubmittedAt: backdated.Add(time.Hour)}); got != "scope-4" {
		t.Fatalf("往前排的一版没有盖住先登的：范围 = %s", got)
	}
}

// 已接受的委托只看接受那一刻已登记的版本：接受之后登的新版即使起用时刻排得比它的提交还早，也不改它的口径；还没接受的同一
// 时刻的提交按新版。
func TestAnAcceptedShipmentKeepsTheVersionKnownAtItsAcceptance(t *testing.T) {
	store, _ := newResolutionKeyStore(t)
	submittedAt := time.Date(2026, 8, 10, 0, 0, 0, 0, time.UTC)
	store.register(t, resolutionKeyRow("scope-1"), pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeySaved)
	store.register(t, resolutionKeyRow("scope-2"),
		pspartycommercial.ResolutionKeyRevision{BaseVersion: 1, EffectiveFrom: submittedAt.Add(-time.Hour)}, pspartycommercial.ResolutionKeySaved)

	if got := store.scopeAsOf(t, pspartycommercial.ResolutionKeyAsOf{SubmittedAt: submittedAt, AcceptedAt: time.Now().UTC().Add(-time.Hour)}); got != "scope-1" {
		t.Fatalf("接受之后登的新版改了已接受委托的口径：范围 = %s", got)
	}
	if got := store.scopeAsOf(t, pspartycommercial.ResolutionKeyAsOf{SubmittedAt: submittedAt, AcceptedAt: time.Now().UTC().Add(time.Hour)}); got != "scope-2" {
		t.Fatalf("登记之后才接受的委托没有用上新版：范围 = %s", got)
	}
	if got := store.scopeAsOf(t, pspartycommercial.ResolutionKeyAsOf{SubmittedAt: submittedAt}); got != "scope-2" {
		t.Fatalf("还没接受的委托没有用上新版：范围 = %s", got)
	}
}

// 登记的三格：内容没变是`已登记`、不多长出一版；给登过的账户又登第一版、或在旧版上改，都是`内容冲突`，一行不动；内容相同但起用
// 往前挪是真的改动，登下新版。
func TestResolutionKeyRegistrationOutcomes(t *testing.T) {
	store, _ := newResolutionKeyStore(t)
	cut := time.Now().UTC().Add(-240 * time.Hour).Truncate(time.Second)
	store.register(t, resolutionKeyRow("scope-1"), pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeySaved)
	store.register(t, resolutionKeyRow("scope-1"), pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeyAlreadyRegistered)
	store.register(t, resolutionKeyRow("scope-1"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 1}, pspartycommercial.ResolutionKeyAlreadyRegistered)
	store.register(t, resolutionKeyRow("scope-2"), pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeyContentConflict)

	store.register(t, resolutionKeyRow("scope-2"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 1, EffectiveFrom: cut}, pspartycommercial.ResolutionKeySaved)
	// 同一份载荷重放：改的那一版已经不是最新，但最新一版就是它，答已登记。
	store.register(t, resolutionKeyRow("scope-2"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 1, EffectiveFrom: cut}, pspartycommercial.ResolutionKeyAlreadyRegistered)
	store.register(t, resolutionKeyRow("scope-3"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 1}, pspartycommercial.ResolutionKeyContentConflict)
	store.register(t, resolutionKeyRow("scope-3"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 9}, pspartycommercial.ResolutionKeyContentConflict)
	store.register(t, resolutionKeyRow("scope-2"), pspartycommercial.ResolutionKeyRevision{BaseVersion: 2, EffectiveFrom: cut.Add(-time.Hour)}, pspartycommercial.ResolutionKeySaved)

	listings, err := store.ListResolutionKeys(t.Context(), "tenant-1")
	if err != nil {
		t.Fatalf("列解析键：%v", err)
	}
	if len(listings) != 3 {
		t.Fatalf("登下了 %d 版, want 3——`已登记`与`内容冲突`都不该写", len(listings))
	}
}

// 两个人同时在同一版上改，只登下一版，另一个答`内容冲突`。
func TestConcurrentRevisionsOfTheSameVersionKeepOne(t *testing.T) {
	store, _ := newResolutionKeyStore(t)
	store.register(t, resolutionKeyRow("scope-1"), pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeySaved)

	scopes := []string{"scope-a", "scope-b"}
	outcomes := make([]pspartycommercial.ResolutionKeySaveOutcome, len(scopes))
	failures := make([]error, len(scopes))
	var group sync.WaitGroup
	for index, scope := range scopes {
		group.Go(func() {
			outcomes[index], failures[index] = store.tryRegister(t.Context(), resolutionKeyRow(scope), pspartycommercial.ResolutionKeyRevision{BaseVersion: 1})
		})
	}
	group.Wait()
	if err := errors.Join(failures...); err != nil {
		t.Fatalf("并发改版：%v", err)
	}
	slices.Sort(outcomes)
	if !slices.Equal(outcomes, []pspartycommercial.ResolutionKeySaveOutcome{
		pspartycommercial.ResolutionKeySaved, pspartycommercial.ResolutionKeyContentConflict,
	}) {
		t.Fatalf("两次并发改版的落点 = %v, want 一次登下、一次内容冲突", outcomes)
	}
}

// 库内约束是同一判据的第二道：绕开登记面直插，第一版带起用时刻、后续版不带、登记人写成空白都进不去。
func TestTheDatabaseHoldsTheVersionRules(t *testing.T) {
	_, pool := newResolutionKeyStore(t)
	start := time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC)
	blank := " "
	for name, sample := range map[string]struct {
		version       int
		effectiveFrom *time.Time
		registeredBy  *string
		constraint    string
	}{
		"第一版带起用时刻":  {1, &start, nil, "commercial_resolution_key_registration_version_start"},
		"后续版没有起用时刻": {2, nil, nil, "commercial_resolution_key_registration_version_start"},
		"登记人是空白":    {1, nil, &blank, "commercial_resolution_key_registration_registrant_not_blank"},
	} {
		_, err := pool.Exec(t.Context(),
			`INSERT INTO parcel_shipment.commercial_resolution_key_registration
				(tenant_id, customer_account_id, version, effective_from, registered_by, scope_ref, legal_entity_ref,
				 anchor_policy_version, required_bases)
			 VALUES ('tenant-1', 'customer-1', $1, $2, $3, 'scope-1', 'legal-1', 'anchor-policy/v1', $4)`,
			sample.version, sample.effectiveFrom, sample.registeredBy, []string{"CUSTOMER_CONTRACT"})
		var refused *pgconn.PgError
		if !errors.As(err, &refused) || refused.ConstraintName != sample.constraint {
			t.Errorf("%s：err = %v, want %s 拒它", name, err, sample.constraint)
		}
	}
}

// 列表只列本租户的行，按客户账户排、同一账户新版在前；每一版带起用、登记时刻与登记人，还没起用的标出来；没登的维读回空串。
func TestResolutionKeyListingReadsTheTenantsVersionsNewestFirst(t *testing.T) {
	store, _ := newResolutionKeyStore(t)
	future := time.Now().UTC().Add(240 * time.Hour).Truncate(time.Second)
	settled := resolutionKeyRow("scope-1")
	settled.CustomerAccountID = "customer-b"
	settled.RequiredBases = []string{"CUSTOMER_CONTRACT", "SETTLEMENT_POLICY"}
	settled.SettlementCounterparty, settled.SettlementChargeScope, settled.SettlementCurrency = "party-b", "charge-1", "CNY"
	elsewhere := resolutionKeyRow("scope-2")
	elsewhere.TenantID = "tenant-2"
	for _, row := range []pspartycommercial.ResolutionKeyRow{settled, elsewhere, resolutionKeyRow("scope-1")} {
		store.register(t, row, pspartycommercial.ResolutionKeyRevision{}, pspartycommercial.ResolutionKeySaved)
	}
	store.register(t, resolutionKeyRow("scope-3"),
		pspartycommercial.ResolutionKeyRevision{BaseVersion: 1, EffectiveFrom: future, RegisteredBy: "SYN-ISSUER#SYN-OPERATOR-01"},
		pspartycommercial.ResolutionKeySaved)

	listings, err := store.ListResolutionKeys(t.Context(), "tenant-1")
	if err != nil {
		t.Fatalf("列解析键：%v", err)
	}
	if len(listings) != 3 || listings[0].Row.CustomerAccountID != "customer-1" || listings[1].Row.CustomerAccountID != "customer-1" ||
		listings[2].Row.CustomerAccountID != "customer-b" {
		t.Fatalf("列表 = %+v, want customer-1 两版、customer-b 一版", listings)
	}
	pending, first := listings[0], listings[1]
	if pending.Version != 2 || pending.Started || !pending.EffectiveFrom.Equal(future) || pending.RegisteredBy != "SYN-ISSUER#SYN-OPERATOR-01" ||
		pending.Row.Scope != "scope-3" || pending.RegisteredAt.IsZero() {
		t.Fatalf("排在将来的一版 = %+v", pending)
	}
	if first.Version != 1 || !first.Started || !first.EffectiveFrom.IsZero() || first.RegisteredBy != "" || first.Row.SettlementCounterparty != "" {
		t.Fatalf("第一版 = %+v", first)
	}
	if got := listings[2].Row; got.SettlementCounterparty != "party-b" || got.SettlementChargeScope != "charge-1" || got.SettlementCurrency != "CNY" ||
		!slices.Equal(got.RequiredBases, settled.RequiredBases) {
		t.Fatalf("结算维读回 = %+v", got)
	}
}
