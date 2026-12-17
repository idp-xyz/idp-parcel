package application

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// HandleClaimOutcome 是索赔与追偿编排各入口共用的应用处理结果。收到、过审、结论、
// 复核与追偿各占其格——「收到客户索赔、通过资格审核和确认赔偿责任是不同判断」
// （CONTEXT），压成一格就再也分不出客户此刻等在哪一步。
//
// `并发改动`同理自占一格，不并进未决：未决是「等依赖」，那条路的恢复动作是等它回来
// 再重试同一份；并发冲突要的是重读当前那一版再重判，两者压成一格会让恢复动作指错。
type HandleClaimOutcome uint8

const (
	HandleClaimOutcomeInvalid HandleClaimOutcome = iota
	ClaimReceived
	ClaimExistingResult
	ClaimScreened
	ClaimAwaitingSupplement
	ClaimScreenAlreadyRecorded
	ClaimConcluded
	ClaimConclusionAlreadyRecorded
	ClaimReviewed
	ClaimReviewWindowClosed
	ClaimConcurrentlyChanged
	RecoveryOpened
	RecoveryExistingResult
	RecoveryActionRecorded
	HandleClaimUndecided
	HandleClaimNotAccepted
	// ClaimNumberingRuleCollision：索赔单据号撞上已用的号到了跳号上限（ADR-0355 决定八），这一次提交没有记下。它是业务
	// 答案不是故障，也不并进未决：未决等的是依赖回来，这一格等的是有人去「设置 → 单据编号」换格式——不换，原样重发
	// 还会撞。
	//
	// 案件那一侧同样不做成未决（RaiseSignal 的 CaseNumberingCollided），恢复路却不同：索赔有提交方，答案交回给客户，客户
	// 手里留着这一份，换了格式原样重发就记下，本上下文不替它另存一份；案件的命中没有提交方，信号多半只来一次，所以那一侧
	// 把命中记进案件撞号册、由重驱再分诊。
	ClaimNumberingRuleCollision
	// ClaimConclusionUpheld：复核过、维持原结论。结论没有新版本，不再交给结算。
	ClaimConclusionUpheld
	// ClaimRulingRecorded：裁定记下了，并当场照它重核了一遍；核出什么在 Screening。
	ClaimRulingRecorded
	// ClaimRulingNotApplicable：系统对这件事已有答案（或它停在等事实、等依赖），没有要人裁定的。
	ClaimRulingNotApplicable
	ClaimSupplementExtended
	ClaimWithdrawn
	ClaimAlreadyWithdrawn
)

func (outcome HandleClaimOutcome) String() string {
	switch outcome {
	case ClaimNumberingRuleCollision:
		return "NUMBERING_RULE_COLLISION"
	case ClaimReceived:
		return "CLAIM_RECEIVED"
	case ClaimExistingResult:
		return "CLAIM_EXISTING_RESULT"
	case ClaimScreened:
		return "CLAIM_SCREENED"
	case ClaimAwaitingSupplement:
		return "CLAIM_AWAITING_SUPPLEMENT"
	case ClaimScreenAlreadyRecorded:
		return "SCREEN_ALREADY_RECORDED"
	case ClaimConcluded:
		return "CLAIM_CONCLUDED"
	case ClaimConclusionAlreadyRecorded:
		return "CONCLUSION_ALREADY_RECORDED"
	case ClaimReviewed:
		return "CLAIM_REVIEWED"
	case ClaimReviewWindowClosed:
		return "REVIEW_WINDOW_CLOSED"
	case ClaimConcurrentlyChanged:
		return "CLAIM_CONCURRENTLY_CHANGED"
	case RecoveryOpened:
		return "RECOVERY_OPENED"
	case RecoveryExistingResult:
		return "RECOVERY_EXISTING_RESULT"
	case RecoveryActionRecorded:
		return "RECOVERY_ACTION_RECORDED"
	case HandleClaimUndecided:
		return "UNDECIDED"
	case HandleClaimNotAccepted:
		return "NOT_ACCEPTED"
	case ClaimConclusionUpheld:
		return "CONCLUSION_UPHELD"
	case ClaimRulingRecorded:
		return "RULING_RECORDED"
	case ClaimRulingNotApplicable:
		return "RULING_NOT_APPLICABLE"
	case ClaimSupplementExtended:
		return "SUPPLEMENT_EXTENDED"
	case ClaimWithdrawn:
		return "CLAIM_WITHDRAWN"
	case ClaimAlreadyWithdrawn:
		return "CLAIM_ALREADY_WITHDRAWN"
	default:
		return ""
	}
}

// HandleClaimUndecidedReason 指名本轮停在哪一步。资格审核那一段按**维**分格，不合成
// 一个笼统的「资格未配置」：各维的恢复动作各不相同——时限维等租户登记起算事件与业务
// 日历，授权维等查询补上申请人，重复关系维等一次领域裁断，材料维等证据归集接上。压
// 成一格，看到未决的人就不知道该去做哪一件事。
//
// 时限一维再分四格：规则未登记（去客户服务规则里登这一条）、登记了而起算事件或日历系统
// 算不了（早先手写的词，新接受的委托改用新版规则才算得出，已接受的改不了）、起算事件还没
// 发生或还没传到（等它，或查是不是丢件却按签收起算）、起算时刻取不到（依赖坏了，重试）。
// 折成一格「算不出」，人就不知道该改规则、等事实还是找运维。补充截止同理分「未登记」与
// 「算不了」；它从本方判断的那一刻起算，没有「还没发生」。
type HandleClaimUndecidedReason uint8

const (
	HandleClaimUndecidedReasonNone HandleClaimUndecidedReason = iota
	ClaimStoreUnavailable
	EligibilityRulesUnavailable
	EligibilityCatalogueNotConfigured
	EligibilityFilingDeadlineNotRegistered
	EligibilityFilingDeadlineUnderivable
	EligibilityFilingStartNotRecorded
	EligibilityFilingStartUnavailable
	EligibilityAuthorizationNotRegistered
	EligibilityApplicantNotCarried
	EligibilityDuplicateUnresolved
	EligibilityMaterialsNotRegistered
	EligibilityEvidenceUnavailable
	EligibilitySupplementIncomplete
	EligibilitySupplementWindowClosed
	EligibilitySupplementDeadlineNotRegistered
	EligibilitySupplementDeadlineUnderivable
	ConclusionReviewDeadlineNotRegistered
	ConclusionReviewDeadlineUnderivable
	RecoveryStoreUnavailable
	RecoveryIdentityUnavailable
)

func (reason HandleClaimUndecidedReason) String() string {
	switch reason {
	case ClaimStoreUnavailable:
		return "CLAIM_STORE_UNAVAILABLE"
	case EligibilityRulesUnavailable:
		return "ELIGIBILITY_RULES_UNAVAILABLE"
	case EligibilityCatalogueNotConfigured:
		return "ELIGIBILITY_CATALOGUE_NOT_CONFIGURED"
	case EligibilityFilingDeadlineNotRegistered:
		return "ELIGIBILITY_FILING_DEADLINE_NOT_REGISTERED"
	case EligibilityFilingDeadlineUnderivable:
		return "ELIGIBILITY_FILING_DEADLINE_UNDERIVABLE"
	case EligibilityFilingStartNotRecorded:
		return "ELIGIBILITY_FILING_START_NOT_RECORDED"
	case EligibilityFilingStartUnavailable:
		return "ELIGIBILITY_FILING_START_UNAVAILABLE"
	case EligibilityAuthorizationNotRegistered:
		return "ELIGIBILITY_AUTHORIZATION_NOT_REGISTERED"
	case EligibilityApplicantNotCarried:
		return "ELIGIBILITY_APPLICANT_NOT_CARRIED"
	case EligibilityDuplicateUnresolved:
		return "ELIGIBILITY_DUPLICATE_UNRESOLVED"
	case EligibilityMaterialsNotRegistered:
		return "ELIGIBILITY_MATERIALS_NOT_REGISTERED"
	case EligibilityEvidenceUnavailable:
		return "ELIGIBILITY_EVIDENCE_UNAVAILABLE"
	case EligibilitySupplementIncomplete:
		return "ELIGIBILITY_SUPPLEMENT_INCOMPLETE"
	case EligibilitySupplementWindowClosed:
		return "ELIGIBILITY_SUPPLEMENT_WINDOW_CLOSED"
	case EligibilitySupplementDeadlineNotRegistered:
		return "ELIGIBILITY_SUPPLEMENT_DEADLINE_NOT_REGISTERED"
	case EligibilitySupplementDeadlineUnderivable:
		return "ELIGIBILITY_SUPPLEMENT_DEADLINE_UNDERIVABLE"
	case ConclusionReviewDeadlineNotRegistered:
		return "CONCLUSION_REVIEW_DEADLINE_NOT_REGISTERED"
	case ConclusionReviewDeadlineUnderivable:
		return "CONCLUSION_REVIEW_DEADLINE_UNDERIVABLE"
	case RecoveryStoreUnavailable:
		return "RECOVERY_STORE_UNAVAILABLE"
	case RecoveryIdentityUnavailable:
		return "RECOVERY_IDENTITY_UNAVAILABLE"
	default:
		return ""
	}
}

