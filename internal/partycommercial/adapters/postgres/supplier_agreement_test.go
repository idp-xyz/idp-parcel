package postgres_test

import (
	"context"
	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres/pcfixture"
	"net/url"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件对真实 PostgreSQL 16 证供应商商业协议册（票 party-commercial-context-gaps/03）：正文
// 往返、缺正文是合法缺席、同内容重放、异内容冲突、租户是身份不是过滤器、目录上列壳并带正文。

func newSupplierAgreementContents(t *testing.T) (*adapter.CommercialPublications, *adapter.SupplierAgreementContents, *adapter.OperationsCatalogue, bentoapp.Transactor) {
	t.Helper()
	repository, transactor, db := newDeclarationFixture(t)
	pcfixture.Supply(t, db, "tenant-1", "legal-1", "supplier-1")
	contents, err := adapter.NewSupplierAgreementContents(db)
	if err != nil {
		t.Fatalf("构造供应商协议读口：%v", err)
	}
	catalogue, err := adapter.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatalf("构造目录读面：%v", err)
	}
	return repository, contents, catalogue, transactor
}

func supplierAgreementOn(
	t *testing.T,
	version domain.CommercialVersion,
	supplier, purchasePlan string,
) domain.SupplierAgreement {
	t.Helper()
	agreement, err := domain.NewSupplierAgreement(
		version,
		pcValue(t, domain.NewPartyID, supplier),
		pcValue(t, domain.NewLegalEntityReference, "legal-1"),
		pcValue(t, domain.NewCommercialScopeReference, "scope-procurement"),
		pcValue(t, domain.NewPricingPlanReference, purchasePlan),
		version.Effective(),
	)
	if err != nil {
		t.Fatalf("new supplier agreement: %v", err)
	}
	return agreement
}

func mustSaveSupplierAgreement(
	t *testing.T,
	transactor bentoapp.Transactor,
	ctx context.Context,
	repository *adapter.CommercialPublications,
	agreement domain.SupplierAgreement,
) {
	t.Helper()
	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		outcome, err := repository.SaveSupplierAgreement(txCtx, agreement)
		if err != nil {
			return err
		}
		if outcome != ports.SupplierAgreementSaved {
			t.Fatalf("save outcome = %q, want SAVED", outcome)
		}
		return nil
	})
}

// Covers: CONTEXT「供应商商业协议在批准生效后，才能用于新的采购决定和供应商预期成本计算」
// ——正文往返后采购定价方案与供应商原样在场，方向恒为 BUY，生效区间内支持新的采购决定。
func TestSupplierAgreementRoundTripsThroughItsContentView(t *testing.T) {
	repository, contents, _, transactor := newSupplierAgreementContents(t)
	ctx := t.Context()

	version := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-1", "v1", "digest-a1")
	mustSaveVersion(t, transactor, ctx, repository, version)
	mustSaveSupplierAgreement(t, transactor, ctx, repository,
		supplierAgreementOn(t, version, "supplier-1", "plan-buy-1"))

	agreement, found, err := contents.LoadSupplierAgreement(ctx, pcTenant(t, "tenant-1"), version)
	if err != nil || !found {
		t.Fatalf("读回：found=%v err=%v", found, err)
	}
	if agreement.Supplier().String() != "supplier-1" || agreement.PurchasePricingPlan().String() != "plan-buy-1" {
		t.Fatalf("正文被改动了：%#v", agreement)
	}
	if agreement.Scope().String() != "scope-procurement" || agreement.LegalEntity().String() != "legal-1" {
		t.Fatalf("范围或法人被改动了：%#v", agreement)
	}
	if agreement.Direction() != domain.BuyDirection {
		t.Fatalf("方向 = %q", agreement.Direction())
	}
	if !agreement.SupportsProcurementAt(effectiveAtRow.Add(24 * time.Hour)) {
		t.Fatal("生效区间内的协议不支持新的采购决定")
	}
	if !agreement.Version().SameVersionAs(version) {
		t.Fatal("正文挂回了另一个版本")
	}
}

