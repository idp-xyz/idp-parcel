package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 本文件是索赔受理之后由人办的几步：裁定系统核不了的事、批准补充延期、凭客户的要求撤回。每一步各记一笔办理记录，与索赔那一步
// 同一事务。

// RuleClaimCommand 是一次裁定。裁定词本身说明了裁的是哪一件事；理由必备。
type RuleClaimCommand struct {
	TenantID domain.TenantID
	Batch    domain.ClaimBatchReference
	Item     domain.ClaimItemID
	Ruling   domain.ClaimRuling
	Reason   string
	Operator string
}

// ExtendClaimSupplementCommand 是批准一次补充延期：新截止与理由。只有申请、没有批准时不走这里，原期限继续有效（`AT-VE-118`）。
type ExtendClaimSupplementCommand struct {
	TenantID domain.TenantID
	Batch    domain.ClaimBatchReference
	Item     domain.ClaimItemID
	Deadline time.Time
	Reason   string
	Operator string
}

// WithdrawClaimCommand 是凭客户的撤回要求撤回一项索赔。Original 是客户那份要求的编号或存档引用，必备。Customers 是这位操作员看得见
// 哪些客户账户：替客户办事的几步都只办看得见的客户。
type WithdrawClaimCommand struct {
	TenantID  domain.TenantID
	Batch     domain.ClaimBatchReference
	Item      domain.ClaimItemID
	Original  string
	Operator  string
	Customers CustomerSight
}

// CustomerSight 答一位操作员看不看得见一个货主客户账户（操作者册上的客户可见范围）。nil 当看不见：装配漏接时宁可办不了，也不越界。
type CustomerSight func(domain.CustomerAccountReference) bool

func (sight CustomerSight) sees(account domain.CustomerAccountReference) bool {
	return sight != nil && sight(account)
}

// RuleClaim 记下一次裁定，并照它当场重核一遍：裁完还要人再点一次「审核」的话，中间那段时间索赔看起来什么也没发生。
//
// 只收系统此刻核不了、而人判得了的那几件（rulingsOpen）：系统已有答案的不许盖过去——申请人不在名单里就去改名单，合同不保就去改登记，
// 规则算得出期限就照规则；停在等依赖的，依赖回来自己就有答案。
func (handler *HandleClaimHandler) RuleClaim(ctx context.Context, command RuleClaimCommand) (HandleClaimResult, error) {
	claim, result, ok := handler.loadClaim(ctx, command.TenantID, command.Batch, command.Item)
	if !ok {
		return result, nil
	}
	if !present(command.Reason) || !present(command.Operator) {
		return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimBasisMissing}, nil
	}
	if claim.Withdrawn() {
		return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimIsWithdrawn}, nil
	}
	if screen, screened := claim.Screen(); screened && screen != domain.ClaimAwaitingSupplement {
		return HandleClaimResult{outcome: ClaimScreenAlreadyRecorded, claim: claim}, nil
	}

	now := handler.deps.Clock.Now()
	_, verdicts, undecided, err := handler.assess(ctx, command.TenantID, claim, now)
	if err != nil {
		return HandleClaimResult{}, err
	}
	if undecided != HandleClaimUndecidedReasonNone {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: undecided}, nil
	}
	record := domain.ClaimHandlingRecord{
		Action:     domain.ClaimDimensionRuled,
		Note:       command.Reason,
		Ruling:     command.Ruling,
		RecordedBy: command.Operator,
		RecordedAt: now,
	}
	open := false
	for _, verdict := range verdicts {
		for _, ruling := range rulingsOpen(verdict, claim, now) {
			if ruling == command.Ruling {
				open = true
				if ruling.Dimension() == domain.ClaimDuplicateDimension {
					record.Against = verdict.check.Others
				}
			}
		}
	}
	if !open {
		return HandleClaimResult{outcome: ClaimRulingNotApplicable, claim: claim}, nil
	}
	if err := handler.note(ctx, command.TenantID, claim, record); err != nil {
		return HandleClaimResult{}, err
	}
	screening, err := handler.screen(ctx, command.TenantID, claim, command.Operator, time.Time{})
	if err != nil {
		return HandleClaimResult{}, err
	}
	// 重核落库时有人先动过这项索赔：裁定看的已经不是当前那一版，连同这笔裁定一起不作数（装配处据此回滚）。
	if screening.outcome == ClaimConcurrentlyChanged {
		return screening, nil
	}
	return HandleClaimResult{outcome: ClaimRulingRecorded, claim: claim, screening: &screening}, nil
}