// HandleClaimNotAcceptedReason 指名未受理的原因。要件缺失与他账户撞键不给原因（后者给了就是泄露），所以零值是「无」。
type HandleClaimNotAcceptedReason uint8

const (
	HandleClaimNotAcceptedReasonNone HandleClaimNotAcceptedReason = iota
	// ClaimContentDiffersFromAccepted：同账户同（批次+项）已受理过一项，申请人、合同、目标或类型与之不同。
	ClaimContentDiffersFromAccepted
	// 以下各格只给内部操作员：客户提交面看不到它们指的那几件事。
	ClaimNotOnFile
	// ClaimBasisMissing：依据、理由或所凭原件没写。
	ClaimBasisMissing
	// ClaimApplicantNotAuthorized：申请人不在这个客户的授权名单里（`AT-VE-125`）。
	ClaimApplicantNotAuthorized
	// ClaimNotEligibleYet：资格还没通过，认定不了责任；或还没有责任结论，复核不了。
	ClaimNotEligibleYet
	ClaimIsWithdrawn
	// ClaimNotAwaitingSupplement：没在等补充，无从延期。
	ClaimNotAwaitingSupplement
	// ClaimDeadlineNotLater：新截止不晚于原截止，或已经过去。
	ClaimDeadlineNotLater
	// ClaimSubmittedInFuture：客户提出的时间晚于现在。
	ClaimSubmittedInFuture
	// ClaimParcelNotAttributed：这件包裹认不出当前属于哪个客户，或那个客户不在这位操作员的客户可见范围里。两种同答一个词，不说
	// 那件包裹存在。
	ClaimParcelNotAttributed
	// ClaimContractNotOfCustomer：合同责任范围没有登记在这个客户名下。
	ClaimContractNotOfCustomer
)

func (reason HandleClaimNotAcceptedReason) String() string {
	switch reason {
	case ClaimContentDiffersFromAccepted:
		return "CLAIM_CONTENT_DIFFERS_FROM_ACCEPTED"
	case ClaimNotOnFile:
		return "CLAIM_NOT_FOUND"
	case ClaimBasisMissing:
		return "BASIS_MISSING"
	case ClaimApplicantNotAuthorized:
		return "APPLICANT_NOT_AUTHORIZED"
	case ClaimNotEligibleYet:
		return "CLAIM_NOT_AT_THIS_STEP"
	case ClaimIsWithdrawn:
		return "CLAIM_WITHDRAWN"
	case ClaimNotAwaitingSupplement:
		return "NOT_AWAITING_SUPPLEMENT"
	case ClaimDeadlineNotLater:
		return "DEADLINE_NOT_LATER"
	case ClaimSubmittedInFuture:
		return "SUBMITTED_IN_FUTURE"
	case ClaimParcelNotAttributed:
		return "PARCEL_NOT_ATTRIBUTED"
	case ClaimContractNotOfCustomer:
		return "CONTRACT_NOT_OF_CUSTOMER"
	default:
		return ""
	}
}

// ReceiveClaimCommand 携带一项索赔的原始提交。项标识由客户提交侧建立并随批次唯一，
// 编排不签发——重复到达要靠它认得出自己。租户显式随命令到达（ADR-0003）：批次引用
// 只在租户内唯一，编排不替提交侧补租户。申请人随提交事实到达且必备（CONTEXT 硬句
// 186 的授权维核的就是它）——由提交侧的认证/翻译面给出，不从客户账户推。
type ReceiveClaimCommand struct {
	TenantID    domain.TenantID
	Batch       domain.ClaimBatchReference
	Item        domain.ClaimItemID
	Customer    domain.CustomerAccountReference
	Applicant   domain.ApplicantReference
	Contract    domain.ContractScopeReference
	Target      domain.RequestScopeReference
	Kind        domain.ClaimKindReference
	SubmittedAt time.Time
}

// ScreenClaimCommand 请求对一项已受理索赔执行资格审核。结果由资格目录给出，命令不带
// ——带了就是让调用方替规则作判断。SupplementBy 只在材料不齐、而适用规则没登资料补充期限或登的算不出时用：那时没有规则可依，
// 给客户多少天只能由人定；规则算得出时不看它。
type ScreenClaimCommand struct {
	TenantID     domain.TenantID
	Batch        domain.ClaimBatchReference
	Item         domain.ClaimItemID
	SupplementBy time.Time
	Operator     string
}

// ConcludeClaimCommand 携带授权审核方依据证据形成的责任结论。复核截止由适用的客户服务规则算，
// 不由审核方给：同一版规则下每一项结论的复核期限该是同一个算法。ReviewBy 只在那一版规则没登
// 结论复核期限、或登的算不出时用，那时没有规则可依，截止只能由人定。Basis 是认定依据，必备：客户问「为什么只赔一部分」时，答得出的
// 就是这一句。
type ConcludeClaimCommand struct {
	TenantID   domain.TenantID
	Batch      domain.ClaimBatchReference
	Item       domain.ClaimItemID
	Conclusion domain.LiabilityConclusion
	Basis      string
	ReviewBy   time.Time
	Operator   string
}

// ReviewClaimCommand 携带复核的结果，可以与原结论相同（维持）。复核期限由领域按原结论固定的截止判断。Basis 写明凭什么异议或新证据
// 复核、为什么得出这个结果，必备。
type ReviewClaimCommand struct {
	TenantID   domain.TenantID
	Batch      domain.ClaimBatchReference
	Item       domain.ClaimItemID
	Conclusion domain.LiabilityConclusion
	Basis      string
	Operator   string
}

// OpenRecoveryCommand 携带一项追偿事项的全部要件。这里没有任何索赔字段——追偿在
// 通知或主张条件成立时独立发起，不等客户索赔、责任结论或赔付（CONTEXT）。
type OpenRecoveryCommand struct {
	TenantID     domain.TenantID
	Case         domain.CaseID
	Counterparty domain.CounterpartyReference
	Basis        domain.LiabilityBasisReference
	LegalEntity  domain.LegalEntityReference
	Scope        domain.RequestScopeReference
	Evidence     domain.RequestEvidenceReference
	Deadline     time.Time
}

// RecordRecoveryCommand 追记一次追偿动作节点。时间取动作实际发生时刻（对外动作的
// 业务时间），不取本方时钟。
type RecordRecoveryCommand struct {
	TenantID   domain.TenantID
	Matter     domain.RecoveryMatterID
	Kind       domain.RecoveryActionKind
	ContentRef string
	Milestone  domain.RecoveryActionMilestone
	OccurredAt time.Time
}

type HandleClaimResult struct {
	outcome    HandleClaimOutcome
	claim      *domain.ClaimItem
	matter     domain.RecoveryMatter
	hasMatter  bool
	action     domain.RecoveryAction
	hasAction  bool
	reason     HandleClaimUndecidedReason
	handoffRef string
	// notAcceptedReason 只在未受理且有可说的原因时在场。
	notAcceptedReason HandleClaimNotAcceptedReason
	// discardIssuing 见 DiscardIssuing。
	discardIssuing bool
	screening      *HandleClaimResult
}

// Screening 只在记下一次裁定时给出：照这次裁定当场重核得到的那一份结果。
func (result HandleClaimResult) Screening() (HandleClaimResult, bool) {
	if result.screening == nil {
		return HandleClaimResult{}, false
	}
	return *result.screening, true
}

func (result HandleClaimResult) Outcome() HandleClaimOutcome {
	return result.outcome
}

// Claim 只在索赔项在场时给出。
func (result HandleClaimResult) Claim() (*domain.ClaimItem, bool) {
	return result.claim, result.claim != nil
}

// Recovery 只在追偿事项成立（本轮或此前）时给出。
func (result HandleClaimResult) Recovery() (domain.RecoveryMatter, bool) {
	return result.matter, result.hasMatter
}

