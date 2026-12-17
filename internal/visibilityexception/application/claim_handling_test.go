package application_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

func receiveClaim(t *testing.T, fixture *claimFixture, item string) *domain.ClaimItem {
	t.Helper()
	result, err := fixture.handler.ReceiveClaim(t.Context(), receiveCommand(t, item))
	if err != nil || result.Outcome() != application.ClaimReceived {
		t.Fatalf("受理 %s = %v / %v", item, result.Outcome(), err)
	}
	claim, _ := result.Claim()
	return claim
}

func ruleCommand(t *testing.T, item string, ruling domain.ClaimRuling) application.RuleClaimCommand {
	t.Helper()
	screen := screenCommand(t, item)
	return application.RuleClaimCommand{
		TenantID: screen.TenantID, Batch: screen.Batch, Item: screen.Item,
		Ruling: ruling, Reason: "看过两份开箱照片", Operator: claimOperator,
	}
}

func requirePhotos(t *testing.T, fixture *claimFixture) {
	t.Helper()
	fixture.eligibility.rules.Materials.Required = []domain.MaterialRequirementReference{
		mustValue(t, domain.NewMaterialRequirementReference, "SYN-PHOTOS"),
	}
}

func screenOf(t *testing.T, claim *domain.ClaimItem) domain.EligibilityScreen {
	t.Helper()
	screen, _ := claim.Screen()
	return screen
}

// 系统核不了的那几件由人裁定后当场重核：裁通过的往下走，裁不通过的是有依据的不予受理；裁定与重核各留一笔经过。
func TestARulingSettlesWhatTheSystemCannotCheckAndRescreensAtOnce(t *testing.T) {
	for name, testCase := range map[string]struct {
		arrange func(*testing.T, *claimFixture)
		ruling  domain.ClaimRuling
		want    domain.EligibilityScreen
	}{
		"期限规则没登，裁定没超期": {func(_ *testing.T, f *claimFixture) { f.eligibility.rules.FilingDeadline = ports.ClaimDeadlineRule{} }, domain.ClaimFiledWithinDeadline, domain.ClaimEligible},
		"丢件没有签收，裁定超期":  {func(_ *testing.T, f *claimFixture) { f.startFacts.recorded = false }, domain.ClaimFiledAfterDeadline, domain.ClaimIneligible},
		"材料规则没登，裁定材料够": {func(_ *testing.T, f *claimFixture) { f.eligibility.rules.Materials = ports.MinimumMaterialsRule{} }, domain.ClaimMaterialsSufficient, domain.ClaimEligible},
		"授权名单没登，核实过申请人": {func(_ *testing.T, f *claimFixture) {
			f.eligibility.rules.Authorization = ports.AuthorizationCatalogue{}
		}, domain.ClaimApplicantVerified, domain.ClaimEligible},
		"有同类索赔，裁定不是重复": {func(t *testing.T, f *claimFixture) { receiveClaim(t, f, "item-2") }, domain.ClaimNotDuplicate, domain.ClaimEligible},
		"有同类索赔，裁定是重复":  {func(t *testing.T, f *claimFixture) { receiveClaim(t, f, "item-2") }, domain.ClaimIsDuplicate, domain.ClaimIneligible},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newClaimFixture(t)
			claim := receiveClaim(t, fixture, "item-1")
			testCase.arrange(t, fixture)
			if before, err := fixture.handler.ScreenClaim(t.Context(), screenCommand(t, "item-1")); err != nil || before.Outcome() != application.HandleClaimUndecided {
				t.Fatalf("裁定之前 = %v / %v，want 未决", before.Outcome(), err)
			}
			result, err := fixture.handler.RuleClaim(t.Context(), ruleCommand(t, "item-1", testCase.ruling))
			if err != nil || result.Outcome() != application.ClaimRulingRecorded {
				t.Fatalf("裁定 = %v / %v", result.Outcome(), err)
			}
			if screening, present := result.Screening(); !present || screening.Outcome() != application.ClaimScreened {
				t.Fatalf("裁定之后没有当场重核：%v %v", present, screening.Outcome())
			}
			if got := screenOf(t, claim); got != testCase.want {
				t.Fatalf("资格 = %v，want %v", got, testCase.want)
			}
			records := fixture.handling.records[claim.Reference()]
			if len(records) != 2 || records[0].Action != domain.ClaimDimensionRuled || records[1].Action != domain.ClaimEligibilityScreened {
				t.Fatalf("办理记录 = %+v", records)
			}
			for _, check := range records[1].Checks {
				if check.Dimension == testCase.ruling.Dimension() && (check.RuledBy != claimOperator || check.Finding != testCase.ruling.String()) {
					t.Fatalf("留底没说这一件由谁裁定：%+v", check)
				}
			}
		})
	}
}