// ExtendClaimSupplement 批准补充延期：新期限入列，原期限保留（`AT-VE-117`）。
func (handler *HandleClaimHandler) ExtendClaimSupplement(ctx context.Context, command ExtendClaimSupplementCommand) (HandleClaimResult, error) {
	claim, result, ok := handler.loadClaim(ctx, command.TenantID, command.Batch, command.Item)
	if !ok {
		return result, nil
	}
	refused := func(reason HandleClaimNotAcceptedReason) (HandleClaimResult, error) {
		return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: reason}, nil
	}
	if !present(command.Reason) || !present(command.Operator) {
		return refused(ClaimBasisMissing)
	}
	if claim.Withdrawn() {
		return refused(ClaimIsWithdrawn)
	}
	if _, awaiting := claim.Supplement(); !awaiting {
		return refused(ClaimNotAwaitingSupplement)
	}
	now := handler.deps.Clock.Now()
	if err := claim.ExtendSupplementDeadline(command.Deadline, now); err != nil {
		if errors.Is(err, domain.ErrInvalidClaim) {
			return refused(ClaimDeadlineNotLater)
		}
		return HandleClaimResult{}, fmt.Errorf("extend claim supplement: %w", err)
	}
	if answer, ok, err := handler.recordClaim(ctx, command.TenantID, claim); !ok {
		return answer, err
	}
	if err := handler.note(ctx, command.TenantID, claim, domain.ClaimHandlingRecord{
		Action:     domain.ClaimSupplementExtended,
		Note:       command.Reason,
		Deadline:   command.Deadline,
		RecordedBy: command.Operator,
		RecordedAt: now,
	}); err != nil {
		return HandleClaimResult{}, err
	}
	return HandleClaimResult{outcome: ClaimSupplementExtended, claim: claim}, nil
}

// WithdrawClaim 凭客户的要求撤回一项索赔（`AT-VE-121`）。已有责任结论的撤不回：客户对结果有异议走复核（`AT-VE-122`）。
func (handler *HandleClaimHandler) WithdrawClaim(ctx context.Context, command WithdrawClaimCommand) (HandleClaimResult, error) {
	claim, result, ok := handler.loadClaim(ctx, command.TenantID, command.Batch, command.Item)
	if !ok {
		return result, nil
	}
	if !command.Customers.sees(claim.Customer()) {
		// 与查不到同一个答复，不说这项索赔存在。
		return HandleClaimResult{outcome: HandleClaimNotAccepted, notAcceptedReason: ClaimNotOnFile}, nil
	}
	if !present(command.Original) || !present(command.Operator) {
		return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimBasisMissing}, nil
	}
	now := handler.deps.Clock.Now()
	if err := claim.Withdraw(now); err != nil {
		switch {
		case errors.Is(err, domain.ErrClaimWithdrawn):
			return HandleClaimResult{outcome: ClaimAlreadyWithdrawn, claim: claim}, nil
		case errors.Is(err, domain.ErrClaimAlreadyConcluded):
			return HandleClaimResult{outcome: ClaimConclusionAlreadyRecorded, claim: claim}, nil
		default:
			return HandleClaimResult{}, fmt.Errorf("withdraw claim: %w", err)
		}
	}
	if answer, ok, err := handler.recordClaim(ctx, command.TenantID, claim); !ok {
		return answer, err
	}
	if err := handler.note(ctx, command.TenantID, claim, domain.ClaimHandlingRecord{
		Action:     domain.ClaimWithdrawnOnBehalf,
		Note:       command.Original,
		RecordedBy: command.Operator,
		RecordedAt: now,
	}); err != nil {
		return HandleClaimResult{}, err
	}
	return HandleClaimResult{outcome: ClaimWithdrawn, claim: claim}, nil
}

// note 记一笔办理记录。形状不成立或写不进去都作为错误上抛，让整笔事务回滚：状态走了一步而经过没留下，事后说不清是谁办的。
func (handler *HandleClaimHandler) note(
	ctx context.Context,
	tenant domain.TenantID,
	claim *domain.ClaimItem,
	record domain.ClaimHandlingRecord,
) error {
	checked, err := domain.NewClaimHandlingRecord(record)
	if err != nil {
		return fmt.Errorf("note claim handling %s: %w", record.Action, err)
	}
	if err := handler.deps.Handling.Append(ctx, tenant, claim.Reference(), checked); err != nil {
		return fmt.Errorf("note claim handling %s: %w", record.Action, err)
	}
	return nil
}