// RecoveryAction 只在动作节点入账时给出。
func (result HandleClaimResult) RecoveryAction() (domain.RecoveryAction, bool) {
	return result.action, result.hasAction
}

func (result HandleClaimResult) NotAcceptedReason() HandleClaimNotAcceptedReason {
	return result.notAcceptedReason
}

func (result HandleClaimResult) UndecidedReason() HandleClaimUndecidedReason {
	return result.reason
}

// HandoffReference 非空说明责任结论已成立但意图还没交出去，重放会重发同一份。
func (result HandleClaimResult) HandoffReference() string {
	return result.handoffRef
}

// DiscardIssuing 为真时，这一轮在开立事务里取到了单据号、索赔却没有落下（写库失败，或并发受理的另一方先落了同一对键），
// 开立事务必须回滚而不是提交：提交就把那个号留成空号，而 ADR-0355 决定三只许跳号成为空号。答案照常交给调用方——回滚丢的
// 只是本方取号那一笔，读回的赢家是另一笔已提交的事务落下的。
func (result HandleClaimResult) DiscardIssuing() bool {
	return result.discardIssuing
}

type HandleClaimDeps struct {
	Claims ports.ClaimStore
	// ClaimNumbers 为记录提交的索赔项取单据号；只在受理一项新索赔时调。
	ClaimNumbers ports.ClaimNumberIssuer
	Eligibility  ports.EligibilityRuleView
	// StartFacts 答首次索赔期限的起算事件发生在什么时候。
	StartFacts ports.ClaimStartFactView
	Evidence   ports.ClaimEvidenceView
	// Compensations 答结算核定过多少赔付，办到哪一步要看它。
	Compensations ports.ClaimCompensationView
	// Handling 是办理记录：审核、裁定、延期、结论、复核、撤回各记一笔，与索赔那一步同一事务。
	Handling   ports.ClaimHandlingLog
	Recoveries ports.RecoveryStore
	Identities ports.RecoveryIdentityFactory
	Settlement ports.LiabilityHandoff
	Clock      ports.Clock
}

type HandleClaimHandler struct {
	deps HandleClaimDeps
}

func NewHandleClaimHandler(deps HandleClaimDeps) *HandleClaimHandler {
	return &HandleClaimHandler{deps: deps}
}

// ReceiveClaim 受理一项索赔：要件缺一即未受理；幂等按（批次+项），重复到达返回原项，
// 批次内各项独立——部分成功由「每项是独立对象」承担，这里没有整批动作。受理只保留
// 原始提交事实，不发结算意图：`UC-SA-007` 消费的是责任结论，不是收件回执。
func (handler *HandleClaimHandler) ReceiveClaim(
	ctx context.Context,
	command ReceiveClaimCommand,
) (HandleClaimResult, error) {
	if command.TenantID.String() == "" ||
		command.Batch.String() == "" ||
		command.Item.String() == "" ||
		command.Customer.String() == "" ||
		command.Applicant.String() == "" ||
		command.Contract.String() == "" ||
		command.Target.String() == "" ||
		command.Kind.String() == "" ||
		command.SubmittedAt.IsZero() {
		return HandleClaimResult{outcome: HandleClaimNotAccepted}, nil
	}

	existing, found, err := handler.deps.Claims.FindByBatchItem(ctx, command.TenantID, command.Batch, command.Item)
	if err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: ClaimStoreUnavailable}, nil
	}
	if found {
		// 重放答原项连同它的原号，不再取号（ADR-0355 决定三）。
		return answerExistingClaim(existing, command), nil
	}

	// 单据号在记录提交这一步取，早于资格审核（CONTEXT「客户索赔项」）：要件已核、（批次+项）未在案，往下只剩落库。
	issue, err := handler.deps.ClaimNumbers.IssueClaimNumber(ctx, command.TenantID)
	if err != nil {
		return HandleClaimResult{}, fmt.Errorf("issue claim document number: %w", err)
	}
	number, collided, err := documentNumberOf(issue)
	if err != nil {
		return HandleClaimResult{}, err
	}
	if collided {
		return HandleClaimResult{outcome: ClaimNumberingRuleCollision}, nil
	}

	claim, err := domain.ReceiveClaimItem(domain.ClaimItemSpec{
		ID:             command.Item,
		Batch:          command.Batch,
		DocumentNumber: number,
		Customer:       command.Customer,
		Applicant:      command.Applicant,
		Contract:       command.Contract,
		Target:         command.Target,
		Kind:           command.Kind,
		SubmittedAt:    command.SubmittedAt,
	})
	if err != nil {
		return HandleClaimResult{}, fmt.Errorf("receive claim item: %w", err)
	}
	// 从这里起，凡是索赔没落下的分支都带 DiscardIssuing：本方取到的那个号没有随单落下，要调用方回滚开立事务把它退回去。
	// 时区未配置那一格没动序列，没有要退的。
	_, assigned := number.Number()
	saved, err := handler.deps.Claims.Save(ctx, command.TenantID, claim)
	if err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: ClaimStoreUnavailable, discardIssuing: assigned}, nil
	}
	switch saved {
	case ports.ClaimSaved:
		return HandleClaimResult{outcome: ClaimReceived, claim: claim}, nil
	case ports.ClaimRevisionConflict:
		// 受理这一步的冲突只有一个来源：上面那次取回之后、本次写入之前，另一方把同一
		// （批次+项）建了出来。幂等按（批次+项），因此答案与「取回时就已存在」同格
		// ——读回赢家如实交出，不新开一格让调用方以为发生了别的事。
		existing, found, err := handler.deps.Claims.FindByBatchItem(
			ctx, command.TenantID, command.Batch, command.Item)
		if err != nil || !found {
			return HandleClaimResult{outcome: HandleClaimUndecided, reason: ClaimStoreUnavailable, discardIssuing: assigned}, nil
		}
		answer := answerExistingClaim(existing, command)
		answer.discardIssuing = assigned
		return answer, nil
	default:
		return HandleClaimResult{}, fmt.Errorf("receive claim: unexpected save outcome %d", saved)
	}
}

// answerExistingClaim 答（批次+项）已在案时的受理。存储键是（租户+批次+项）、不含账户：
//   - 原项不属于提交者（同租户另一账户撞键）：答`未受理`、不带原项、不给原因，交回原项就把别人的索赔回执给了不相干的账户。
//     残留的信息量是「这对键已被占用」一比特；键含账户需改主键与全部按（批次+项）取项的路径，另票处理（票 first-party-api/09）。
//   - 同账户、内容相同（申请人、合同、目标、类型）：重放，答原项。
//   - 同账户、内容不同：答`未受理`并写明原因，不带原项——静默答原项会让客户以为新内容已受理，与补充口同口径。
//     提交时间不比：它取到达时刻，重放时必然不同。
func answerExistingClaim(existing *domain.ClaimItem, command ReceiveClaimCommand) HandleClaimResult {
	if existing.Customer() != command.Customer {
		return HandleClaimResult{outcome: HandleClaimNotAccepted}
	}
	applicant, carried := existing.Applicant()
	if existing.Contract() != command.Contract || existing.Target() != command.Target || existing.Kind() != command.Kind ||
		(carried && applicant != command.Applicant) {
		return HandleClaimResult{outcome: HandleClaimNotAccepted, notAcceptedReason: ClaimContentDiffersFromAccepted}
	}
	return HandleClaimResult{outcome: ClaimExistingResult, claim: existing}
}

// recordClaim 落一步判断转移并把仓储的写入代数译成应答。三个判断入口共用这一段：
// 各写一遍迟早分叉，而分叉的方向恰好是把冲突悄悄并回未决。
//
// 第二个返回值为 false 时调用方原样交出第一、第三个返回值。冲突落`并发改动`：另一方
// 已经推进过这项索赔，本方手里的判断是在一份过期快照上作出的，交出去就是让客户看到
// 一个已经不成立的结论。它带上本轮那份索赔，调用方据以知道自己判的是哪一版。
func (handler *HandleClaimHandler) recordClaim(
	ctx context.Context,
	tenant domain.TenantID,
	claim *domain.ClaimItem,
) (HandleClaimResult, bool, error) {
	saved, err := handler.deps.Claims.Save(ctx, tenant, claim)
	if err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: ClaimStoreUnavailable}, false, nil
	}
	switch saved {
	case ports.ClaimSaved:
		return HandleClaimResult{}, true, nil
	case ports.ClaimRevisionConflict:
		return HandleClaimResult{outcome: ClaimConcurrentlyChanged, claim: claim}, false, nil
	default:
		return HandleClaimResult{}, false, fmt.Errorf("record claim: unexpected save outcome %d", saved)
	}
}