// 系统已有答案的、停在等依赖的，都不许人盖过去：申请人不在名单里就去改名单，合同不保就改登记。
func TestARulingCannotOverrideWhatTheSystemAnswers(t *testing.T) {
	for name, testCase := range map[string]struct {
		arrange func(*claimFixture)
		ruling  domain.ClaimRuling
	}{
		"期限算得出":    {func(*claimFixture) {}, domain.ClaimFiledWithinDeadline},
		"期限算出来已超":  {func(f *claimFixture) { f.startFacts.at = claimSubmittedAt.Add(-60 * 24 * time.Hour) }, domain.ClaimFiledWithinDeadline},
		"起算时刻调不通":  {func(f *claimFixture) { f.startFacts.err = errClaimDependency }, domain.ClaimFiledWithinDeadline},
		"申请人不在名单":  {func(f *claimFixture) { f.eligibility.rules.Authorization.AuthorizedApplicants = nil }, domain.ClaimApplicantVerified},
		"没有同类索赔":   {func(*claimFixture) {}, domain.ClaimNotDuplicate},
		"材料齐了":     {func(*claimFixture) {}, domain.ClaimMaterialsSufficient},
		"材料归集面调不通": {func(f *claimFixture) { f.evidence.err = errClaimDependency }, domain.ClaimMaterialsSufficient},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newClaimFixture(t)
			claim := receiveClaim(t, fixture, "item-1")
			testCase.arrange(fixture)
			result, err := fixture.handler.RuleClaim(t.Context(), ruleCommand(t, "item-1", testCase.ruling))
			if err != nil || result.Outcome() != application.ClaimRulingNotApplicable {
				t.Fatalf("裁定 = %v / %v，want RULING_NOT_APPLICABLE", result.Outcome(), err)
			}
			if len(fixture.handling.records[claim.Reference()]) != 0 {
				t.Fatal("不适用的裁定也记进了办理记录")
			}
		})
	}
}

var errClaimDependency = context.DeadlineExceeded

// 裁过「不是重复」之后又冒出一项同类索赔，那次裁定没看到它：要重新裁，不能替没见过的那一项作答。
func TestANotDuplicateRulingDoesNotCoverLaterClaims(t *testing.T) {
	fixture := newClaimFixture(t)
	fixture.eligibility.rules.FilingDeadline = ports.ClaimDeadlineRule{} // 让资格停在未决，裁定之后还审得着
	receiveClaim(t, fixture, "item-1")
	receiveClaim(t, fixture, "item-2")
	if result, err := fixture.handler.RuleClaim(t.Context(), ruleCommand(t, "item-1", domain.ClaimNotDuplicate)); err != nil ||
		result.Outcome() != application.ClaimRulingRecorded {
		t.Fatalf("裁定 = %v / %v", result.Outcome(), err)
	}
	receiveClaim(t, fixture, "item-3")
	result, err := fixture.handler.RuleClaim(t.Context(), ruleCommand(t, "item-1", domain.ClaimFiledWithinDeadline))
	if err != nil {
		t.Fatal(err)
	}
	if screening, _ := result.Screening(); screening.UndecidedReason() != application.EligibilityDuplicateUnresolved {
		t.Fatalf("新冒出的同类索赔被旧裁定放过了：%v / %v", screening.Outcome(), screening.UndecidedReason())
	}
}

