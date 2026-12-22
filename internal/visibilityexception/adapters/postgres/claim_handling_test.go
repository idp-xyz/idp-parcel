package postgres_test

import (
	"context"
	"errors"
	"net/url"
	"reflect"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 本文件对真实 PostgreSQL 证索赔办理这一侧：走到哪一步的判据在库里与领域里是同一组、办理记录逐格往返、收讫带撤销读回，以及租户自己的
// 索赔类型与索赔材料目录。

func claimReference(t *testing.T, batch, item string) domain.ClaimReference {
	t.Helper()
	return domain.ClaimReference{
		Batch: claimValue(t, domain.NewClaimBatchReference, batch),
		Item:  claimValue(t, domain.NewClaimItemID, item),
	}
}

func claimDB(t *testing.T) *bentopg.DB {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	return db
}

// 列表按库里那段表达式筛「走到哪一步」，办理页按领域的 Stage 答；两处各写一遍，这里逐格对照，漏改一处就在这里露出来。
func TestTheClaimStageIsTheSameInTheDatabaseAndInTheDomain(t *testing.T) {
	fixture := newCaseReviewFixture(t)
	ctx := t.Context()
	tenant := reviewValue(t, domain.NewTenantID, "tenant-a")
	now := time.Now().UTC().Truncate(time.Microsecond)
	screened := func(item string, screen domain.EligibilityScreen) *domain.ClaimItem {
		t.Helper()
		claim := receivedClaim(t, "batch-1", item)
		if err := claim.ScreenEligibility(screen, "basis", claimBaseAt.Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		return claim
	}
	supplement := func(item string, deadline time.Time) *domain.ClaimItem {
		t.Helper()
		claim := receivedClaim(t, "batch-1", item)
		if err := claim.AwaitSupplement("basis", claimSupplement(t, deadline), claimBaseAt.Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		return claim
	}
	conclude := func(item string, conclusion domain.LiabilityConclusion) *domain.ClaimItem {
		t.Helper()
		claim := screened(item, domain.ClaimEligible)
		if err := claim.ConcludeLiability(conclusion, claimBaseAt.Add(240*time.Hour), claimBaseAt.Add(2*time.Hour)); err != nil {
			t.Fatal(err)
		}
		return claim
	}
	concluded := conclude("concluded", domain.LiabilityNotEstablished)
	withdrawn := screened("withdrawn", domain.ClaimEligible)
	if err := withdrawn.Withdraw(claimBaseAt.Add(2 * time.Hour)); err != nil {
		t.Fatal(err)
	}
	claims := map[domain.ClaimStage]*domain.ClaimItem{
		domain.ClaimAwaitsScreening:    receivedClaim(t, "batch-1", "received"),
		domain.ClaimAwaitsSupplement:   supplement("supplement", now.Add(24*time.Hour)),
		domain.ClaimSupplementOverdue:  supplement("overdue", now.Add(-time.Hour)),
		domain.ClaimAwaitsConclusion:   screened("eligible", domain.ClaimEligible),
		domain.ClaimAwaitsCompensation: conclude("established", domain.LiabilityPartiallyEstablished),
		domain.ClaimStageConcluded:     concluded,
		domain.ClaimStageIneligible:    screened("ineligible", domain.ClaimIneligible),
		domain.ClaimStageWithdrawn:     withdrawn,
	}
	for stage, claim := range claims {
		if got := claim.Stage(now, nil, domain.ClaimCompensation{}); got != stage {
			t.Fatalf("领域答 %v，want %v", got, stage)
		}
		fixture.inTx(t, ctx, func(txCtx context.Context) error {
			_, err := fixture.claims.Save(txCtx, tenant, claim)
			return err
		})
	}
	page := func(filters url.Values) cataloguepage.Result[ports.ClaimItemCatalogueRow] {
		t.Helper()
		result, err := fixture.review.ListClaimItems(ctx, tenant, customerscope.All(), 20, pageQuery(t, ports.ClaimItemPages, filters))
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	counts := map[string]int64{}
	for _, count := range page(nil).Facets["stage"] {
		counts[count.Value] = count.Count
	}
	for stage, claim := range claims {
		rows := page(url.Values{"stage": {stage.String()}}).Rows
		if len(rows) != 1 || rows[0].ItemID != claim.ID().String() || rows[0].Stage != stage.String() {
			t.Fatalf("按 %s 筛出 %+v，want 只有 %s", stage, rows, claim.ID())
		}
		if counts[stage.String()] != 1 {
			t.Fatalf("分面 %s = %d，want 1", stage, counts[stage.String()])
		}
	}

	// 要的材料收齐了就回到待核资格，过没过补充期限都一样；那一笔收讫撤销了，又回到原来那一步。
	photos := claimValue(t, domain.NewMaterialRequirementReference, "photos/damage")
	for _, waiting := range []domain.ClaimStage{domain.ClaimAwaitsSupplement, domain.ClaimSupplementOverdue} {
		claim := claims[waiting]
		if got := claim.Stage(now, []domain.MaterialRequirementReference{photos}, domain.ClaimCompensation{}); got != domain.ClaimAwaitsScreening {
			t.Fatalf("%s 收齐后领域答 %v", waiting, got)
		}
		fixture.inTx(t, ctx, func(txCtx context.Context) error {
			_, err := fixture.registrar.RegisterReceipt(txCtx, tenant, ports.MaterialReceipt{
				Batch: claim.Batch(), Item: claim.ID(), Material: photos, ReceivedAt: now, ReceivedBy: "SYN-OPERATOR",
			})
			return err
		})
		if rows := page(url.Values{"stage": {waiting.String()}}).Rows; len(rows) != 0 {
			t.Fatalf("收齐之后仍在 %s：%+v", waiting, rows)
		}
		if rows := page(url.Values{"stage": {domain.ClaimAwaitsScreening.String()}}).Rows; len(rows) != 2 {
			t.Fatalf("收齐之后待核资格有 %d 项，want 2", len(rows))
		}
		fixture.inTx(t, ctx, func(txCtx context.Context) error {
			_, err := fixture.registrar.RevokeReceipt(txCtx, tenant, ports.MaterialReceiptRevocation{
				Batch: claim.Batch(), Item: claim.ID(), Material: photos, ReceivedAt: now, RevokedBy: "SYN-OPERATOR", RevokedAt: now,
			})
			return err
		})
		if rows := page(url.Values{"stage": {waiting.String()}}).Rows; len(rows) != 1 {
			t.Fatalf("撤销收讫之后 %s 有 %d 项，want 1", waiting, len(rows))
		}
	}

	// 有了结论还等不等核定赔付，看结算按哪一版结论核定过、定了多少。晚到的旧一次核定不盖过新的，所以每一格用各自的索赔项。
	for _, probe := range []struct {
		name       string
		conclusion domain.LiabilityConclusion
		sequence   int
		version    int
		total      int64
		want       domain.ClaimStage
	}{
		{"established-decided", domain.LiabilityFullyEstablished, 1, 1, 5000, domain.ClaimStageConcluded},
		{"established-zero", domain.LiabilityPartiallyEstablished, 1, 1, 0, domain.ClaimStageConcluded},
		{"established-on-another-version", domain.LiabilityFullyEstablished, 1, 2, 5000, domain.ClaimAwaitsCompensation},
		{"denied-after-paying", domain.LiabilityNotEstablished, 1, 2, 5000, domain.ClaimAwaitsCompensation},
		{"denied-after-zero", domain.LiabilityNotEstablished, 1, 2, 0, domain.ClaimStageConcluded},
		{"denied-and-settled", domain.LiabilityNotEstablished, 2, 1, 5000, domain.ClaimStageConcluded},
	} {
		claim := conclude(probe.name, probe.conclusion)
		compensation, err := domain.NewClaimCompensation(probe.sequence, probe.version, "USD", probe.total, now)
		if err != nil {
			t.Fatal(err)
		}
		if got := claim.Stage(now, nil, compensation); got != probe.want {
			t.Errorf("%s 领域答 %v，want %v", probe.name, got, probe.want)
		}
		fixture.inTx(t, ctx, func(txCtx context.Context) error {
			if _, err := fixture.claims.Save(txCtx, tenant, claim); err != nil {
				return err
			}
			return fixture.compensations.RecordClaimCompensation(txCtx, tenant, claim.Batch(), claim.ID(), compensation)
		})
		rows := page(url.Values{"q": {probe.name}}).Rows
		if len(rows) != 1 || rows[0].Stage != probe.want.String() || rows[0].CompensationCurrency != "USD" || rows[0].CompensationMinor != probe.total {
			t.Errorf("%s 库里答 %+v，want %v", probe.name, rows, probe.want)
		}
	}
}

// Covers: 结算送来的核定只往后走——晚到的旧一次不盖过新的；没核定过与他租户的读回零值。
func TestTheLatestCompensationStandsWhicheverArrivesLast(t *testing.T) {
	db := claimDB(t)
	compensations, err := adapter.NewClaimCompensations(db)
	if err != nil {
		t.Fatal(err)
	}
	claims, err := adapter.NewClaims(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant, claim := claimValue(t, domain.NewTenantID, "tenant-a"), claimReference(t, "batch-1", "item-1")
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		_, err := claims.Save(txCtx, tenant, receivedClaim(t, "batch-1", "item-1"))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	record := func(sequence int, total int64) {
		t.Helper()
		compensation, err := domain.NewClaimCompensation(sequence, 1, "USD", total, claimBaseAt)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
			return compensations.RecordClaimCompensation(txCtx, tenant, claim.Batch, claim.Item, compensation)
		}); err != nil {
			t.Fatal(err)
		}
	}
	record(1, 5000)
	record(3, 2000)
	record(2, 9000)
	standing, err := compensations.FindClaimCompensation(t.Context(), tenant, claim.Batch, claim.Item)
	if currency, total := standing.Amount(); err != nil || standing.Sequence() != 3 || currency != "USD" || total != 2000 || !standing.DecidedAt().Equal(claimBaseAt) {
		t.Fatalf("读回第 %d 次 %s %d err = %v", standing.Sequence(), currency, total, err)
	}
	if other, err := compensations.FindClaimCompensation(t.Context(), claimValue(t, domain.NewTenantID, "tenant-b"), claim.Batch, claim.Item); err != nil || other.Decided() {
		t.Fatalf("他租户读到了核定：%+v err = %v", other, err)
	}
}

func TestClaimHandlingRecordsRoundTripInOrder(t *testing.T) {
	db := claimDB(t)
	ctx := t.Context()
	tenant := claimValue(t, domain.NewTenantID, "tenant-a")
	claims, err := adapter.NewClaims(db)
	if err != nil {
		t.Fatal(err)
	}
	log, err := adapter.NewClaimHandling(db)
	if err != nil {
		t.Fatal(err)
	}
	reference, other := claimReference(t, "batch-1", "item-1"), claimReference(t, "batch-2", "item-1")
	records := []domain.ClaimHandlingRecord{
		{Action: domain.ClaimRecordedOnBehalf, Note: "SYN-MAIL-1"},
		{Action: domain.ClaimDimensionRuled, Note: "两件货各坏各的", Ruling: domain.ClaimNotDuplicate, Against: []domain.ClaimReference{other}},
		{Action: domain.ClaimEligibilityScreened, Screen: domain.ClaimAwaitingSupplement, Checks: []domain.ClaimCheck{
			{Dimension: domain.ClaimContractScopeDimension, Outcome: domain.ClaimCheckPassed, Finding: "CONTRACT_SCOPE_COVERS_KIND"},
			{Dimension: domain.ClaimFilingDeadlineDimension, Outcome: domain.ClaimCheckPassed, Finding: "FILING_DEADLINE_MET", RuleVersion: "t/csr/v1",
				StartEvent: "SYN-EVENT", StartedAt: claimBaseAt, Deadline: claimBaseAt.Add(240 * time.Hour)},
			{Dimension: domain.ClaimDuplicateDimension, Outcome: domain.ClaimCheckPassed, Finding: "NOT_DUPLICATE",
				Others: []domain.ClaimReference{other}, RuledBy: "SYN-OP-1"},
			{Dimension: domain.ClaimMaterialsDimension, Outcome: domain.ClaimCheckShortOfMaterials, Finding: "MATERIALS_MISSING",
				Required: []string{"SYN-PHOTO", "SYN-INVOICE"}, Missing: []string{"SYN-INVOICE"}},
		}},
		{Action: domain.ClaimSupplementExtended, Note: "客户在等证明", Deadline: claimBaseAt.Add(480 * time.Hour)},
		{Action: domain.ClaimLiabilityConcluded, Note: "监控显示我方跌落", Conclusion: domain.LiabilityFullyEstablished,
			Deadline: claimBaseAt.Add(720 * time.Hour), RuleVersion: "t/csr/v1"},
		{Action: domain.ClaimLiabilityReviewed, Note: "客户没有新证据", Conclusion: domain.LiabilityFullyEstablished},
		{Action: domain.ClaimWithdrawnOnBehalf, Note: "SYN-MAIL-2"},
	}
	for index := range records {
		records[index].RecordedBy = "SYN-OP-1"
		records[index].RecordedAt = claimBaseAt.Add(time.Duration(index) * time.Hour)
		if records[index], err = domain.NewClaimHandlingRecord(records[index]); err != nil {
			t.Fatalf("第 %d 笔的形状：%v", index, err)
		}
	}
	claim := receivedClaim(t, "batch-1", "item-1")
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		if _, err := claims.Save(txCtx, tenant, claim); err != nil {
			return err
		}
		for _, record := range records {
			if err := log.Append(txCtx, tenant, reference, record); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("落办理记录：%v", err)
	}
	stored, err := log.List(ctx, tenant, reference)
	if err != nil || len(stored) != len(records) {
		t.Fatalf("读回 %d 笔（%v），want %d", len(stored), err, len(records))
	}
	for index, record := range stored {
		record.RecordedAt = record.RecordedAt.UTC()
		if !reflect.DeepEqual(record, records[index]) {
			t.Errorf("第 %d 笔变形：\n got %+v\nwant %+v", index, record, records[index])
		}
	}
	foreign, err := log.List(ctx, claimValue(t, domain.NewTenantID, "tenant-b"), reference)
	if err != nil || len(foreign) != 0 {
		t.Fatalf("别的租户读到了 %d 笔（%v）", len(foreign), err)
	}
}

func TestClaimHandlingWritesRefuseToRunOutsideATransaction(t *testing.T) {
	db := claimDB(t)
	log, err := adapter.NewClaimHandling(db)
	if err != nil {
		t.Fatal(err)
	}
	compensations, err := adapter.NewClaimCompensations(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := compensations.RecordClaimCompensation(t.Context(), domain.TenantID{}, domain.ClaimBatchReference{}, domain.ClaimItemID{},
		domain.ClaimCompensation{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务记赔付核定应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := log.Append(t.Context(), domain.TenantID{}, domain.ClaimReference{}, domain.ClaimHandlingRecord{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务记办理记录应返回 ErrTransactionRequired，实得：%v", err)
	}
	terms, err := adapter.NewClaimTerms(db)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := terms.Save(t.Context(), domain.TenantID{}, ports.ClaimTerm{}, time.Time{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登记目录词应返回 ErrTransactionRequired，实得：%v", err)
	}
}

func TestReceiptsAreListedWithTheirRevocation(t *testing.T) {
	db := claimDB(t)
	ctx := t.Context()
	tenant := claimValue(t, domain.NewTenantID, "tenant-a")
	registrar, err := adapter.NewMaterialReceiptRegistrar(db)
	if err != nil {
		t.Fatal(err)
	}
	ledger, err := adapter.NewClaimMaterialReceipts(db)
	if err != nil {
		t.Fatal(err)
	}
	reference := claimReference(t, "batch-1", "item-1")
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		for index, material := range []string{"SYN-PHOTO", "SYN-INVOICE"} {
			if _, err := registrar.RegisterReceipt(txCtx, tenant, ports.MaterialReceipt{
				Batch: reference.Batch, Item: reference.Item, Material: claimValue(t, domain.NewMaterialRequirementReference, material),
				ReceivedAt: claimBaseAt.Add(time.Duration(index) * time.Hour), ReceivedBy: "SYN-OP-1",
			}); err != nil {
				return err
			}
		}
		_, err := registrar.RevokeReceipt(txCtx, tenant, ports.MaterialReceiptRevocation{
			Batch: reference.Batch, Item: reference.Item, Material: claimValue(t, domain.NewMaterialRequirementReference, "SYN-PHOTO"),
			ReceivedAt: claimBaseAt, RevokedBy: "SYN-OP-2", RevokedAt: claimBaseAt.Add(3 * time.Hour),
		})
		return err
	}); err != nil {
		t.Fatalf("登记收讫：%v", err)
	}
	listed, err := ledger.ListReceipts(ctx, tenant, reference)
	want := []ports.ClaimReceiptEntry{
		{Material: "SYN-PHOTO", ReceivedAt: claimBaseAt, ReceivedBy: "SYN-OP-1", RevokedBy: "SYN-OP-2", RevokedAt: claimBaseAt.Add(3 * time.Hour)},
		{Material: "SYN-INVOICE", ReceivedAt: claimBaseAt.Add(time.Hour), ReceivedBy: "SYN-OP-1"},
	}
	if err != nil || !reflect.DeepEqual(listed, want) {
		t.Fatalf("收讫 = %+v（%v），want %+v", listed, err, want)
	}
}

func TestClaimTermsKeepOneNamePerKind(t *testing.T) {
	db := claimDB(t)
	ctx := t.Context()
	tenant, other := claimValue(t, domain.NewTenantID, "tenant-a"), claimValue(t, domain.NewTenantID, "tenant-b")
	terms, err := adapter.NewClaimTerms(db)
	if err != nil {
		t.Fatal(err)
	}
	save := func(tenant domain.TenantID, kind ports.ClaimTermKind, ref, name string, want ports.ClaimTermSaveOutcome) {
		t.Helper()
		if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			outcome, err := terms.Save(txCtx, tenant, ports.ClaimTerm{Kind: kind, Ref: ref, Name: name}, claimBaseAt)
			if err == nil && outcome != want {
				t.Errorf("登 %s/%s = %s，want %s", ref, name, outcome, want)
			}
			return err
		}); err != nil {
			t.Fatalf("登 %s：%v", name, err)
		}
	}
	save(tenant, ports.ClaimKindTerm, "CLT-1", "受潮", ports.ClaimTermRegistered)
	save(tenant, ports.ClaimKindTerm, "CLT-1", "受潮", ports.ClaimTermAlreadyRegistered)
	save(tenant, ports.ClaimKindTerm, "CLT-2", "受潮", ports.ClaimTermNameTaken)
	save(tenant, ports.ClaimKindTerm, "CLT-1", "受潮变质", ports.ClaimTermRenamed)
	// 索赔类型与索赔材料各是一本，别的租户也各是一本：同名不互相占。
	save(tenant, ports.ClaimMaterialTerm, "CLT-3", "受潮变质", ports.ClaimTermRegistered)
	save(other, ports.ClaimKindTerm, "CLT-4", "受潮变质", ports.ClaimTermRegistered)
	listed, err := terms.ListTerms(ctx, tenant)
	want := []ports.ClaimTerm{
		{Kind: ports.ClaimKindTerm, Ref: "CLT-1", Name: "受潮变质"},
		{Kind: ports.ClaimMaterialTerm, Ref: "CLT-3", Name: "受潮变质"},
	}
	if err != nil || !reflect.DeepEqual(listed, want) {
		t.Fatalf("目录 = %+v（%v），want %+v", listed, err, want)
	}
}

func TestClaimEntryCatalogueAnswersOneCustomerOnly(t *testing.T) {
	db := claimDB(t)
	ctx := t.Context()
	tenant := claimValue(t, domain.NewTenantID, "tenant-a")
	registrar, err := adapter.NewCatalogRegistrar(db)
	if err != nil {
		t.Fatal(err)
	}
	catalogue, err := adapter.NewClaimTerms(db)
	if err != nil {
		t.Fatal(err)
	}
	header := ports.CatalogApprovalHeader{Version: "SYN-RULES-1", ApprovedBy: "SYN-OP-1"}
	customer := claimValue(t, domain.NewCustomerAccountReference, "customer-1")
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		for contract, owner := range map[string]string{"contract-1": "customer-1", "contract-2": "customer-2"} {
			if _, err := registrar.RegisterClaimEligibility(txCtx, tenant, ports.ClaimEligibilityRegistration{
				Header: header, Contract: claimValue(t, domain.NewContractScopeReference, contract),
				Customer: claimValue(t, domain.NewCustomerAccountReference, owner),
				CoveredKinds: []domain.ClaimKindReference{
					claimValue(t, domain.NewClaimKindReference, "LOSS"), claimValue(t, domain.NewClaimKindReference, "DAMAGE"),
				},
			}); err != nil {
				return err
			}
		}
		_, err := registrar.RegisterClaimAuthorization(txCtx, tenant, ports.ClaimAuthorizationRegistration{
			Header: header, Customer: customer,
			Applicants: []domain.ApplicantReference{claimValue(t, domain.NewApplicantReference, "applicant-1")},
		})
		return err
	}); err != nil {
		t.Fatalf("登记索赔前提：%v", err)
	}
	scopes, err := catalogue.ClaimScopesOf(ctx, tenant, customer)
	if want := []ports.ClaimScopeOption{{Contract: "contract-1", RuleVersion: "SYN-RULES-1", CoveredKinds: []string{"DAMAGE", "LOSS"}}}; err != nil || !reflect.DeepEqual(scopes, want) {
		t.Fatalf("合同范围 = %+v（%v），want %+v", scopes, err, want)
	}
	applicants, registered, err := catalogue.AuthorizedApplicantsOf(ctx, tenant, customer)
	if err != nil || !registered || !reflect.DeepEqual(applicants, []string{"applicant-1"}) {
		t.Fatalf("申请人 = %v / %v（%v）", applicants, registered, err)
	}
	// 没登过名单的客户答「没登」，不答「登了一份空的」：前者由人核实申请人，后者谁都不许代提。
	none, registered, err := catalogue.AuthorizedApplicantsOf(ctx, tenant, claimValue(t, domain.NewCustomerAccountReference, "customer-2"))
	if err != nil || registered || len(none) != 0 {
		t.Fatalf("没登名单的客户 = %v / %v（%v）", none, registered, err)
	}
}