// 逐维核对的依据词。每一维核出什么都留一串，随资格结果一并入账——CONTEXT 要求
// 「结果保存合同、首次索赔期限、授权、重复关系和材料依据」，五样都在依据里点名，
// 事后才追得回这次审核核过什么、哪一维当时核不了。
const (
	basisKindCovered            = "CONTRACT_SCOPE_COVERS_KIND"
	basisKindNotCovered         = "CLAIM_KIND_NOT_IN_CONTRACT_SCOPE"
	basisFilingDeadlineMet      = "FILING_DEADLINE_MET"
	basisFilingDeadlineExceeded = "FILING_DEADLINE_EXCEEDED"
	basisFilingDeadlineAbsent   = "FILING_DEADLINE_RULE_NOT_REGISTERED"
	basisFilingDeadlineUnknown  = "FILING_DEADLINE_UNDERIVABLE"
	basisFilingStartNotRecorded = "FILING_START_NOT_RECORDED"
	basisFilingStartUnavailable = "FILING_START_UNAVAILABLE"
	basisAuthorizationAbsent    = "AUTHORIZATION_CATALOGUE_NOT_REGISTERED"
	basisApplicantNotCarried    = "AUTHORIZATION_APPLICANT_NOT_CARRIED"
	basisApplicantAuthorized    = "APPLICANT_AUTHORIZED"
	basisApplicantNotAuthorized = "APPLICANT_NOT_AUTHORIZED"
	basisDuplicateNone          = "DUPLICATE_NONE"
	basisDuplicateFound         = "DUPLICATE_FOUND"
	basisDuplicateUnavailable   = "DUPLICATE_LOOKUP_UNAVAILABLE"
	basisMaterialsComplete      = "MATERIALS_COMPLETE"
	basisMaterialsShort         = "MATERIALS_SHORT"
	basisMaterialsAbsent        = "MATERIALS_RULE_NOT_REGISTERED"
	basisEvidenceUnknown        = "MATERIALS_RECEIPT_UNKNOWN"
	// 由人裁定的那几件事，依据写成「RULED_BY_OPERATOR/裁定词」；谁裁的、为什么在办理记录里。
	basisRuledByOperator = "RULED_BY_OPERATOR"
	// 补充截止没有规则可依、由审核方给时，通知依据写成这一个词加截止。
	basisSupplementSetByOperator = "SUPPLEMENT_DEADLINE_SET_BY_OPERATOR"
)

// dimensionOutcome 是一维核对的落法。四格不合并：`核不了`与`这一维不通过`天差地别
// ——前者等一件外部的事，后者是已经作出的判断。
type dimensionOutcome uint8

const (
	dimensionPassed dimensionOutcome = iota
	// dimensionDenied 由系统自己核出来的只有 ADR-0051 认可的两个永久格：合同责任范围不承担该
	// 索赔类型、超过首次索赔期限。别的维系统核出问题一律不落这一格——落进来就是一次
	// 不可经补充翻案的拒赔。另外三种只能来自有授权的人带理由的裁定：裁定超期、裁定重复、
	// 补充期限过了裁定材料未补（CONTEXT「形成有依据的不予受理」）。
	dimensionDenied
	dimensionShortOfMaterials
	dimensionUncheckable
	// dimensionRefused 只由申请人授权维给出：目录已登记、申请人在场、核对结果是不在
	// 名单里。`AT-VE-125` 对这一幕的答案是「不受理」——用词与 `AT-VE-124` 的「不予
	// 受理」刻意分开：它不是 ADR-0051 的永久格（名单换版或换对申请人后照常再审），也
	// 不是等待补充（不缺材料，缺的是提交资格），更不折进「核不了」（核对已经作出了
	// 答案）。请求从这位申请人手里立不住，索赔项一字不动。
	dimensionRefused
)

// dimensionVerdict 是一维的核对结果。basis 恒有；missing 只在差材料时有；reason 只
// 在核不了时有。
//
// check 带着给人看的来由（照哪一版规则、从哪一刻起算、缺哪些）；核的是哪一件、落法与结果词由 checkOf 统一填。
type dimensionVerdict struct {
	dimension domain.ClaimDimension
	outcome   dimensionOutcome
	basis     string
	missing   []domain.MaterialRequirementReference
	reason    HandleClaimUndecidedReason
	check     domain.ClaimCheck
}

// ScreenClaim 执行资格审核：目录交出规则，编排拿着规则逐维核对事实。
//
// 拆开的理由见 .scratch/ve-claim-eligibility-dimensions 切块 (b)：重复关系要查同租户
// 已有的索赔项，最低材料要看已收到的证据，两样都不是目录行；让目录去读它们会造出
// 一个既是目录又能读业务数据的东西。目录只答「规则是什么」，仓储与证据答「事实是
// 什么」，本函数把两边合起来。
//
// 定局按不可逆程度排：**永久不予受理 > 等待补充 > 未决 > 通过**。
//   - 不予受理排最前且只收 ADR-0051 的两个永久格——它是唯一写下去就再也审不了的答案。
//   - 等待补充胜过未决：它可重入，且正是 CONTEXT 对「资料不足」规定的动作；换成未决
//     就什么也不记，客户永远不知道该补什么。
//   - 通过排最后且要求每一维都肯定通过。少核一维就答通过，等于把没审完的索赔永久
//     标成已过审——那与默认拒赔是同一个错的两面。
//
// 「已审过」只指终局格。停在`等待补充`的索赔可以再审——材料补齐后重判正是它存在的
// 理由（ADR-0051）。
func (handler *HandleClaimHandler) ScreenClaim(
	ctx context.Context,
	command ScreenClaimCommand,
) (HandleClaimResult, error) {
	claim, result, ok := handler.loadClaim(ctx, command.TenantID, command.Batch, command.Item)
	if !ok {
		return result, nil
	}
	if !present(command.Operator) {
		return HandleClaimResult{outcome: HandleClaimNotAccepted}, nil
	}
	return handler.screen(ctx, command.TenantID, claim, command.Operator, command.SupplementBy)
}

// screen 核一遍五件事并把结果落到索赔上，同时在办理记录里留下这一次各核出什么。裁定之后的当场重核也走这里。
func (handler *HandleClaimHandler) screen(
	ctx context.Context,
	tenant domain.TenantID,
	claim *domain.ClaimItem,
	operator string,
	supplementBy time.Time,
) (HandleClaimResult, error) {
	now := handler.deps.Clock.Now()
	rules, verdicts, undecided, err := handler.assess(ctx, tenant, claim, now)
	if err != nil {
		return HandleClaimResult{}, err
	}
	if undecided != HandleClaimUndecidedReasonNone {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: undecided}, nil
	}
	basis := composeScreenBasis(rules, verdicts)

	outcome, reason, screenErr := handler.applyScreen(claim, verdicts, basis, rules, supplementBy, now)
	if outcome == HandleClaimOutcomeInvalid {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: reason}, nil
	}
	if outcome == HandleClaimNotAccepted {
		// 授权核对答了「不匹配」：不受理（AT-VE-125），索赔项一字未动，没有东西要保存。
		// 原因只说这一件、不带依据串——那里记着合同覆盖与期限判断，交到未获授权的申请人手里
		// 就是泄露（同一条验收的后半句「不泄露其他客户资料」）。
		return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimApplicantNotAuthorized}, nil
	}
	if screenErr != nil {
		switch {
		case errors.Is(screenErr, domain.ErrClaimAlreadyScreened):
			return HandleClaimResult{outcome: ClaimScreenAlreadyRecorded, claim: claim}, nil
		case errors.Is(screenErr, domain.ErrClaimWithdrawn):
			return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimIsWithdrawn}, nil
		default:
			return HandleClaimResult{}, fmt.Errorf("screen eligibility: %w", screenErr)
		}
	}
	if answer, ok, err := handler.recordClaim(ctx, tenant, claim); !ok {
		return answer, err
	}
	screen, _ := claim.Screen()
	if err := handler.note(ctx, tenant, claim, domain.ClaimHandlingRecord{
		Action:     domain.ClaimEligibilityScreened,
		Screen:     screen,
		Checks:     checksOf(verdicts),
		RecordedBy: operator,
		RecordedAt: now,
	}); err != nil {
		return HandleClaimResult{}, err
	}
	return HandleClaimResult{outcome: outcome, claim: claim}, nil
}