// 补充期限之内材料不齐不归人裁；过了期限才定去留（`AT-VE-119`、`AT-VE-120`：到期本身不等于拒赔）。延了期就是又给一次机会。
func TestMaterialsAreRuledOnlyAfterTheSupplementWindowCloses(t *testing.T) {
	fixture := newClaimFixture(t)
	requirePhotos(t, fixture)
	claim := receiveClaim(t, fixture, "item-1")
	if result, err := fixture.handler.ScreenClaim(t.Context(), screenCommand(t, "item-1")); err != nil || result.Outcome() != application.ClaimAwaitingSupplement {
		t.Fatalf("材料不齐 = %v / %v", result.Outcome(), err)
	}
	if result, _ := fixture.handler.RuleClaim(t.Context(), ruleCommand(t, "item-1", domain.ClaimMaterialsNotSupplied)); result.Outcome() != application.ClaimRulingNotApplicable {
		t.Fatalf("期限没到就裁了：%v", result.Outcome())
	}
	requirement, _ := claim.Supplement()
	overdue := fixture.handlerAt(requirement.Deadline.Add(time.Hour))
	if result, err := overdue.ScreenClaim(t.Context(), screenCommand(t, "item-1")); err != nil || screenOf(t, claim) != domain.ClaimAwaitingSupplement {
		t.Fatalf("过期自己成了结论：%v / %v", result.Outcome(), err)
	}

	screen := screenCommand(t, "item-1")
	extend := application.ExtendClaimSupplementCommand{
		TenantID: screen.TenantID, Batch: screen.Batch, Item: screen.Item,
		Deadline: requirement.Deadline.Add(5 * 24 * time.Hour), Reason: "客户在等医院证明", Operator: claimOperator,
	}
	if result, err := overdue.ExtendClaimSupplement(t.Context(), extend); err != nil || result.Outcome() != application.ClaimSupplementExtended {
		t.Fatalf("延期 = %v / %v", result.Outcome(), err)
	}
	if result, _ := overdue.ExtendClaimSupplement(t.Context(), extend); result.NotAcceptedReason() != application.ClaimDeadlineNotLater {
		t.Fatalf("不晚于原截止的延期 = %v / %v", result.Outcome(), result.NotAcceptedReason())
	}
	if history := claim.Snapshot().DeadlineHistory; len(history) != 2 {
		t.Fatalf("期限版本 = %d，原期限要保留", len(history))
	}
	late := fixture.handlerAt(extend.Deadline.Add(time.Hour))
	if result, err := late.RuleClaim(t.Context(), ruleCommand(t, "item-1", domain.ClaimMaterialsNotSupplied)); err != nil || result.Outcome() != application.ClaimRulingRecorded {
		t.Fatalf("逾期裁定 = %v / %v", result.Outcome(), err)
	}
	if screenOf(t, claim) != domain.ClaimIneligible {
		t.Fatalf("资格 = %v，want 不予受理", screenOf(t, claim))
	}
}