// rulingsOpen 答这一件事此刻可以由人裁定成哪几种；空即不归人裁。
//
//   - 首次索赔期限：规则没登、规则里是系统算不了的词，或起算的那件事还没有记录（丢件没有签收）。起算时刻取不到是依赖坏了，不归人裁。
//   - 重复关系：看到了别的同类索赔。查不动不归人裁。
//   - 最低材料：规则没登该交哪些；或已经限期补过、期限过了仍不齐——那时延期、按现有材料往下审、不予受理三选一，后两样是裁定。
//   - 申请人授权：名单没登，或存量索赔没带申请人。名单在册而不在列不归人裁，改名单才是出路。
func rulingsOpen(verdict dimensionVerdict, claim *domain.ClaimItem, now time.Time) []domain.ClaimRuling {
	if verdict.outcome == dimensionShortOfMaterials {
		if standing, awaiting := claim.Supplement(); awaiting && !standing.Deadline.After(now) {
			return []domain.ClaimRuling{domain.ClaimMaterialsSufficient, domain.ClaimMaterialsNotSupplied}
		}
		return nil
	}
	if verdict.outcome != dimensionUncheckable {
		return nil
	}
	switch verdict.reason {
	case EligibilityFilingDeadlineNotRegistered, EligibilityFilingDeadlineUnderivable, EligibilityFilingStartNotRecorded:
		return []domain.ClaimRuling{domain.ClaimFiledWithinDeadline, domain.ClaimFiledAfterDeadline}
	case EligibilityDuplicateUnresolved:
		return []domain.ClaimRuling{domain.ClaimNotDuplicate, domain.ClaimIsDuplicate}
	case EligibilityMaterialsNotRegistered:
		return []domain.ClaimRuling{domain.ClaimMaterialsSufficient}
	case EligibilityAuthorizationNotRegistered, EligibilityApplicantNotCarried:
		return []domain.ClaimRuling{domain.ClaimApplicantVerified}
	default:
		return nil
	}
}

// rule 把这一件事最近一次裁定用到核对结果上。系统后来自己核得出了（规则补登、签收到了），rulingsOpen 就不再交出那一件，旧裁定
// 随之不作数——系统算得出的不听人的。裁过「不是重复」之后又冒出一项同类索赔，那次裁定没看到它，要重新裁。补充期限之后的裁定不管
// 延期之后的情形：延了期就是又给了一次机会，上一次「不齐也往下审」或「不予受理」都不能替新期限作答。
func rule(
	verdict dimensionVerdict,
	claim *domain.ClaimItem,
	records []domain.ClaimHandlingRecord,
	now time.Time,
) dimensionVerdict {
	open := rulingsOpen(verdict, claim, now)
	if len(open) == 0 {
		return verdict
	}
	for index := len(records) - 1; index >= 0; index-- {
		record := records[index]
		if record.Action != domain.ClaimDimensionRuled || record.Ruling.Dimension() != verdict.dimension {
			continue
		}
		applicable := false
		for _, ruling := range open {
			applicable = applicable || ruling == record.Ruling
		}
		if !applicable || !record.Covers(verdict.check.Others) {
			return verdict
		}
		if standing, awaiting := claim.Supplement(); awaiting && verdict.dimension == domain.ClaimMaterialsDimension &&
			record.RecordedAt.Before(standing.Deadline) {
			return verdict
		}
		verdict.outcome = dimensionDenied
		if record.Ruling.Passes() {
			verdict.outcome = dimensionPassed
		}
		verdict.basis = basisRuledByOperator + "/" + record.Ruling.String()
		verdict.missing = nil
		verdict.reason = HandleClaimUndecidedReasonNone
		verdict.check.RuledBy = record.RecordedBy
		return verdict
	}
	return verdict
}

// checksOf 把逐件的核对结果折成留底与给人看的那一份。Finding 取依据串打头的结果词，其余各段在 check 的各格里。
func checksOf(verdicts []dimensionVerdict) []domain.ClaimCheck {
	checks := make([]domain.ClaimCheck, 0, len(verdicts))
	for _, verdict := range verdicts {
		check := verdict.check
		check.Dimension = verdict.dimension
		check.Outcome = checkOutcomes[verdict.outcome]
		check.Finding, _, _ = strings.Cut(verdict.basis, "/")
		if check.Finding == basisRuledByOperator {
			_, check.Finding, _ = strings.Cut(verdict.basis, "/")
		}
		checks = append(checks, check)
	}
	return checks
}