// Covers: 缺正文是合法缺席（found=false）——壳可先入册，正文随发布登记。
func TestASupplierAgreementVersionWithoutContentIsNotFound(t *testing.T) {
	repository, contents, _, transactor := newSupplierAgreementContents(t)
	ctx := t.Context()

	version := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-bare", "v1", "digest-ab")
	mustSaveVersion(t, transactor, ctx, repository, version)

	if _, found, err := contents.LoadSupplierAgreement(ctx, pcTenant(t, "tenant-1"), version); err != nil || found {
		t.Fatalf("没正文：found=%v err=%v，应是 found=false 且无 error", found, err)
	}
}

// Covers: ADR-0031——同内容重放答`已登记`，换采购定价方案答`内容冲突`，原行不动。
func TestSavingASupplierAgreementTwiceIsAReplayAndAChangedPlanConflicts(t *testing.T) {
	repository, contents, _, transactor := newSupplierAgreementContents(t)
	ctx := t.Context()

	version := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-1", "v1", "digest-a1")
	mustSaveVersion(t, transactor, ctx, repository, version)
	original := supplierAgreementOn(t, version, "supplier-1", "plan-buy-1")
	mustSaveSupplierAgreement(t, transactor, ctx, repository, original)

	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		outcome, err := repository.SaveSupplierAgreement(txCtx, original)
		if err != nil {
			return err
		}
		if outcome != ports.SupplierAgreementAlreadyRegistered {
			t.Fatalf("replay outcome = %q, want ALREADY_REGISTERED", outcome)
		}
		return nil
	})

	changed := supplierAgreementOn(t, version, "supplier-1", "plan-buy-2")
	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		outcome, err := repository.SaveSupplierAgreement(txCtx, changed)
		if err != nil {
			return err
		}
		if outcome != ports.SupplierAgreementContentConflict {
			t.Fatalf("conflict outcome = %q, want CONTENT_CONFLICT", outcome)
		}
		return nil
	})

	agreement, found, err := contents.LoadSupplierAgreement(ctx, pcTenant(t, "tenant-1"), version)
	if err != nil || !found {
		t.Fatalf("读回：found=%v err=%v", found, err)
	}
	if agreement.PurchasePricingPlan().String() != "plan-buy-1" {
		t.Fatalf("冲突写入改动了原行：%q", agreement.PurchasePricingPlan())
	}
}

// Covers: ADR-0003——拿他租户身份读本租户版本是 error 且不交内容；他租户的正文不进本租户读口。
func TestSupplierAgreementContentIsBoundToItsTenant(t *testing.T) {
	repository, contents, _, transactor := newSupplierAgreementContents(t)
	ctx := t.Context()

	mine := policyVersionInTenant(t, "tenant-1", domain.SupplierAgreementObject, "agreement-1", "v1", "digest-mine")
	theirs := policyVersionInTenant(t, "tenant-2", domain.SupplierAgreementObject, "agreement-1", "v1", "digest-theirs")
	mustSaveVersion(t, transactor, ctx, repository, mine)
	mustSaveVersion(t, transactor, ctx, repository, theirs)
	mustSaveSupplierAgreement(t, transactor, ctx, repository,
		supplierAgreementOn(t, theirs, "supplier-2", "plan-buy-9"))

	if _, found, err := contents.LoadSupplierAgreement(ctx, pcTenant(t, "tenant-2"), mine); err == nil || found {
		t.Fatalf("拿他租户身份读本租户版本：found=%v err=%v", found, err)
	}
	if _, found, err := contents.LoadSupplierAgreement(ctx, pcTenant(t, "tenant-1"), mine); err != nil || found {
		t.Fatalf("他租户的正文进了本租户的读口：found=%v err=%v", found, err)
	}
}