// 规则没登补充期限时由审核方给一天；规则算得出时不看他给的。
func TestTheOperatorSetsTheSupplementDeadlineOnlyWithoutARule(t *testing.T) {
	given := claimSubmittedAt.Add(3 * 24 * time.Hour)
	for name, registered := range map[string]bool{"规则登了": true, "规则没登": false} {
		t.Run(name, func(t *testing.T) {
			fixture := newClaimFixture(t)
			requirePhotos(t, fixture)
			if !registered {
				fixture.eligibility.rules.Supplement = ports.ClaimDeadlineRule{}
			}
			claim := receiveClaim(t, fixture, "item-1")
			command := screenCommand(t, "item-1")
			command.SupplementBy = given
			if result, err := fixture.handler.ScreenClaim(t.Context(), command); err != nil || result.Outcome() != application.ClaimAwaitingSupplement {
				t.Fatalf("审核 = %v / %v", result.Outcome(), err)
			}
			requirement, _ := claim.Supplement()
			if requirement.Deadline.Equal(given) == registered {
				t.Fatalf("补充截止 = %s（审核方给的是 %s，规则登了 = %v）", requirement.Deadline, given, registered)
			}
		})
	}
}

// 复核后维持原结论：有一笔经过，没有新的一版，也不再交结算一次。
func TestAnUpheldReviewIsRecordedWithoutAnotherHandoff(t *testing.T) {
	fixture := newClaimFixture(t)
	seedEligibleClaim(t, fixture, "item-1")
	if _, err := fixture.handler.ConcludeClaim(t.Context(), concludeCommand(t, "item-1")); err != nil {
		t.Fatal(err)
	}
	conclude := concludeCommand(t, "item-1")
	review := application.ReviewClaimCommand{
		TenantID: conclude.TenantID, Batch: conclude.Batch, Item: conclude.Item,
		Conclusion: conclude.Conclusion, Basis: "客户没有新证据", Operator: claimOperator,
	}
	result, err := fixture.handler.ReviewClaim(t.Context(), review)
	if err != nil || result.Outcome() != application.ClaimConclusionUpheld {
		t.Fatalf("维持 = %v / %v", result.Outcome(), err)
	}
	claim, _ := result.Claim()
	if claim.ConclusionVersion() != 1 || len(fixture.settlement.intents) != 1 {
		t.Fatalf("version = %d，交结算 %d 次；维持原结论不该有新的一份", claim.ConclusionVersion(), len(fixture.settlement.intents))
	}
	records := fixture.handling.records[claim.Reference()]
	if last := records[len(records)-1]; last.Action != domain.ClaimLiabilityReviewed || last.Note != review.Basis {
		t.Fatalf("复核没留下经过：%+v", last)
	}
	review.Basis = " "
	if result, _ := fixture.handler.ReviewClaim(t.Context(), review); result.NotAcceptedReason() != application.ClaimBasisMissing {
		t.Fatalf("没写依据的复核 = %v / %v", result.Outcome(), result.NotAcceptedReason())
	}
}

// 撤回凭客户的要求；已有结论的撤不回；看不见那个客户的操作员得到的与查不到同一个答复。
func TestWithdrawalOnBehalfNeedsTheOriginalAndTheCustomerInSight(t *testing.T) {
	fixture := newClaimFixture(t)
	claim := receiveClaim(t, fixture, "item-1")
	screen := screenCommand(t, "item-1")
	everyone := func(domain.CustomerAccountReference) bool { return true }
	command := application.WithdrawClaimCommand{
		TenantID: screen.TenantID, Batch: screen.Batch, Item: screen.Item, Original: "SYN-MAIL-9", Operator: claimOperator,
	}
	if result, _ := fixture.handler.WithdrawClaim(t.Context(), command); result.NotAcceptedReason() != application.ClaimNotOnFile {
		t.Fatalf("看不见客户 = %v / %v", result.Outcome(), result.NotAcceptedReason())
	}
	command.Customers = everyone
	withoutOriginal := command
	withoutOriginal.Original = ""
	if result, _ := fixture.handler.WithdrawClaim(t.Context(), withoutOriginal); result.NotAcceptedReason() != application.ClaimBasisMissing {
		t.Fatalf("没有原件 = %v / %v", result.Outcome(), result.NotAcceptedReason())
	}
	if result, err := fixture.handler.WithdrawClaim(t.Context(), command); err != nil || result.Outcome() != application.ClaimWithdrawn || !claim.Withdrawn() {
		t.Fatalf("撤回 = %v / %v", result.Outcome(), err)
	}
	if result, _ := fixture.handler.WithdrawClaim(t.Context(), command); result.Outcome() != application.ClaimAlreadyWithdrawn {
		t.Fatalf("再撤 = %v", result.Outcome())
	}

	seedEligibleClaim(t, fixture, "item-2")
	if _, err := fixture.handler.ConcludeClaim(t.Context(), concludeCommand(t, "item-2")); err != nil {
		t.Fatal(err)
	}
	command.Item = mustValue(t, domain.NewClaimItemID, "item-2")
	if result, _ := fixture.handler.WithdrawClaim(t.Context(), command); result.Outcome() != application.ClaimConclusionAlreadyRecorded {
		t.Fatalf("撤已有结论的 = %v", result.Outcome())
	}
}