// assess 取规则、逐件核对，并把人裁定过的几件换上裁定的结果。第三个返回值非零即连规则都取不到，没有逐件的结果。
func (handler *HandleClaimHandler) assess(
	ctx context.Context,
	tenant domain.TenantID,
	claim *domain.ClaimItem,
	now time.Time,
) (ports.EligibilityRules, []dimensionVerdict, HandleClaimUndecidedReason, error) {
	none := ports.EligibilityRules{}
	rules, declared, err := handler.rulesFor(ctx, tenant, claim)
	if err != nil {
		return none, nil, EligibilityRulesUnavailable, nil
	}
	if !declared {
		return none, nil, EligibilityCatalogueNotConfigured, nil
	}
	records, err := handler.deps.Handling.List(ctx, tenant, claim.Reference())
	if err != nil {
		return none, nil, ClaimStoreUnavailable, nil
	}

	// 五维一律核完再定局，不在中途短路：CONTEXT 要求资格结果保存合同、首次索赔期限、
	// 授权、重复关系和材料依据五样依据，短路会让先出结果的那一维把其余四样从记录里
	// 抹掉，而事后没人能从一句`不予受理`里读出当时另外四维是什么情形。
	// 维序只影响一件事：多维同时核不了时未决报哪一个。申请人授权维接通（切块 (c)）
	// 之前恒核不了、必须垫底；接通后它只在目录未登记或存量索赔未带申请人时核不了，
	// 与其余维平权。仍保持在最后，是让时限、材料这类租户一次登记就修得动的缺口先被
	// 报出——存量索赔缺申请人没有登记可补，出路只有按正确申请人重提。
	verdicts := []dimensionVerdict{
		judgeContractScope(rules),
		handler.judgeFilingDeadline(ctx, tenant, rules, claim),
		handler.judgeDuplicateRelation(ctx, tenant, claim),
		handler.judgeMinimumMaterials(ctx, tenant, claim.Batch(), claim.ID(), rules),
		judgeApplicantAuthorization(rules, claim),
	}
	dimensions := []domain.ClaimDimension{
		domain.ClaimContractScopeDimension,
		domain.ClaimFilingDeadlineDimension,
		domain.ClaimDuplicateDimension,
		domain.ClaimMaterialsDimension,
		domain.ClaimAuthorizationDimension,
	}
	for index := range verdicts {
		verdicts[index].dimension = dimensions[index]
		verdicts[index] = rule(verdicts[index], claim, records, now)
	}
	return rules, verdicts, HandleClaimUndecidedReasonNone, nil
}

// rulesFor 取适用于一项索赔的资格规则。申请人零值即存量索赔未带：目录照常答登记情况，缺席那一维由
// judgeApplicantAuthorization 如实停下，不在这里拦。
func (handler *HandleClaimHandler) rulesFor(
	ctx context.Context,
	tenant domain.TenantID,
	claim *domain.ClaimItem,
) (ports.EligibilityRules, bool, error) {
	applicant, _ := claim.Applicant()
	return handler.deps.Eligibility.RulesForClaim(ctx, ports.EligibilityQuery{
		Tenant:    tenant,
		Batch:     claim.Batch(),
		Item:      claim.ID(),
		Customer:  claim.Customer(),
		Contract:  claim.Contract(),
		Target:    claim.Target(),
		Kind:      claim.Kind(),
		Applicant: applicant,
	})
}

// applyScreen 按定局顺序把逐维结果落到索赔项上。第一个返回值为 HandleClaimOutcomeInvalid
// 即本轮停在未决，第二个返回值指名停在哪一件事上——那时索赔项一字未动。
//
// 第三态与终局两条路分开走，因为领域入口就不是同一个：`等待补充`要带四件落点
// （ADR-0051），而 ScreenEligibility 只收终局格。
func (handler *HandleClaimHandler) applyScreen(
	claim *domain.ClaimItem,
	verdicts []dimensionVerdict,
	basis string,
	rules ports.EligibilityRules,
	supplementBy time.Time,
	now time.Time,
) (HandleClaimOutcome, HandleClaimUndecidedReason, error) {
	// 不受理排在一切定局之前：未获授权的申请人不该从答案里读出这个账户的合同覆盖、
	// 期限或材料判断（AT-VE-125），连`不予受理`都轮不到答给它。
	for _, verdict := range verdicts {
		if verdict.outcome == dimensionRefused {
			return HandleClaimNotAccepted, HandleClaimUndecidedReasonNone, nil
		}
	}

	for _, verdict := range verdicts {
		if verdict.outcome == dimensionDenied {
			return ClaimScreened, HandleClaimUndecidedReasonNone,
				claim.ScreenEligibility(domain.ClaimIneligible, basis, now)
		}
	}

	if missing := collectMissingMaterials(verdicts); len(missing) > 0 {
		notice, deadline, undecided := supplementTerm(claim, rules.Supplement, supplementBy, now)
		if undecided != HandleClaimUndecidedReasonNone {
			return HandleClaimOutcomeInvalid, undecided, nil
		}
		// 补充期限已经不在未来：CONTEXT 说补充期限届满只触发资格复核，规则未定或延期
		// 待确认时保持待决定并升级，**不能默认拒赔**。所以这里停在未决等人来看，既不
		// 拿一个过去的截止去立第三态，也不把它读成逾期未补。
		if !deadline.After(now) {
			return HandleClaimOutcomeInvalid, EligibilitySupplementWindowClosed, nil
		}
		requirement, ok := supplementRequirementFor(claim, missing, notice, deadline)
		if !ok {
			return HandleClaimOutcomeInvalid, EligibilitySupplementIncomplete, nil
		}
		return ClaimAwaitingSupplement, HandleClaimUndecidedReasonNone,
			claim.AwaitSupplement(basis, requirement, now)
	}

	for _, verdict := range verdicts {
		if verdict.outcome == dimensionUncheckable {
			return HandleClaimOutcomeInvalid, verdict.reason, nil
		}
	}
	// 五维全部肯定通过才走到这里（切块 (c) 把申请人授权接通后，这一格第一次可达）。
	// 它写下的是不可逆的终局格——等待补充可以重判到这里（ADR-0051），终局一经写下
	// 不再审。
	return ClaimScreened, HandleClaimUndecidedReasonNone,
		claim.ScreenEligibility(domain.ClaimEligible, basis, now)
}

// judgeContractScope 核合同责任范围承不承担这个索赔类型。这是目录独力判完的一维，
// 也是它唯一能得出永久`不予受理`的一维：承担与否不随材料补充而变，变了就是换了合同
// 范围，而换范围按 CONTEXT 是另一个索赔项。
func judgeContractScope(rules ports.EligibilityRules) dimensionVerdict {
	if !rules.KindCovered {
		return dimensionVerdict{outcome: dimensionDenied, basis: basisKindNotCovered, check: domain.ClaimCheck{RuleVersion: rules.RuleVersion}}
	}
	return dimensionVerdict{outcome: dimensionPassed, basis: basisKindCovered, check: domain.ClaimCheck{RuleVersion: rules.RuleVersion}}
}