// Covers: 目录上列的是版本壳，正文左连接——壳在正文缺是合法状态，HasContent 分它们
// （判据同 CustomerContractCatalogueRow.HasContent）。
func TestSupplierAgreementCatalogueListsShellsAndTheirContent(t *testing.T) {
	repository, _, catalogue, transactor := newSupplierAgreementContents(t)
	ctx := t.Context()

	withContent := lastingVersionOfKind(t, domain.SupplierAgreementObject, "agreement-1", "v1", "digest-a1")
	bare := lastingVersionOfKind(t, domain.SupplierAgreementObject, "agreement-2", "v1", "digest-a2")
	mustSaveVersion(t, transactor, ctx, repository, withContent)
	mustSaveVersion(t, transactor, ctx, repository, bare)
	mustSaveSupplierAgreement(t, transactor, ctx, repository,
		supplierAgreementOn(t, withContent, "supplier-1", "plan-buy-1"))

	rows, err := rowsOf(catalogue.ListSupplierAgreements(ctx, pcTenant(t, "tenant-1"), 10, firstPage(t, ports.SupplierAgreementPages)))
	if err != nil {
		t.Fatalf("上列供应商协议：%v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("上列 %d 行，want 2（壳在正文缺的版本照样在列）", len(rows))
	}
	byObject := map[string]ports.SupplierAgreementCatalogueRow{}
	for _, row := range rows {
		byObject[row.ObjectID] = row
	}
	full := byObject["agreement-1"]
	if !full.HasContent || full.Supplier != "supplier-1" || full.PurchasePlan != "plan-buy-1" ||
		full.LegalEntity != "legal-1" || full.AgreementScope != "scope-procurement" {
		t.Fatalf("带正文的行 = %#v", full)
	}
	if !full.AgreementEffectiveStartsAt.Equal(withContent.Effective().StartsAt()) || !full.HasAgreementEffectiveEnd {
		t.Fatalf("正文区间没有原样上列：%#v", full)
	}
	shell := byObject["agreement-2"]
	if shell.HasContent || shell.Supplier != "" || shell.PurchasePlan != "" {
		t.Fatalf("只有壳的行带了正文：%#v", shell)
	}
	if shell.Scope != "scope-1" || shell.Status != "EFFECTIVE" {
		t.Fatalf("壳字段没有照列：%#v", shell)
	}
}

// 另约定的采购价卡按声明顺序往返；同几张卡重放答`已登记`，换一张答`内容冲突`；目录行带上这几张，q 能搜到。
func TestSupplierAgreementAdditionalPurchasePlansRoundTrip(t *testing.T) {
	repository, contents, catalogue, transactor := newSupplierAgreementContents(t)
	ctx := t.Context()

	version := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-agg", "v1", "digest-agg")
	mustSaveVersion(t, transactor, ctx, repository, version)
	withPlans := func(plans ...string) domain.SupplierAgreement {
		t.Helper()
		references := make([]domain.PricingPlanReference, 0, len(plans))
		for _, plan := range plans {
			references = append(references, pcValue(t, domain.NewPricingPlanReference, plan))
		}
		agreement, err := supplierAgreementOn(t, version, "supplier-agg", "plan-buy-usps").WithAdditionalPurchasePlans(references)
		if err != nil {
			t.Fatalf("with additional plans: %v", err)
		}
		return agreement
	}
	mustSaveSupplierAgreement(t, transactor, ctx, repository, withPlans("plan-buy-ups", "plan-buy-fedex"))

	agreement, found, err := contents.LoadSupplierAgreement(ctx, pcTenant(t, "tenant-1"), version)
	if err != nil || !found {
		t.Fatalf("读回：found=%v err=%v", found, err)
	}
	if got := agreement.AdditionalPurchasePlans(); len(got) != 2 || got[0].String() != "plan-buy-ups" || got[1].String() != "plan-buy-fedex" {
		t.Fatalf("另约定的卡没有照序往返：%v", got)
	}

	for _, attempt := range []struct {
		agreement domain.SupplierAgreement
		want      ports.SupplierAgreementSaveOutcome
	}{
		{withPlans("plan-buy-ups", "plan-buy-fedex"), ports.SupplierAgreementAlreadyRegistered},
		{withPlans("plan-buy-ups", "plan-buy-ontrac"), ports.SupplierAgreementContentConflict},
		{supplierAgreementOn(t, version, "supplier-agg", "plan-buy-usps"), ports.SupplierAgreementContentConflict},
	} {
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			outcome, err := repository.SaveSupplierAgreement(txCtx, attempt.agreement)
			if err != nil {
				return err
			}
			if outcome != attempt.want {
				t.Fatalf("outcome = %q, want %q", outcome, attempt.want)
			}
			return nil
		})
	}

	page := pageQuery(t, ports.SupplierAgreementPages, url.Values{"q": {"plan-buy-fedex"}})
	rows, err := rowsOf(catalogue.ListSupplierAgreements(ctx, pcTenant(t, "tenant-1"), 10, page))
	if err != nil {
		t.Fatalf("上列供应商协议：%v", err)
	}
	if len(rows) != 1 || len(rows[0].AdditionalPurchasePlans) != 2 || rows[0].AdditionalPurchasePlans[1] != "plan-buy-fedex" {
		t.Fatalf("目录行没带上另约定的卡或 q 没搜到：%#v", rows)
	}
}