// claimCompensationDouble 答结算最近一次核定，零值是还没核定过。
type claimCompensationDouble struct{ standing domain.ClaimCompensation }

func (double *claimCompensationDouble) FindClaimCompensation(
	context.Context, domain.TenantID, domain.ClaimBatchReference, domain.ClaimItemID,
) (domain.ClaimCompensation, error) {
	return double.standing, nil
}

type receiptLedgerDouble struct{}

func (receiptLedgerDouble) ListReceipts(context.Context, domain.TenantID, domain.ClaimReference) ([]ports.ClaimReceiptEntry, error) {
	return nil, nil
}

// 看全貌只试算、不落库；资格定局之后看到的是当时留底的那一份，规则后来改了也不重算。
func TestDescribingAClaimPreviewsWithoutRecording(t *testing.T) {
	fixture := newClaimFixture(t)
	requirePhotos(t, fixture)
	claim := receiveClaim(t, fixture, "item-1")
	describe := func() application.ClaimDescription {
		t.Helper()
		// 真库每次读回的是新的一份；替身交的是同一个指针，这里拿快照重建一份，免得试算动到库里那一份。
		stored := fixture.claims.claims
		snapshot := claim.Snapshot()
		snapshot.Revision = 1 // 替身不发修订号；真库里落过的行至少是第一版
		copied, err := domain.RehydrateClaimItem(snapshot)
		if err != nil {
			t.Fatal(err)
		}
		tenant := mustValue(t, domain.NewTenantID, "tenant-1")
		fixture.claims.claims = map[claimKey]*domain.ClaimItem{{tenant: tenant, batch: claim.Batch(), item: claim.ID()}: copied}
		defer func() { fixture.claims.claims = stored }()
		description, found, err := fixture.handler.DescribeClaim(t.Context(), receiptLedgerDouble{}, tenant, claim.Reference())
		if err != nil || !found {
			t.Fatalf("全貌 = %v / %v", found, err)
		}
		return description
	}
	saves := fixture.claims.saves
	preview := describe()
	if preview.Stage != domain.ClaimAwaitsScreening || preview.Proposal == nil ||
		preview.Proposal.Outcome != application.ClaimAwaitingSupplement || preview.Proposal.SupplementBy.IsZero() || len(preview.Checks) != 5 {
		t.Fatalf("试算 = %+v / %+v", preview.Stage, preview.Proposal)
	}
	if fixture.claims.saves != saves || len(fixture.handling.records[claim.Reference()]) != 0 {
		t.Fatal("只是看一眼，却落了库")
	}

	if result, err := fixture.handler.ScreenClaim(t.Context(), screenCommand(t, "item-1")); err != nil || result.Outcome() != application.ClaimAwaitingSupplement {
		t.Fatalf("要客户补 = %v / %v", result.Outcome(), err)
	}
	if waiting := describe(); waiting.Stage != domain.ClaimAwaitsSupplement {
		t.Fatalf("要客户补之后在 %v", waiting.Stage)
	}
	fixture.evidence.received = fixture.eligibility.rules.Materials.Required
	if returned := describe(); returned.Stage != domain.ClaimAwaitsScreening {
		t.Fatalf("材料收齐之后在 %v，want 回到待核资格", returned.Stage)
	}
	if result, err := fixture.handler.ScreenClaim(t.Context(), screenCommand(t, "item-1")); err != nil || result.Outcome() != application.ClaimScreened {
		t.Fatalf("审核 = %v / %v", result.Outcome(), err)
	}
	fixture.eligibility.rules.KindCovered = false
	settled := describe()
	if settled.Proposal != nil || settled.Review == nil || settled.Review.Deadline.IsZero() || settled.Stage != domain.ClaimAwaitsConclusion {
		t.Fatalf("定局之后 = %+v", settled)
	}
	if settled.Checks[0].Outcome != domain.ClaimCheckPassed {
		t.Fatal("定局之后拿今天的规则重算了合同那一件")
	}

	// 责任成立之后等结算核定赔付；核定送来之后就不等了，全貌上看得到定了多少。
	if result, err := fixture.handler.ConcludeClaim(t.Context(), concludeCommand(t, "item-1")); err != nil || result.Outcome() != application.ClaimConcluded {
		t.Fatalf("认定责任 = %v / %v", result.Outcome(), err)
	}
	if concluded := describe(); concluded.Stage != domain.ClaimAwaitsCompensation || concluded.Compensation.Decided() {
		t.Fatalf("责任成立之后在 %v，赔付 %+v", concluded.Stage, concluded.Compensation)
	}
	decided, err := domain.NewClaimCompensation(1, 1, "USD", 4900, claim.SubmittedAt())
	if err != nil {
		t.Fatal(err)
	}
	fixture.compensations.standing = decided
	if paid := describe(); paid.Stage != domain.ClaimStageConcluded || paid.Compensation != decided {
		t.Fatalf("核定之后在 %v，赔付 %+v", paid.Stage, paid.Compensation)
	}
}