// judgeFilingDeadline 核首次索赔期限：规则给起算事件、天数与日历，起算时刻另取，两边合起来才有截止。
//
// 核不了的四格各有各的恢复动作，分法见 HandleClaimUndecidedReason。规则未登记时不拿本方时钟凑一个默认时限，起算事件没有记录时
// 也不判：没有起算时刻，既说不了超期也说不了没超期——当没超期放过，一件几个月前就送达、只是签收回报还没传到的包裹会被永久标成
// 过审；当超期拒，丢件永远没有签收，拒了就补不回来。
//
// 截止连同它是怎么算出来的一并进依据（deadlineBasis）：事后看一次超期拒赔，要能从记录里读出从哪一刻起算、算到哪一刻，而不是再去
// 重算一遍。
func (handler *HandleClaimHandler) judgeFilingDeadline(
	ctx context.Context,
	tenant domain.TenantID,
	rules ports.EligibilityRules,
	claim *domain.ClaimItem,
) dimensionVerdict {
	rule := rules.FilingDeadline
	if !rule.Registered {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisFilingDeadlineAbsent,
			reason:  EligibilityFilingDeadlineNotRegistered,
		}
	}
	check := domain.ClaimCheck{RuleVersion: rule.RuleVersion, StartEvent: rule.StartEvent}
	event, recognised := domain.ClaimStartEventCited(rule.StartEvent)
	if !recognised || rule.RuleVersion == "" || rule.Days <= 0 || rule.Zone == nil {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisFilingDeadlineUnknown + "/" + rule.RuleVersion + "/" + rule.StartEvent + "/" + rule.Calendar,
			reason:  EligibilityFilingDeadlineUnderivable,
			check:   check,
		}
	}
	startedAt, recorded, err := handler.deps.StartFacts.ClaimStartedAt(ctx, tenant, claim.Target(), event)
	if err != nil {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisFilingStartUnavailable + "/" + rule.RuleVersion + "/" + rule.StartEvent,
			reason:  EligibilityFilingStartUnavailable,
			check:   check,
		}
	}
	if !recorded {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisFilingStartNotRecorded + "/" + rule.RuleVersion + "/" + rule.StartEvent,
			reason:  EligibilityFilingStartNotRecorded,
			check:   check,
		}
	}
	check.StartedAt = startedAt.UTC()
	deadline, derived := domain.NaturalDaysDeadline(startedAt, rule.Days, rule.Zone)
	if !derived {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisFilingDeadlineUnknown + "/" + rule.RuleVersion + "/" + rule.StartEvent + "/" + rule.Calendar,
			reason:  EligibilityFilingDeadlineUnderivable,
			check:   check,
		}
	}
	check.Deadline = deadline.UTC()
	if claim.SubmittedAt().After(deadline) {
		return dimensionVerdict{
			outcome: dimensionDenied,
			basis:   basisFilingDeadlineExceeded + "/" + deadlineBasis(rule, startedAt, deadline),
			check:   check,
		}
	}
	return dimensionVerdict{
		outcome: dimensionPassed,
		basis:   basisFilingDeadlineMet + "/" + deadlineBasis(rule, startedAt, deadline),
		check:   check,
	}
}

// deadlineBasis 把一个算出来的截止连同它的来历写成一串：规则版本、起算事件、日历、起算时刻、截止时刻。适用范围不重复写——它就是
// 索赔项自己固定的目标范围。
func deadlineBasis(rule ports.ClaimDeadlineRule, startedAt, deadline time.Time) string {
	return strings.Join([]string{
		rule.RuleVersion,
		rule.StartEvent,
		rule.Calendar,
		startedAt.UTC().Format(time.RFC3339),
		deadline.UTC().Format(time.RFC3339),
	}, "/")
}

// supplementTerm 答这一次要求补充的通知依据与截止。已经在等补充的索赔用它自己固定的那一份：期限从第一次要求补充起算，再次审核
// 重算就成了每审一次往后推一次，而延期是另一个要批准的动作（ExtendSupplementDeadline）。第一次要求时按规则从此刻起算；规则没登或
// 算不出时才用审核方给的那一天（setByOperator），一天也没给就停在未决。
func supplementTerm(
	claim *domain.ClaimItem,
	rule ports.ClaimDeadlineRule,
	setByOperator time.Time,
	now time.Time,
) (domain.SupplementNoticeReference, time.Time, HandleClaimUndecidedReason) {
	none := domain.SupplementNoticeReference{}
	if standing, awaiting := claim.Supplement(); awaiting {
		return standing.Notice, standing.Deadline, HandleClaimUndecidedReasonNone
	}
	withoutRule := func(reason HandleClaimUndecidedReason) (domain.SupplementNoticeReference, time.Time, HandleClaimUndecidedReason) {
		if setByOperator.IsZero() {
			return none, time.Time{}, reason
		}
		deadline := setByOperator.UTC()
		notice, err := domain.NewSupplementNoticeReference(basisSupplementSetByOperator + "/" + deadline.Format(time.RFC3339))
		if err != nil {
			return none, time.Time{}, reason
		}
		return notice, deadline, HandleClaimUndecidedReasonNone
	}
	if !rule.Registered {
		return withoutRule(EligibilitySupplementDeadlineNotRegistered)
	}
	deadline, derived := domain.NaturalDaysDeadline(now, rule.Days, rule.Zone)
	if !derived || rule.RuleVersion == "" || !domain.SupplementStartsWhenRequested(rule.StartEvent) {
		return withoutRule(EligibilitySupplementDeadlineUnderivable)
	}
	notice, err := domain.NewSupplementNoticeReference(deadlineBasis(rule, now, deadline))
	if err != nil {
		return none, time.Time{}, EligibilitySupplementDeadlineUnderivable
	}
	return notice, deadline, HandleClaimUndecidedReasonNone
}

// judgeApplicantAuthorization 核申请人授权：目录给名单，索赔给申请人，在列即过。
//
// 三种落法分开，因为恢复动作各不相同：目录未登记等租户登记（PAR-VIS-08 实例半边）；
// 存量索赔未带申请人是提交事实缺一格、没有登记可补，出路只有按正确申请人重提；在场
// 且不在列是核对作出的「不匹配」，落 dimensionRefused——`AT-VE-125` 的「不受理」，
// 不占 ADR-0051 的永久格，也不折进「核不了」。
func judgeApplicantAuthorization(rules ports.EligibilityRules, claim *domain.ClaimItem) dimensionVerdict {
	if !rules.Authorization.Registered {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisAuthorizationAbsent,
			reason:  EligibilityAuthorizationNotRegistered,
		}
	}
	applicant, carried := claim.Applicant()
	if !carried {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisApplicantNotCarried + "/" + rules.Authorization.RuleVersion,
			reason:  EligibilityApplicantNotCarried,
			check:   domain.ClaimCheck{RuleVersion: rules.Authorization.RuleVersion},
		}
	}
	for _, authorized := range rules.Authorization.AuthorizedApplicants {
		if authorized == applicant {
			return dimensionVerdict{
				outcome: dimensionPassed,
				basis:   basisApplicantAuthorized + "/" + rules.Authorization.RuleVersion,
				check:   domain.ClaimCheck{RuleVersion: rules.Authorization.RuleVersion},
			}
		}
	}
	return dimensionVerdict{
		outcome: dimensionRefused,
		basis:   basisApplicantNotAuthorized + "/" + rules.Authorization.RuleVersion,
		check:   domain.ClaimCheck{RuleVersion: rules.Authorization.RuleVersion},
	}
}

// judgeDuplicateRelation 核重复关系：同租户下同（客户账户+目标范围+索赔类型）还有没有
// 别的在办索赔。
//
// 看到有重复时落`核不了`而不是`不予受理`：同一件包裹先报部分破损、后来整件丢了，是两次
// 各有道理的索赔；同一件事报了两遍才是重复。哪一种只有看过两份材料的人分得清，所以由人
// 裁定（rule 那一步），系统不拿一个计数造出永久拒赔格。没有重复则这一维肯定通过，那是
// 事实本身给的答案，不需要规则。
func (handler *HandleClaimHandler) judgeDuplicateRelation(
	ctx context.Context,
	tenant domain.TenantID,
	claim *domain.ClaimItem,
) dimensionVerdict {
	others, err := handler.deps.Claims.LiveScopeClaims(
		ctx, tenant, claim.Customer(), claim.Target(), claim.Kind(), claim.Reference())
	if err != nil {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisDuplicateUnavailable,
			reason:  ClaimStoreUnavailable,
		}
	}
	if len(others) > 0 {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisDuplicateFound + "/" + strconv.Itoa(len(others)),
			reason:  EligibilityDuplicateUnresolved,
			check:   domain.ClaimCheck{Others: others},
		}
	}
	return dimensionVerdict{outcome: dimensionPassed, basis: basisDuplicateNone}
}

// judgeMinimumMaterials 核最低材料要求：目录给必须齐备的清单，证据侧给已经收到的，
// 相减即缺口。
//
// 缺口非空落`差材料`而不是`不予受理`——这是本切片最要紧的一格。`parcel-shipment` 的
// 收寄资格视图在证据取不到时如实答「未成立」并点名首项缺口，那一格在 PS 可续办；把
// 那份写法搬到这里会变成不可逆的默认拒赔，而编译与测试都不会拦。
func (handler *HandleClaimHandler) judgeMinimumMaterials(
	ctx context.Context,
	tenant domain.TenantID,
	batch domain.ClaimBatchReference,
	item domain.ClaimItemID,
	rules ports.EligibilityRules,
) dimensionVerdict {
	if !rules.Materials.Registered {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisMaterialsAbsent,
			reason:  EligibilityMaterialsNotRegistered,
		}
	}
	check := domain.ClaimCheck{RuleVersion: rules.Materials.RuleVersion}
	for _, required := range rules.Materials.Required {
		check.Required = append(check.Required, required.String())
	}
	received, known, err := handler.deps.Evidence.ReceivedMaterials(ctx, tenant, batch, item)
	if err != nil || !known {
		return dimensionVerdict{
			outcome: dimensionUncheckable,
			basis:   basisEvidenceUnknown,
			reason:  EligibilityEvidenceUnavailable,
			check:   check,
		}
	}

	present := make(map[string]struct{}, len(received))
	for _, material := range received {
		present[material.String()] = struct{}{}
	}
	var missing []domain.MaterialRequirementReference
	for _, required := range rules.Materials.Required {
		if _, ok := present[required.String()]; !ok {
			missing = append(missing, required)
			check.Missing = append(check.Missing, required.String())
		}
	}
	if len(missing) > 0 {
		return dimensionVerdict{
			outcome: dimensionShortOfMaterials,
			basis:   basisMaterialsShort + "/" + rules.Materials.RuleVersion + "/" + joinMaterials(missing),
			missing: missing,
			check:   check,
		}
	}
	return dimensionVerdict{
		outcome: dimensionPassed,
		basis:   basisMaterialsComplete + "/" + rules.Materials.RuleVersion,
		check:   check,
	}
}