// 责任条款两张表随正文往返：同一份重放答`已登记`，改一格、整节拿掉都答`内容冲突`；按版本点读与目录行同样带上它。
func TestSupplierAgreementLiabilityRoundTrips(t *testing.T) {
	repository, contents, catalogue, transactor := newSupplierAgreementContents(t)
	ctx := t.Context()
	version := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-liability", "v1", "digest-liability")
	mustSaveVersion(t, transactor, ctx, repository, version)
	withLiability := func(claimDays int) domain.SupplierAgreement {
		t.Helper()
		general, err := domain.SupplierClaimLimitOf("", "DELIVERY", 7, claimDays, "NATURAL-DAYS:Asia/Shanghai", "DELIVERED")
		if err != nil {
			t.Fatalf("limit: %v", err)
		}
		loss, err := domain.SupplierClaimLimitOf("loss", "SERVICE", 0, 60, "NATURAL-DAYS:Asia/Shanghai", "SENT")
		if err != nil {
			t.Fatalf("limit: %v", err)
		}
		rule, err := domain.NewClaimCompensationRule(domain.ClaimCompensationTerms{
			Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 8_000, Currency: pcValue(t, domain.NewCurrencyCode, "USD"),
			ParcelCapMinor: 10_000, FreightRefundBasisPoints: 10_000,
		})
		if err != nil {
			t.Fatalf("rule: %v", err)
		}
		liability, err := domain.NewSupplierLiability([]domain.SupplierClaimLimit{general, loss}, []domain.ClaimCompensationRule{rule})
		if err != nil {
			t.Fatalf("liability: %v", err)
		}
		agreement, err := supplierAgreementOn(t, version, "supplier-liable", "plan-buy-1").WithLiability(liability)
		if err != nil {
			t.Fatalf("with liability: %v", err)
		}
		return agreement
	}
	mustSaveSupplierAgreement(t, transactor, ctx, repository, withLiability(30))

	wanted, _ := withLiability(30).Liability()
	agreement, found, err := contents.LoadSupplierAgreement(ctx, pcTenant(t, "tenant-1"), version)
	if err != nil || !found {
		t.Fatalf("读回：found=%v err=%v", found, err)
	}
	if got, agreed := agreement.Liability(); !agreed || !got.Equal(wanted) {
		t.Fatalf("责任条款没有原样往返：%+v", got)
	}
	read, err := contents.LoadSupplierAgreementVersion(ctx, pcTenant(t, "tenant-1"), version.ObjectID(), version.Version())
	if err != nil || !read.HasAgreement {
		t.Fatalf("按版本点读：%+v %v", read, err)
	}
	if got, agreed := read.Agreement.Liability(); !agreed || !got.Equal(wanted) {
		t.Fatalf("按版本点读没带上责任条款：%+v", got)
	}
	for _, attempt := range []struct {
		agreement domain.SupplierAgreement
		want      ports.SupplierAgreementSaveOutcome
	}{
		{withLiability(30), ports.SupplierAgreementAlreadyRegistered},
		{withLiability(45), ports.SupplierAgreementContentConflict},
		{supplierAgreementOn(t, version, "supplier-liable", "plan-buy-1"), ports.SupplierAgreementContentConflict},
	} {
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			outcome, err := repository.SaveSupplierAgreement(txCtx, attempt.agreement)
			if err != nil {
				return err
			}
			if outcome != attempt.want {
				t.Fatalf("outcome = %q, want %q", outcome, attempt.want)
			}
			return nil
		})
	}
	rows, err := rowsOf(catalogue.ListSupplierAgreements(ctx, pcTenant(t, "tenant-1"), 10, pageQuery(t, ports.SupplierAgreementPages, url.Values{"q": {"agreement-liability"}})))
	if err != nil || len(rows) != 1 {
		t.Fatalf("上列：%d 行，%v", len(rows), err)
	}
	if limits := rows[0].ClaimLimits; len(limits) != 2 || limits[0].NoticeDays != 7 || limits[0].CountsWhen != "DELIVERED" || limits[1].ClaimKind != "loss" {
		t.Fatalf("目录行的期限 = %+v", limits)
	}
	if rules := rows[0].Compensations; len(rules) != 1 || rules[0].ParcelCapMinor != 10_000 || rules[0].Currency != "USD" {
		t.Fatalf("目录行的赔付 = %+v", rules)
	}
}