var checkOutcomes = map[dimensionOutcome]domain.ClaimCheckOutcome{
	dimensionPassed:           domain.ClaimCheckPassed,
	dimensionDenied:           domain.ClaimCheckDenied,
	dimensionShortOfMaterials: domain.ClaimCheckShortOfMaterials,
	dimensionUncheckable:      domain.ClaimCheckUndecided,
	dimensionRefused:          domain.ClaimCheckRefused,
}

// ClaimDescription 是一项索赔给办理的人看的全貌：当前状态、五件事各核出什么、照着往下办会得到什么、该交的材料收到了哪些，以及一路
// 怎么走到这里。
type ClaimDescription struct {
	Claim domain.ClaimItemSnapshot
	// Checks 在资格还没定局时是此刻现核的；定了局就是最近一次审核留底的那一份，不拿今天的规则重算。
	Checks []ClaimCheckView
	// Proposal 只在资格还没定局时在场：此刻按「核资格」会得到什么。
	Proposal *ClaimScreenProposal
	// Review 只在资格通过、还没有责任结论时在场：此刻下结论，复核截止会是哪一天。
	Review   *ClaimReviewProposal
	Records  []domain.ClaimHandlingRecord
	Receipts []ports.ClaimReceiptEntry
	// Stage 是此刻走到哪一步。
	Stage domain.ClaimStage
	// Compensation 是结算最近一次核定的赔付，没核定过是零值。
	Compensation domain.ClaimCompensation
	// Related 是核对结果与裁定记录里指到的别的索赔：看重复的人要看得见那几项是什么，不是只看见几个标识。
	Related []RelatedClaim
}

type RelatedClaim struct {
	Claim        domain.ClaimItemSnapshot
	Stage        domain.ClaimStage
	Compensation domain.ClaimCompensation
}

// ClaimCheckView 在核对结果之外带上此刻可以由人裁定成哪几种。
type ClaimCheckView struct {
	domain.ClaimCheck
	// Reason 只在核不了时在场，指名停在哪一步。
	Reason  HandleClaimUndecidedReason
	Rulings []domain.ClaimRuling
}

// ClaimScreenProposal 是不落库先算一遍的审核结果。Outcome 为未决时 Reason 说停在哪；要客户补材料时 SupplementBy 是按规则算出的截止。
type ClaimScreenProposal struct {
	Outcome      HandleClaimOutcome
	Reason       HandleClaimUndecidedReason
	Screen       domain.EligibilityScreen
	SupplementBy time.Time
}

// ClaimReviewProposal 的 Deadline 为零即规则算不出，要审核方自己给一天，Reason 说为什么算不出。
type ClaimReviewProposal struct {
	Deadline    time.Time
	RuleVersion string
	Reason      HandleClaimUndecidedReason
}