// supplementRequirementFor 凑齐等待补充的四件落点。缺少材料由差集得出、补充范围取
// 索赔自己固定的目标范围（CONTEXT 硬句：每个索赔项固定一个目标包裹或明确服务范围，
// 要补的材料只能落在那个范围里）、通知依据与当前截止由 supplementTerm 给。
//
// 凑不齐即答不成立，调用方停在未决而不是记一个残缺的第三态：没有这四件的`等待补充`
// 与`资格尚未审核`分不开（ADR-0051）。这里没有一处编排自造的词——材料名全来自目录
// 签发的引用，编排只作差集与排序。
func supplementRequirementFor(
	claim *domain.ClaimItem,
	missing []domain.MaterialRequirementReference,
	notice domain.SupplementNoticeReference,
	deadline time.Time,
) (domain.SupplementRequirement, bool) {
	materials, err := domain.NewMissingMaterialsReference(joinMaterials(missing))
	if err != nil {
		return domain.SupplementRequirement{}, false
	}
	scope, err := domain.NewSupplementScopeReference(claim.Target().String())
	if err != nil {
		return domain.SupplementRequirement{}, false
	}
	requirement, err := domain.NewSupplementRequirement(materials, scope, notice, deadline)
	if err != nil {
		return domain.SupplementRequirement{}, false
	}
	return requirement, true
}

// joinMaterials 把材料引用排序后连成一串。排序是为了同一组缺口每次得出同一串——
// 缺少材料要随索赔项永久留底，顺序一变，两次实为同一缺口的记录就看着像变过。
func joinMaterials(materials []domain.MaterialRequirementReference) string {
	values := make([]string, 0, len(materials))
	for _, material := range materials {
		values = append(values, material.String())
	}
	sort.Strings(values)
	return strings.Join(values, domain.MissingMaterialsSeparator)
}

func collectMissingMaterials(verdicts []dimensionVerdict) []domain.MaterialRequirementReference {
	var missing []domain.MaterialRequirementReference
	for _, verdict := range verdicts {
		if verdict.outcome == dimensionShortOfMaterials {
			missing = append(missing, verdict.missing...)
		}
	}
	return missing
}

// composeScreenBasis 把五维依据连成随资格结果入账的那一串，前缀规则版本。CONTEXT
// 要求结果保存合同、首次索赔期限、授权、重复关系和材料依据——五样各占一段，缺哪一段
// 都说明有一维没核过。
func composeScreenBasis(rules ports.EligibilityRules, verdicts []dimensionVerdict) string {
	parts := make([]string, 0, len(verdicts)+1)
	parts = append(parts, "eligibility-rules/"+rules.RuleVersion)
	for _, verdict := range verdicts {
		parts = append(parts, verdict.basis)
	}
	return strings.Join(parts, "; ")
}

// ConcludeClaim 入账责任结论并把它交给结算：资格未审或未通过形不成结论（领域把门，
// 编排答未受理不撞错）；已有结论不覆盖，重放只把同一份意图再交一次（ADR-0043）。
func (handler *HandleClaimHandler) ConcludeClaim(
	ctx context.Context,
	command ConcludeClaimCommand,
) (HandleClaimResult, error) {
	claim, result, ok := handler.loadClaim(ctx, command.TenantID, command.Batch, command.Item)
	if !ok {
		return result, nil
	}
	if !present(command.Basis) || !present(command.Operator) {
		return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimBasisMissing}, nil
	}

	now := handler.deps.Clock.Now()
	reviewBy, ruleVersion, undecided := handler.reviewDeadline(ctx, command, claim, now)
	if undecided != HandleClaimUndecidedReasonNone {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: undecided}, nil
	}
	if err := claim.ConcludeLiability(command.Conclusion, reviewBy, now); err != nil {
		switch {
		case errors.Is(err, domain.ErrClaimAlreadyConcluded):
			return HandleClaimResult{
				outcome:    ClaimConclusionAlreadyRecorded,
				claim:      claim,
				handoffRef: handler.handOffLiability(ctx, command.TenantID, claim),
			}, nil
		case errors.Is(err, domain.ErrClaimNotScreened):
			return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimNotEligibleYet}, nil
		case errors.Is(err, domain.ErrClaimWithdrawn):
			return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimIsWithdrawn}, nil
		case !command.Conclusion.IsValid():
			return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim}, nil
		case !reviewBy.After(now):
			return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimDeadlineNotLater}, nil
		default:
			return HandleClaimResult{}, fmt.Errorf("conclude liability: %w", err)
		}
	}
	// 冲突时不交结算意图：结论没落库，交出去就是让下游按一份不存在的结论算钱。
	if answer, ok, err := handler.recordClaim(ctx, command.TenantID, claim); !ok {
		return answer, err
	}
	if err := handler.note(ctx, command.TenantID, claim, domain.ClaimHandlingRecord{
		Action:      domain.ClaimLiabilityConcluded,
		Note:        command.Basis,
		Conclusion:  command.Conclusion,
		Deadline:    reviewBy,
		RuleVersion: ruleVersion,
		RecordedBy:  command.Operator,
		RecordedAt:  now,
	}); err != nil {
		return HandleClaimResult{}, err
	}
	return HandleClaimResult{
		outcome:    ClaimConcluded,
		claim:      claim,
		handoffRef: handler.handOffLiability(ctx, command.TenantID, claim),
	}, nil
}

// reviewDeadline 答这份责任结论的复核截止：适用规则登了结论复核期限就从此刻按它算，没登或算不出才用审核方给的那一个，两样都没有
// 才停在未决。第二个返回值是照哪一版规则算的，由审核方给时为空。索赔还没过审或已有结论时不取规则：这两格由领域答，规则读不到不该把它们盖成未决——已有结论的重放还要把意图再交一次。
func (handler *HandleClaimHandler) reviewDeadline(
	ctx context.Context,
	command ConcludeClaimCommand,
	claim *domain.ClaimItem,
	now time.Time,
) (time.Time, string, HandleClaimUndecidedReason) {
	screen, screened := claim.Screen()
	if _, concluded := claim.Conclusion(); concluded || !screened || screen != domain.ClaimEligible || claim.Withdrawn() {
		return command.ReviewBy, "", HandleClaimUndecidedReasonNone
	}
	rules, declared, err := handler.rulesFor(ctx, command.TenantID, claim)
	if err != nil {
		return time.Time{}, "", EligibilityRulesUnavailable
	}
	rule := rules.Review
	registered := declared && rule.Registered
	if registered && domain.ReviewStartsWhenConcluded(rule.StartEvent) {
		if deadline, derived := domain.NaturalDaysDeadline(now, rule.Days, rule.Zone); derived {
			return deadline, rule.RuleVersion, HandleClaimUndecidedReasonNone
		}
	}
	if !command.ReviewBy.IsZero() {
		return command.ReviewBy, "", HandleClaimUndecidedReasonNone
	}
	if registered {
		return time.Time{}, "", ConclusionReviewDeadlineUnderivable
	}
	return time.Time{}, "", ConclusionReviewDeadlineNotRegistered
}