// Covers: 按两段式指称读那一版协议的责任条款——写了的原样交出，没写的那一版与没有的那一版都答没有，别的租户读不到。
func TestSupplierAgreementLiabilityIsReadByItsQualifiedVersion(t *testing.T) {
	repository, transactor, db := newDeclarationFixture(t)
	ctx := t.Context()
	limit, err := domain.SupplierClaimLimitOf("", "SERVICE", 0, 30, "NATURAL-DAYS:Asia/Shanghai", "SENT")
	if err != nil {
		t.Fatal(err)
	}
	wanted, err := domain.NewSupplierLiability([]domain.SupplierClaimLimit{limit}, nil)
	if err != nil {
		t.Fatal(err)
	}
	liable := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-liable", "v2", "digest-liable")
	mustSaveVersion(t, transactor, ctx, repository, liable)
	agreement, err := supplierAgreementOn(t, liable, "supplier-liable", "plan-buy-1").WithLiability(wanted)
	if err != nil {
		t.Fatal(err)
	}
	mustSaveSupplierAgreement(t, transactor, ctx, repository, agreement)
	silent := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-silent", "v1", "digest-silent")
	mustSaveVersion(t, transactor, ctx, repository, silent)
	mustSaveSupplierAgreement(t, transactor, ctx, repository, supplierAgreementOn(t, silent, "supplier-silent", "plan-buy-1"))

	view, err := adapter.NewSupplierAgreementLiabilities(db)
	if err != nil {
		t.Fatal(err)
	}
	got, agreed, err := view.LoadSupplierAgreementLiability(ctx, pcTenant(t, "tenant-1"), pcValue(t, domain.NewCommercialVersionLabel, "agreement-liable/v2"))
	if err != nil || !agreed || !got.Equal(wanted) {
		t.Fatalf("读回 = %+v %v %v", got, agreed, err)
	}
	for _, asked := range [][2]string{{"tenant-1", "agreement-silent/v1"}, {"tenant-1", "agreement-liable/v1"}, {"tenant-2", "agreement-liable/v2"}} {
		if _, agreed, err := view.LoadSupplierAgreementLiability(ctx, pcTenant(t, asked[0]), pcValue(t, domain.NewCommercialVersionLabel, asked[1])); err != nil || agreed {
			t.Errorf("%s 的 %s = %v %v", asked[0], asked[1], agreed, err)
		}
	}
}