// DescribeClaim 交出一项索赔的全貌。只读：审核那一遍在读出来的那一份上试算，不落库、不记办理记录。第二个返回值为假即没有这一项。
func (handler *HandleClaimHandler) DescribeClaim(
	ctx context.Context,
	receipts ports.ClaimReceiptLedger,
	tenant domain.TenantID,
	reference domain.ClaimReference,
) (ClaimDescription, bool, error) {
	none := ClaimDescription{}
	claim, found, err := handler.deps.Claims.FindByBatchItem(ctx, tenant, reference.Batch, reference.Item)
	if err != nil || !found {
		return none, false, err
	}
	now := handler.deps.Clock.Now()
	stage, compensation, err := handler.stageOf(ctx, tenant, claim, now)
	if err != nil {
		return none, false, err
	}
	description := ClaimDescription{Claim: claim.Snapshot(), Stage: stage, Compensation: compensation}
	if description.Records, err = handler.deps.Handling.List(ctx, tenant, reference); err != nil {
		return none, false, err
	}
	if description.Receipts, err = receipts.ListReceipts(ctx, tenant, reference); err != nil {
		return none, false, err
	}

	screen, screened := claim.Screen()
	if claim.Withdrawn() || (screened && screen != domain.ClaimAwaitingSupplement) {
		for index := len(description.Records) - 1; index >= 0; index-- {
			if record := description.Records[index]; record.Action == domain.ClaimEligibilityScreened {
				for _, check := range record.Checks {
					description.Checks = append(description.Checks, ClaimCheckView{ClaimCheck: check})
				}
				break
			}
		}
		if _, concluded := claim.Conclusion(); screen == domain.ClaimEligible && !concluded && !claim.Withdrawn() {
			deadline, ruleVersion, reason := handler.reviewDeadline(ctx, ConcludeClaimCommand{TenantID: tenant}, claim, now)
			description.Review = &ClaimReviewProposal{Deadline: deadline, RuleVersion: ruleVersion, Reason: reason}
		}
		return handler.withRelated(ctx, tenant, description, now)
	}

	rules, verdicts, undecided, err := handler.assess(ctx, tenant, claim, now)
	if err != nil {
		return none, false, err
	}
	if undecided != HandleClaimUndecidedReasonNone {
		description.Proposal = &ClaimScreenProposal{Outcome: HandleClaimUndecided, Reason: undecided}
		return handler.withRelated(ctx, tenant, description, now)
	}
	for index, check := range checksOf(verdicts) {
		description.Checks = append(description.Checks, ClaimCheckView{
			ClaimCheck: check,
			Reason:     verdicts[index].reason,
			Rulings:    rulingsOpen(verdicts[index], claim, now),
		})
	}
	// 试算动的是刚读出来的这一份；上面的快照在试算之前取，页面看到的仍是库里那一版。
	outcome, reason, err := handler.applyScreen(claim, verdicts, composeScreenBasis(rules, verdicts), rules, time.Time{}, now)
	if err != nil {
		return none, false, fmt.Errorf("describe claim: %w", err)
	}
	proposal := &ClaimScreenProposal{Outcome: outcome, Reason: reason}
	if outcome == HandleClaimOutcomeInvalid {
		proposal.Outcome = HandleClaimUndecided
	}
	if outcome == ClaimScreened || outcome == ClaimAwaitingSupplement {
		proposal.Screen, _ = claim.Screen()
	}
	if standing, awaiting := claim.Supplement(); awaiting {
		proposal.SupplementBy = standing.Deadline
	}
	description.Proposal = proposal
	return handler.withRelated(ctx, tenant, description, now)
}

// withRelated 把核对结果与裁定记录里指到的别的索赔各取一份带上。
func (handler *HandleClaimHandler) withRelated(
	ctx context.Context,
	tenant domain.TenantID,
	description ClaimDescription,
	now time.Time,
) (ClaimDescription, bool, error) {
	var references []domain.ClaimReference
	for _, check := range description.Checks {
		references = append(references, check.Others...)
	}
	for _, record := range description.Records {
		references = append(references, record.Against...)
	}
	seen := make(map[domain.ClaimReference]struct{}, len(references))
	for _, reference := range references {
		if _, repeated := seen[reference]; repeated {
			continue
		}
		seen[reference] = struct{}{}
		related, found, err := handler.deps.Claims.FindByBatchItem(ctx, tenant, reference.Batch, reference.Item)
		if err != nil {
			return ClaimDescription{}, false, err
		}
		if !found {
			continue
		}
		stage, compensation, err := handler.stageOf(ctx, tenant, related, now)
		if err != nil {
			return ClaimDescription{}, false, err
		}
		description.Related = append(description.Related, RelatedClaim{Claim: related.Snapshot(), Stage: stage, Compensation: compensation})
	}
	return description, true, nil
}

// stageOf 答一项索赔走到哪一步，连同结算核定过的赔付。只有在等客户补材料的才去问收讫，有了结论的才去问赔付：别的步用不到它们。
func (handler *HandleClaimHandler) stageOf(
	ctx context.Context,
	tenant domain.TenantID,
	claim *domain.ClaimItem,
	now time.Time,
) (domain.ClaimStage, domain.ClaimCompensation, error) {
	if _, concluded := claim.Conclusion(); concluded {
		compensation, err := handler.deps.Compensations.FindClaimCompensation(ctx, tenant, claim.Batch(), claim.ID())
		if err != nil {
			return domain.ClaimStageInvalid, domain.ClaimCompensation{}, fmt.Errorf("claim stage: %w", err)
		}
		return claim.Stage(now, nil, compensation), compensation, nil
	}
	if _, awaiting := claim.Supplement(); !awaiting {
		return claim.Stage(now, nil, domain.ClaimCompensation{}), domain.ClaimCompensation{}, nil
	}
	received, _, err := handler.deps.Evidence.ReceivedMaterials(ctx, tenant, claim.Batch(), claim.ID())
	if err != nil {
		return domain.ClaimStageInvalid, domain.ClaimCompensation{}, fmt.Errorf("claim stage: %w", err)
	}
	return claim.Stage(now, received, domain.ClaimCompensation{}), domain.ClaimCompensation{}, nil
}