// ReviewClaim 受控复核：期限内换出新结论版本、原结论保留并把新版本交给结算；复核后维持原结论的
// 记下这次复核、不出新版本、不再交结算；期限届满即不受理复核，原结论不变——那是有依据的业务答案，
// 不是故障。
func (handler *HandleClaimHandler) ReviewClaim(
	ctx context.Context,
	command ReviewClaimCommand,
) (HandleClaimResult, error) {
	claim, result, ok := handler.loadClaim(ctx, command.TenantID, command.Batch, command.Item)
	if !ok {
		return result, nil
	}

	if !present(command.Basis) || !present(command.Operator) {
		return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimBasisMissing}, nil
	}

	now := handler.deps.Clock.Now()
	changed, err := claim.ReviewConclusion(command.Conclusion, now)
	if err != nil {
		switch {
		case errors.Is(err, domain.ErrReviewWindowClosed):
			return HandleClaimResult{outcome: ClaimReviewWindowClosed, claim: claim}, nil
		case errors.Is(err, domain.ErrClaimNotScreened):
			return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimNotEligibleYet}, nil
		case errors.Is(err, domain.ErrClaimWithdrawn):
			return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim, notAcceptedReason: ClaimIsWithdrawn}, nil
		case errors.Is(err, domain.ErrInvalidClaim):
			return HandleClaimResult{outcome: HandleClaimNotAccepted, claim: claim}, nil
		default:
			return HandleClaimResult{}, fmt.Errorf("review conclusion: %w", err)
		}
	}
	// 维持原结论也照样落一次修订：两个人同时复核同一项，一个维持、一个改判，后到的那个要看见自己判的已经不是当前那一版。
	// 冲突时不交结算意图：换出的新结论版本没落库，交出去就是让结算按一份不存在的
	// 复核改口径，而原结论在库里仍然有效。
	if answer, ok, err := handler.recordClaim(ctx, command.TenantID, claim); !ok {
		return answer, err
	}
	if err := handler.note(ctx, command.TenantID, claim, domain.ClaimHandlingRecord{
		Action:     domain.ClaimLiabilityReviewed,
		Note:       command.Basis,
		Conclusion: command.Conclusion,
		RecordedBy: command.Operator,
		RecordedAt: now,
	}); err != nil {
		return HandleClaimResult{}, err
	}
	if !changed {
		return HandleClaimResult{outcome: ClaimConclusionUpheld, claim: claim}, nil
	}
	return HandleClaimResult{
		outcome:    ClaimReviewed,
		claim:      claim,
		handoffRef: handler.handOffLiability(ctx, command.TenantID, claim),
	}, nil
}

// OpenRecovery 独立建立追偿事项：不读任何索赔——通知或主张条件成立即可发起，客户
// 索赔、责任结论与赔付都不是前置。幂等按（案件+相对方+范围）。
func (handler *HandleClaimHandler) OpenRecovery(
	ctx context.Context,
	command OpenRecoveryCommand,
) (HandleClaimResult, error) {
	if command.TenantID.String() == "" ||
		command.Case.String() == "" ||
		command.Counterparty.String() == "" ||
		command.Basis.String() == "" ||
		command.LegalEntity.String() == "" ||
		command.Scope.String() == "" ||
		command.Evidence.String() == "" ||
		command.Deadline.IsZero() {
		return HandleClaimResult{outcome: HandleClaimNotAccepted}, nil
	}

	existing, found, err := handler.deps.Recoveries.FindCurrent(
		ctx, command.TenantID, command.Case, command.Counterparty, command.Scope)
	if err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: RecoveryStoreUnavailable}, nil
	}
	if found {
		return HandleClaimResult{outcome: RecoveryExistingResult, matter: existing, hasMatter: true}, nil
	}

	matterID, err := handler.deps.Identities.NextRecoveryMatterID(ctx)
	if err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: RecoveryIdentityUnavailable}, nil
	}
	matter, err := domain.OpenRecoveryMatter(domain.RecoveryMatterSpec{
		ID:           matterID,
		Case:         command.Case,
		Counterparty: command.Counterparty,
		Basis:        command.Basis,
		LegalEntity:  command.LegalEntity,
		Scope:        command.Scope,
		Evidence:     command.Evidence,
		Deadline:     command.Deadline,
		OpenedAt:     handler.deps.Clock.Now(),
	})
	if err != nil {
		return HandleClaimResult{}, fmt.Errorf("open recovery matter: %w", err)
	}
	saved, err := handler.deps.Recoveries.Save(ctx, command.TenantID, matter)
	if err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: RecoveryStoreUnavailable}, nil
	}
	switch saved {
	case ports.RecoverySaved:
		return HandleClaimResult{outcome: RecoveryOpened, matter: matter, hasMatter: true}, nil
	case ports.RecoveryAlreadyRecorded:
		existing, found, err := handler.deps.Recoveries.FindCurrent(
			ctx, command.TenantID, command.Case, command.Counterparty, command.Scope)
		if err != nil || !found {
			return HandleClaimResult{outcome: HandleClaimUndecided, reason: RecoveryStoreUnavailable}, nil
		}
		return HandleClaimResult{outcome: RecoveryExistingResult, matter: existing, hasMatter: true}, nil
	default:
		return HandleClaimResult{}, fmt.Errorf("open recovery: unexpected save outcome %d", saved)
	}
}

// RecordRecovery 追记一次追偿动作节点：预先通知与正式主张各有各的尝试序列（attempt
// 按事项+种类递增），失败后的重试是新记录不是改写，所有尝试与内容版本保留。义务判据
// 取事项固定的责任依据——哪个节点满足期限义务由它背后的协议或条款说了算，这里不判。
func (handler *HandleClaimHandler) RecordRecovery(
	ctx context.Context,
	command RecordRecoveryCommand,
) (HandleClaimResult, error) {
	if command.TenantID.String() == "" ||
		command.Matter.String() == "" ||
		command.Kind.String() == "" ||
		command.ContentRef == "" ||
		command.Milestone.String() == "" ||
		command.OccurredAt.IsZero() {
		return HandleClaimResult{outcome: HandleClaimNotAccepted}, nil
	}

	matter, found, err := handler.deps.Recoveries.FindByID(ctx, command.TenantID, command.Matter)
	if err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: RecoveryStoreUnavailable}, nil
	}
	if !found {
		return HandleClaimResult{outcome: HandleClaimNotAccepted}, nil
	}

	attempts, err := handler.deps.Recoveries.CountActions(ctx, command.TenantID, command.Matter, command.Kind)
	if err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: RecoveryStoreUnavailable}, nil
	}
	action, err := domain.RecordRecoveryAction(
		command.Matter,
		command.Kind,
		command.ContentRef,
		command.Milestone,
		matter.Basis(),
		command.OccurredAt,
		attempts+1,
	)
	if err != nil {
		return HandleClaimResult{}, fmt.Errorf("record recovery action: %w", err)
	}
	if err := handler.deps.Recoveries.AppendAction(ctx, command.TenantID, action); err != nil {
		return HandleClaimResult{outcome: HandleClaimUndecided, reason: RecoveryStoreUnavailable}, nil
	}
	return HandleClaimResult{outcome: RecoveryActionRecorded, matter: matter, hasMatter: true, action: action, hasAction: true}, nil
}

// loadClaim 取回（租户+批次+项）指名的索赔。第三个返回值为 false 时第二个返回值即
// 应答——三个判断入口共用同一段取回与未受理分流，各写一遍迟早分叉。
func (handler *HandleClaimHandler) loadClaim(
	ctx context.Context,
	tenant domain.TenantID,
	batch domain.ClaimBatchReference,
	item domain.ClaimItemID,
) (*domain.ClaimItem, HandleClaimResult, bool) {
	if tenant.String() == "" || batch.String() == "" || item.String() == "" {
		return nil, HandleClaimResult{outcome: HandleClaimNotAccepted}, false
	}
	claim, found, err := handler.deps.Claims.FindByBatchItem(ctx, tenant, batch, item)
	if err != nil {
		return nil, HandleClaimResult{outcome: HandleClaimUndecided, reason: ClaimStoreUnavailable}, false
	}
	if !found {
		return nil, HandleClaimResult{outcome: HandleClaimNotAccepted, notAcceptedReason: ClaimNotOnFile}, false
	}
	return claim, HandleClaimResult{}, true
}

// handOffLiability 把当前责任结论交给结算侧，交不出去时交回发布续办引用（ADR-0043）。
// 复核换出的新结论走同一条缝：意图仍由索赔项认领，重发携带的是当前版本。
func (handler *HandleClaimHandler) handOffLiability(ctx context.Context, tenant domain.TenantID, claim *domain.ClaimItem) string {
	if err := handler.deps.Settlement.HandOffLiability(ctx, ports.LiabilityHandoffIntent{
		TenantID: tenant,
		Claim:    claim,
	}); err != nil {
		return "CONT-" + shortDigest("LIABILITY_HANDOFF", claim.ID().String())
	}
	return ""
}