func TestSupplierTerminationPreservesPastDecisionsAndEvidence(t *testing.T) {
	repo, contents, catalogue, tx := newSupplierAgreementContents(t)
	ctx := t.Context()
	v := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-t", "v1", "digest-t")
	mustSaveVersion(t, tx, ctx, repo, v)
	a, err := supplierAgreementOn(t, v, "supplier-1", "plan").WithProfile(&domain.AgreementProfile{Name: "合成运输协议", Services: []string{"AIR_LINEHAUL"}, ReminderDays: 15})
	if err != nil {
		t.Fatal(err)
	}
	mustSaveSupplierAgreement(t, tx, ctx, repo, a)
	at := effectiveAtRow.Add(24 * time.Hour)
	c := ports.SupplierTermination{Tenant: v.Tenant(), ObjectID: v.ObjectID().String(), Version: "v1", Actor: "SYN-A", Reason: "SYN-END"}
	for _, want := range []bool{true, false} {
		mustWithinPublicationTransaction(t, tx, ctx, func(ctx context.Context) error {
			ok, err := repo.TerminateSupplierAgreement(ctx, c, at)
			if err == nil && ok != want {
				t.Fatalf("终止结果 %v，预期 %v", ok, want)
			}
			return err
		})
	}
	read, ok, err := contents.LoadSupplierAgreement(ctx, v.Tenant(), v)
	if err != nil || !ok || read.Profile() == nil || !read.SupportsProcurementAt(at.Add(-time.Second)) || read.SupportsProcurementAt(at) {
		t.Fatalf("终止前后采购资格错误 %v", err)
	}
	rows, err := rowsOf(catalogue.ListSupplierAgreements(ctx, v.Tenant(), 10, firstPage(t, ports.SupplierAgreementPages)))
	if err != nil || len(rows) != 1 || len(rows[0].Events) != 1 || rows[0].Events[0].Reason != c.Reason || rows[0].Profile.Name != a.Profile().Name {
		t.Fatalf("终止历史与协议不一致 %v %v", rows, err)
	}
}

func TestSupplierQualificationEndsAtRevocationForNewProcurementOnly(t *testing.T) {
	repo, tx, db := newDeclarationFixture(t)
	contents, err := adapter.NewSupplierAgreementContents(db)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	v := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "agreement-q", "v1", "digest-q")
	mustSaveVersion(t, tx, ctx, repo, v)
	a := supplierAgreementOn(t, v, "supplier-1", "plan")
	mustSaveSupplierAgreement(t, tx, ctx, repo, a)
	at := effectiveAtRow.Add(24 * time.Hour)
	check := func(when time.Time, want bool) {
		t.Helper()
		got, ok, err := contents.LoadSupplierAgreement(ctx, v.Tenant(), v)
		if err != nil || !ok || got.SupportsProcurementAt(when) != want {
			t.Fatalf("采购资格 %v，预期 %v：%v", when, want, err)
		}
	}
	check(at, false)
	pcfixture.Supply(t, db, v.Tenant().String(), "legal-1", "supplier-1")
	check(at, true)
	mustWithinPublicationTransaction(t, tx, ctx, func(ctx context.Context) error {
		e, err := db.RequireExecutor(ctx)
		if err != nil {
			return err
		}
		_, err = e.Exec(ctx, `INSERT INTO party_commercial.party_relationship_registration(tenant_id,relationship_id,revision,holder_party_id,counterparty_party_id,role,scope_ref,basis_ref,status,effective_starts_at,approval_ref,approved_at,content_digest,snapshot,ended_at,end_basis)
   SELECT tenant_id,relationship_id,2,holder_party_id,counterparty_party_id,role,scope_ref,basis_ref,'REVOKED',effective_starts_at,approval_ref,approved_at,'SYN-END',snapshot,$1,'SYN-END'
   FROM party_commercial.party_relationship_registration WHERE tenant_id=$2 AND holder_party_id=$3`, at, v.Tenant().String(), a.Supplier().String())
		return err
	})
	check(at.Add(-time.Second), true)
	check(at, false)
}

func TestSupplierAgreementReservesBothScopeReferencesBeforeTheyHaveNames(t *testing.T) {
	repo, tx, db := newDeclarationFixture(t)
	ctx := t.Context()
	v := effectiveVersionOfKind(t, domain.SupplierAgreementObject, "SA-000007", "v1", "digest-scope")
	mustSaveVersion(t, tx, ctx, repo, v)
	agreement := supplierAgreementOn(t, v, "supplier-1", "plan")
	mustSaveSupplierAgreement(t, tx, ctx, repo, agreement)
	q, err := db.ReadExecutor(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var count int
	err = q.QueryRow(ctx, `SELECT count(*) FROM document_numbering.master_code WHERE tenant_id=$1 AND space='COMMERCIAL_SCOPE' AND code IN ($2,$3) AND registered_at IS NOT NULL`, v.Tenant().String(), v.Scope().String(), agreement.Scope().String()).Scan(&count)
	if err != nil || count != 2 {
		t.Fatalf("已引用未命名范围占用 %d，预期 2：%v", count, err)
	}
}