type accountViewDouble struct {
	customer string
	err      error
}

func (double accountViewDouble) FindCustomerAccount(context.Context, domain.TenantID, domain.TrackedParcelReference) (domain.CustomerAccountReference, bool, error) {
	if double.err != nil || double.customer == "" {
		return domain.CustomerAccountReference{}, false, double.err
	}
	customer, err := domain.NewCustomerAccountReference(double.customer)
	return customer, true, err
}

type entryCatalogueDouble struct{ owned bool }

func (double entryCatalogueDouble) ContractBelongsToCustomer(context.Context, domain.TenantID, domain.CustomerAccountReference, domain.ContractScopeReference) (bool, error) {
	return double.owned, nil
}

func (entryCatalogueDouble) ClaimScopesOf(context.Context, domain.TenantID, domain.CustomerAccountReference) ([]ports.ClaimScopeOption, error) {
	return []ports.ClaimScopeOption{{Contract: "contract-scope/v1", RuleVersion: "v1", CoveredKinds: []string{"LOSS"}}}, nil
}

func (entryCatalogueDouble) AuthorizedApplicantsOf(context.Context, domain.TenantID, domain.CustomerAccountReference) ([]string, bool, error) {
	return []string{"applicant-1"}, true, nil
}

// 代客户登记：客户由包裹查出来，提交时间是客户提出的那一刻，登进来的还要照样审核。
func TestRecordingOnBehalfUsesTheParcelsCustomerAndTheCustomersTime(t *testing.T) {
	everyone := func(domain.CustomerAccountReference) bool { return true }
	for name, testCase := range map[string]struct {
		accounts accountViewDouble
		owned    bool
		edit     func(*application.RecordClaimOnBehalfCommand)
		outcome  application.HandleClaimOutcome
		reason   application.HandleClaimNotAcceptedReason
	}{
		"登记":      {accountViewDouble{customer: "customer-1"}, true, nil, application.ClaimReceived, application.HandleClaimNotAcceptedReasonNone},
		"没写原件":    {accountViewDouble{customer: "customer-1"}, true, func(c *application.RecordClaimOnBehalfCommand) { c.Original = " " }, application.HandleClaimNotAccepted, application.ClaimBasisMissing},
		"提出时间在将来": {accountViewDouble{customer: "customer-1"}, true, func(c *application.RecordClaimOnBehalfCommand) { c.SubmittedAt = claimSubmittedAt.Add(48 * time.Hour) }, application.HandleClaimNotAccepted, application.ClaimSubmittedInFuture},
		"认不出客户":   {accountViewDouble{}, true, nil, application.HandleClaimNotAccepted, application.ClaimParcelNotAttributed},
		"不止一个客户":  {accountViewDouble{err: ports.ErrAmbiguousCustomerAccount}, true, nil, application.HandleClaimNotAccepted, application.ClaimParcelNotAttributed},
		"看不见这个客户": {accountViewDouble{customer: "customer-1"}, true, func(c *application.RecordClaimOnBehalfCommand) { c.Customers = nil }, application.HandleClaimNotAccepted, application.ClaimParcelNotAttributed},
		"合同不是他的":  {accountViewDouble{customer: "customer-1"}, false, nil, application.HandleClaimNotAccepted, application.ClaimContractNotOfCustomer},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newClaimFixture(t)
			entry, err := application.NewClaimEntryHandler(application.ClaimEntryDeps{
				Claims: fixture.handler, Accounts: testCase.accounts,
				Contracts: entryCatalogueDouble{owned: testCase.owned}, Catalogue: entryCatalogueDouble{},
			})
			if err != nil {
				t.Fatal(err)
			}
			command := application.RecordClaimOnBehalfCommand{
				TenantID: mustValue(t, domain.NewTenantID, "tenant-1"), Entry: mustValue(t, domain.NewClaimItemID, "entry-1"),
				Parcel: mustValue(t, domain.NewTrackedParcelReference, "parcel-1"), Contract: mustValue(t, domain.NewContractScopeReference, "contract-scope/v1"),
				Kind: mustValue(t, domain.NewClaimKindReference, "LOSS"), Applicant: mustValue(t, domain.NewApplicantReference, "applicant-1"),
				SubmittedAt: claimSubmittedAt.Add(-24 * time.Hour), Original: "SYN-MAIL-1", Operator: claimOperator, Customers: everyone,
			}
			if testCase.edit != nil {
				testCase.edit(&command)
			}
			result, err := entry.RecordOnBehalf(t.Context(), command)
			if err != nil || result.Outcome() != testCase.outcome || result.NotAcceptedReason() != testCase.reason {
				t.Fatalf("登记 = %v / %v / %v", result.Outcome(), result.NotAcceptedReason(), err)
			}
			if testCase.outcome != application.ClaimReceived {
				if len(fixture.claims.claims) != 0 {
					t.Fatal("没登成却落了一项索赔")
				}
				return
			}
			claim, _ := result.Claim()
			if claim.Customer().String() != "customer-1" || !claim.SubmittedAt().Equal(command.SubmittedAt) {
				t.Fatalf("客户 = %s，提交时间 = %s", claim.Customer(), claim.SubmittedAt())
			}
			if _, screened := claim.Screen(); screened {
				t.Fatal("代登记跳过了资格审核")
			}
			if again, err := entry.RecordOnBehalf(t.Context(), command); err != nil || again.Outcome() != application.ClaimExistingResult {
				t.Fatalf("重发 = %v / %v", again.Outcome(), err)
			}
			if records := fixture.handling.records[claim.Reference()]; len(records) != 1 || records[0].Note != "SYN-MAIL-1" {
				t.Fatalf("办理记录 = %+v", records)
			}
		})
	}
}
