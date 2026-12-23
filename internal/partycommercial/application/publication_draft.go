package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件是运营操作者面发布路径的四个用例（ADR-0126 Decision 三、四）：预览、录入、批准、发布。它们不新造
// 发布语义——发布那一步把已批准的载体交给既有的 PublishCommercialAuthorityHandler，答案代数一格不改；前三个
// 用例只经营载体。身份（录入者、批准者）由 Intake 从操作者信封交进命令，用例不从任何载荷里读身份。

// PreviewCommercialPublicationOutcome 是预览的结果代数：算出了摘要，或这份输入立不住。
type PreviewCommercialPublicationOutcome uint8

const (
	PreviewCommercialPublicationOutcomeInvalid PreviewCommercialPublicationOutcome = iota
	CommercialPublicationPreviewed
	CommercialPublicationPreviewNotAccepted
)

func (outcome PreviewCommercialPublicationOutcome) String() string {
	switch outcome {
	case CommercialPublicationPreviewed:
		return "PREVIEWED"
	case CommercialPublicationPreviewNotAccepted:
		return "NOT_ACCEPTED"
	default:
		return ""
	}
}

// PreviewCommercialPublicationCommand 携带一份拟录入的壳与正文。没有身份格：预览不落库、不记谁预览的；租户在壳上，
// 由 Intake 从信封填。
type PreviewCommercialPublicationCommand struct {
	Shell   domain.PublicationDraftShell
	Content domain.PublicationContent
}

// CommercialPublicationPreview 是预览的答案：规范化版本与摘要，或`未受理`的成因。
type CommercialPublicationPreview struct {
	outcome      PreviewCommercialPublicationOutcome
	canonical    domain.CanonicalPublicationContent
	hasCanonical bool
	refusalCause error
}

func (preview CommercialPublicationPreview) Outcome() PreviewCommercialPublicationOutcome {
	return preview.outcome
}

// Canonical 交回算出的规范化结果；`未受理`时第二个返回值为假——不交一个空摘要让人误以为算出来了。
func (preview CommercialPublicationPreview) Canonical() (domain.CanonicalPublicationContent, bool) {
	return preview.canonical, preview.hasCanonical
}

// RefusalCause 只在`未受理`时非空：没接的册 / 正文缺席 / 壳立不住，恢复动作各不相同，随结果交回。
func (preview CommercialPublicationPreview) RefusalCause() error { return preview.refusalCause }

// PreviewCommercialPublicationHandler 没有依赖：预览只过构造门，不读也不写任何登记册（ADR-0126 Decision 四）。
type PreviewCommercialPublicationHandler struct {
	purchase *PurchasePolicy
}

func NewPreviewCommercialPublicationHandler() *PreviewCommercialPublicationHandler {
	return &PreviewCommercialPublicationHandler{}
}

// Handle 把壳与正文过一遍与录入相同的门。构造门拒是`未受理`不是 error：这一格是答案（哪里不对），改载荷才会好。
func (handler *PreviewCommercialPublicationHandler) Handle(
	ctx context.Context,
	command PreviewCommercialPublicationCommand,
) (CommercialPublicationPreview, error) {
	canonical, err := domain.PreviewPublication(command.Shell, command.Content)
	if err != nil {
		return CommercialPublicationPreview{outcome: CommercialPublicationPreviewNotAccepted, refusalCause: err}, nil
	}
	if issue, err := handler.purchase.check(ctx, command.Shell.TenantID, command.Shell.Scope, command.Shell.Effective, command.Content.SupplierAgreement); err != nil {
		return CommercialPublicationPreview{}, err
	} else if issue != nil {
		return CommercialPublicationPreview{outcome: CommercialPublicationPreviewNotAccepted, refusalCause: issue}, nil
	}
	return CommercialPublicationPreview{outcome: CommercialPublicationPreviewed, canonical: canonical, hasCanonical: true}, nil
}

// SubmitPublicationDraftOutcome 是录入的结果代数：登记册三格落点逐名翻译，外加输入自己立不住的`未受理`。
type SubmitPublicationDraftOutcome uint8

const (
	SubmitPublicationDraftOutcomeInvalid SubmitPublicationDraftOutcome = iota
	PublicationDraftSubmitted
	PublicationDraftReplayed
	PublicationDraftRevised
	PublicationDraftContentFixed
	PublicationDraftNotAccepted
)

func (outcome SubmitPublicationDraftOutcome) String() string {
	switch outcome {
	case PublicationDraftSubmitted:
		return "DRAFT_SUBMITTED"
	case PublicationDraftReplayed:
		return "DRAFT_REPLAYED"
	case PublicationDraftRevised:
		return "DRAFT_REVISED"
	case PublicationDraftContentFixed:
		return "CONTENT_FIXED"
	case PublicationDraftNotAccepted:
		return "NOT_ACCEPTED"
	default:
		return ""
	}
}

// SubmitPublicationDraftCommand 携带一次录入：壳、正文与录入者。录入者由 Intake 从操作者信封交进来。
type SubmitPublicationDraftCommand struct {
	Shell     domain.PublicationDraftShell
	Content   domain.PublicationContent
	Submitter domain.OperatorSubjectReference
}

type SubmitPublicationDraftResult struct {
	outcome      SubmitPublicationDraftOutcome
	draft        domain.PublicationDraft
	hasDraft     bool
	refusalCause error
}

func (result SubmitPublicationDraftResult) Outcome() SubmitPublicationDraftOutcome {
	return result.outcome
}

// Draft 交回本次形成的载体（含算出的规范化版本与摘要）；`未受理`时没有载体可交。`内容已固定`时交回的是本次
// 拟录的那份而不是库上的——调用方要的是「我交的这份算出什么」，库上那份由读面另答。
func (result SubmitPublicationDraftResult) Draft() (domain.PublicationDraft, bool) {
	return result.draft, result.hasDraft
}

func (result SubmitPublicationDraftResult) RefusalCause() error { return result.refusalCause }

// SubmissionRefusedByMasterCode 把编号册的拒绝答成`未受理`。拒绝出在写入里，事务已经作废，由开事务的那一层在回滚以后来问；
// 别的错误不归这里答。
func SubmissionRefusedByMasterCode(err error) (SubmitPublicationDraftResult, bool) {
	var refused *ports.MasterCodeRefusedError
	if !errors.As(err, &refused) {
		return SubmitPublicationDraftResult{}, false
	}
	return SubmitPublicationDraftResult{outcome: PublicationDraftNotAccepted, refusalCause: refused}, true
}

type SubmitPublicationDraftHandler struct {
	purchase *PurchasePolicy

	drafts ports.PublicationDraftRegistry
	clock  ports.Clock
	// enabled 接上之后，录入的结算政策的币种才过启用范围这道门（见 EnabledReferences）。
	enabled EnabledReferences
}

// WithEnabledReferences 把启用范围的门接到录入编排上。发布编排还会再判一次（PublishCommercialAuthorityHandler）；这里先判，
// 是不让一份注定发不出去的载体走完批准才被拒——批准之后内容已固定，那时只能换版本号重来。
func (handler *SubmitPublicationDraftHandler) WithEnabledReferences(enabled EnabledReferences) *SubmitPublicationDraftHandler {
	handler.enabled = enabled
	return handler
}

func NewSubmitPublicationDraftHandler(drafts ports.PublicationDraftRegistry, clock ports.Clock) *SubmitPublicationDraftHandler {
	return &SubmitPublicationDraftHandler{drafts: drafts, clock: clock}
}

// Handle 形成`待批准`载体并落册。构造门拒是`未受理`、不碰登记册；落点由登记册答（同内容重放 / 待批准期间修订 /
// 已批准后内容固定），这里逐名翻译。
func (handler *SubmitPublicationDraftHandler) Handle(
	ctx context.Context,
	command SubmitPublicationDraftCommand,
) (SubmitPublicationDraftResult, error) {
	draft, err := domain.SubmitPublicationDraft(command.Shell, command.Content, command.Submitter, handler.clock.Now())
	if err != nil {
		return SubmitPublicationDraftResult{outcome: PublicationDraftNotAccepted, refusalCause: err}, nil
	}
	// 排在构造门之后：正文立不住的先答各自的成因。
	if issue, err := handler.purchase.check(ctx, command.Shell.TenantID, command.Shell.Scope, command.Shell.Effective, command.Content.SupplierAgreement); err != nil {
		return SubmitPublicationDraftResult{}, err
	} else if issue != nil {
		return SubmitPublicationDraftResult{outcome: PublicationDraftNotAccepted, refusalCause: issue}, nil
	}
	if body := command.Content.SettlementPolicy; body != nil {
		refusal, gateErr := settlementPolicyCurrencyRefusal(ctx, handler.enabled, command.Shell.TenantID, body.Applicability)
		if gateErr != nil {
			return SubmitPublicationDraftResult{}, fmt.Errorf("submit publication draft: %w", gateErr)
		}
		if refusal != nil {
			return SubmitPublicationDraftResult{outcome: PublicationDraftNotAccepted, refusalCause: refusal}, nil
		}
	}
	outcome, err := handler.drafts.SubmitDraft(ctx, draft)
	if err != nil {
		return SubmitPublicationDraftResult{}, fmt.Errorf("submit publication draft: %w", err)
	}
	result := SubmitPublicationDraftResult{draft: draft, hasDraft: true}
	switch outcome {
	case ports.PublicationDraftSaved:
		result.outcome = PublicationDraftSubmitted
	case ports.PublicationDraftUnchangedAfterReturn:
		return SubmitPublicationDraftResult{outcome: PublicationDraftNotAccepted, refusalCause: fmt.Errorf("协议已退回，请根据退回意见修改后重新提交")}, nil
	case ports.PublicationDraftReplayed:
		result.outcome = PublicationDraftReplayed
	case ports.PublicationDraftRevised:
		result.outcome = PublicationDraftRevised
	case ports.PublicationDraftContentFixed:
		result.outcome = PublicationDraftContentFixed
	default:
		return SubmitPublicationDraftResult{}, fmt.Errorf("submit publication draft: unexpected register outcome %q", outcome)
	}
	return result, nil
}

// ApprovePublicationDraftOutcome 是批准的结果代数。拒绝按恢复动作分格（ADR-0029）：`未配置`要租户登规则；
// `需换人批准`与`批准者不合格`要换人；`已批准`/`已发布`是载体已过了这一格；`已被替换`是两个操作者先后动手，
// 后到的重读再来；`读不回`是本构建折不回这份载体的正文，重发不会好，恢复动作落在操作者手里——`待批准`的按同一版本重新录入，
// `已批准`的换版本号（内容已固定）。
type ApprovePublicationDraftOutcome uint8

const (
	ApprovePublicationDraftOutcomeInvalid ApprovePublicationDraftOutcome = iota
	PublicationDraftApproved
	ApprovalDraftNotFound
	ApprovalDutyRuleNotConfigured
	PublicationDraftNeedsAnotherApprover
	PublicationDraftApproverNotQualified
	PublicationDraftAlreadyApproved
	ApprovalDraftAlreadyPublished
	ApprovalDraftChanged
	ApprovalDraftNotReadable
	ApprovalTermsRejected
	SupplierDraftReturned
)

func (outcome ApprovePublicationDraftOutcome) String() string {
	switch outcome {
	case PublicationDraftApproved:
		return "DRAFT_APPROVED"
	case ApprovalDraftNotFound:
		return "DRAFT_NOT_FOUND"
	case ApprovalDutyRuleNotConfigured:
		return "NOT_CONFIGURED"
	case PublicationDraftNeedsAnotherApprover:
		return "NEEDS_ANOTHER_APPROVER"
	case PublicationDraftApproverNotQualified:
		return "APPROVER_NOT_QUALIFIED"
	case PublicationDraftAlreadyApproved:
		return "DRAFT_ALREADY_APPROVED"
	case ApprovalDraftAlreadyPublished:
		return "DRAFT_ALREADY_PUBLISHED"
	case ApprovalDraftChanged:
		return "DRAFT_CHANGED"
	case SupplierDraftReturned:
		return "DRAFT_RETURNED"
	case ApprovalTermsRejected:
		return "NOT_ACCEPTED"
	case ApprovalDraftNotReadable:
		return "DRAFT_NOT_READABLE"
	default:
		return ""
	}
}

// ApprovePublicationDraftCommand 按版本身份四元指名载体，批准者是操作者主体（引用 + 授予集），由 Intake 从信封交进来。
type ApprovePublicationDraftCommand struct {
	ReturnReason *string
	// 仅从操作者信封取得，受控命令不带该时间。
	AuthorizedAt time.Time
	Tenant       domain.TenantID
	Kind         domain.CommercialObjectKind
	ObjectID     domain.CommercialObjectID
	Version      domain.CommercialVersionLabel
	Approver     domain.OperatorSubject
	// ExpectedDigest 是调用方看到并要批准的那份内容的摘要（ADR-0314 决定二）：载体此刻的摘要与它不同，就答`已变更`，
	// 不去批一份调用方没看过的内容。空串即不带前置条件——运营操作者面的 Intake 恒要求它在场，空只留给手上本就握着载体的调用方。
	ExpectedDigest string
	// ExpectedShellDigest 是调用方看到的版本壳（适用范围、有效区间、指名引用）的摘要：内容摘要不盖壳，壳在待批准期间可就地
	// 修订，所以壳要另绑。语义同 ExpectedDigest：空串即不带前置条件，运营操作者面的 Intake 恒要求它在场。
	ExpectedShellDigest string
}

type ApprovePublicationDraftResult struct {
	refusalCause error

	outcome    ApprovePublicationDraftOutcome
	draft      domain.PublicationDraft
	hasDraft   bool
	unreadable *domain.UnreadablePublicationDraft
}

func (result ApprovePublicationDraftResult) Outcome() ApprovePublicationDraftOutcome {
	return result.outcome
}

// Draft 交回推进后的载体；只在`已批准`时在场。
func (result ApprovePublicationDraftResult) Draft() (domain.PublicationDraft, bool) {
	return result.draft, result.hasDraft
}

// Unreadable 交回读不回的那一行在库上剩下的事实（状态、成因），只在`读不回`时在场。
func (result ApprovePublicationDraftResult) Unreadable() (*domain.UnreadablePublicationDraft, bool) {
	return result.unreadable, result.unreadable != nil
}

type ApprovePublicationDraftHandler struct {
	purchase *PurchasePolicy

	drafts ports.PublicationDraftRegistry
	rules  ports.ApprovalDutyRuleView
	clock  ports.Clock
}

func NewApprovePublicationDraftHandler(
	drafts ports.PublicationDraftRegistry,
	rules ports.ApprovalDutyRuleView,
	clock ports.Clock,
) *ApprovePublicationDraftHandler {
	return &ApprovePublicationDraftHandler{drafts: drafts, rules: rules, clock: clock}
}

// Handle 读载体、读审批职责规则、由领域批准门裁、写回。规则未登记即`未配置`不放行（PAR-COM-18）——不以任何默认
// 代替；载体已不在`待批准`时按它此刻在哪一格答，不重复批。
func (handler *ApprovePublicationDraftHandler) Handle(
	ctx context.Context,
	command ApprovePublicationDraftCommand,
) (ApprovePublicationDraftResult, error) {
	draft, found, err := handler.drafts.LoadDraft(ctx, command.Tenant, command.Kind, command.ObjectID, command.Version)
	if unreadable, ok := unreadableDraftOf(err); ok {
		return approvalOfUnreadable(unreadable, command), nil
	}
	if err != nil {
		return ApprovePublicationDraftResult{}, fmt.Errorf("approve publication draft: %w", err)
	}
	if !found {
		return ApprovePublicationDraftResult{outcome: ApprovalDraftNotFound}, nil
	}
	// 内容身份先于状态：调用方看到的不是载体此刻的内容时，「已批准」这类状态答案会让他以为批的是自己看过的那份。
	if draftChangedSince(draft.Canonical().Digest().String(), draft.ShellDigest(), command.ExpectedDigest, command.ExpectedShellDigest) {
		return ApprovePublicationDraftResult{outcome: ApprovalDraftChanged}, nil
	}
	switch draft.Status() {
	case domain.PublicationDraftApproved:
		return ApprovePublicationDraftResult{outcome: PublicationDraftAlreadyApproved}, nil
	case domain.PublicationDraftPublished:
		return ApprovePublicationDraftResult{outcome: ApprovalDraftAlreadyPublished}, nil
	}

	approvedAt := command.AuthorizedAt
	if approvedAt.IsZero() {
		approvedAt = handler.clock.Now()
	}
	rule, configured, err := handler.rules.LoadApprovalDutyRule(ctx, command.Tenant, approvedAt)
	if err != nil {
		return ApprovePublicationDraftResult{}, fmt.Errorf("approve publication draft: %w", err)
	}
	if !configured {
		return ApprovePublicationDraftResult{outcome: ApprovalDutyRuleNotConfigured}, nil
	}

	approved, err := draft.Approve(command.Approver, rule, approvedAt)
	switch {
	case errors.Is(err, domain.ErrApproverIsSubmitter):
		return ApprovePublicationDraftResult{outcome: PublicationDraftNeedsAnotherApprover}, nil
	case errors.Is(err, domain.ErrApproverLacksRequiredLevel):
		return ApprovePublicationDraftResult{outcome: PublicationDraftApproverNotQualified}, nil
	case err != nil:
		// 规则不是本租户的、批准者立不住、时刻早于录入：都是装配或调用方的错，不是业务答案。
		return ApprovePublicationDraftResult{}, fmt.Errorf("approve publication draft: %w", err)
	}

	if draft.ReturnReason() != "" {
		return ApprovePublicationDraftResult{outcome: ApprovalTermsRejected, refusalCause: fmt.Errorf("此稿已退回，请先更正并重新提交：%s", draft.ReturnReason())}, nil
	}
	if command.ReturnReason != nil {
		store, ok := handler.drafts.(ports.SupplierDraftReturns)
		if !ok || draft.Kind() != domain.SupplierAgreementObject || *command.ReturnReason == "" {
			return ApprovePublicationDraftResult{outcome: ApprovalTermsRejected, refusalCause: errors.New("无法退回此稿")}, nil
		}
		returned, err := store.ReturnSupplierDraft(ctx, draft, command.Approver.Reference().String(), *command.ReturnReason, approvedAt)
		if err != nil {
			return ApprovePublicationDraftResult{}, err
		}
		if !returned {
			return ApprovePublicationDraftResult{outcome: ApprovalDraftChanged}, nil
		}
		return ApprovePublicationDraftResult{outcome: SupplierDraftReturned}, nil
	}
	if issue, err := handler.purchase.check(ctx, draft.Tenant(), draft.Scope(), draft.Effective(), draft.Content().SupplierAgreement); err != nil {
		return ApprovePublicationDraftResult{}, err
	} else if issue != nil {
		return ApprovePublicationDraftResult{outcome: ApprovalTermsRejected, refusalCause: issue}, nil
	}
	outcome, err := handler.drafts.AdvanceDraft(ctx, approved)
	if err != nil {
		return ApprovePublicationDraftResult{}, fmt.Errorf("approve publication draft: %w", err)
	}
	switch outcome {
	case ports.PublicationDraftAdvanced:
		return ApprovePublicationDraftResult{outcome: PublicationDraftApproved, draft: approved, hasDraft: true}, nil
	case ports.PublicationDraftAdvanceNotFound:
		return ApprovePublicationDraftResult{outcome: ApprovalDraftNotFound}, nil
	case ports.PublicationDraftAdvanceSuperseded:
		return ApprovePublicationDraftResult{outcome: ApprovalDraftChanged}, nil
	default:
		return ApprovePublicationDraftResult{}, fmt.Errorf("approve publication draft: unexpected register outcome %q", outcome)
	}
}

// approvalOfUnreadable 答批准遇到本构建折不回正文的载体行：只凭库上剩下的事实，不碰正文。内容身份先于状态（与读得回的
// 载体同序）；`已发布`是终点，不需要正文就能如实答，答`读不回`反而会叫操作者去重录一个已在册的版本；`待批准`与`已批准`的
// 载体批不了也发不了，答`读不回`——`已批准`不答「已批准、可以发布」，那会把操作者引向一次必败的发布。
func approvalOfUnreadable(unreadable *domain.UnreadablePublicationDraft, command ApprovePublicationDraftCommand) ApprovePublicationDraftResult {
	switch {
	case draftChangedSince(unreadable.ContentDigest().String(), unreadable.ShellDigest(), command.ExpectedDigest, command.ExpectedShellDigest):
		return ApprovePublicationDraftResult{outcome: ApprovalDraftChanged}
	case unreadable.Status() == domain.PublicationDraftPublished:
		return ApprovePublicationDraftResult{outcome: ApprovalDraftAlreadyPublished}
	default:
		return ApprovePublicationDraftResult{outcome: ApprovalDraftNotReadable, unreadable: unreadable}
	}
}

// unreadableDraftOf 认出载体册读回时交回的「本构建折不回正文」一格（ports.PublicationDraftRegistry 的 LoadDraft 合同）。
func unreadableDraftOf(err error) (*domain.UnreadablePublicationDraft, bool) {
	var unreadable *domain.UnreadablePublicationDraft
	return unreadable, errors.As(err, &unreadable)
}

// PublishPublicationDraftOutcome 是发布载体的结果代数。`已发布`说的是受控发布落定且载体推进；`发布未落定`说的是
// 发布用例答了`未决`/`冲突`/`未受理`之一——载体留在`已批准`，发布用例的答案随结果交回，续办照那一格办；
// `等待生效边界`是载体区间未开：发布用例对挂在`已计划生效`版本上的声明整项拒绝、只增仓储没有日后补声明的口
// （PublishCommercialAuthorityHandler 的既有语义），而载体永远带正文，所以到界前不交给它，届期再发布。
// `读不回`是本构建折不回这份载体的正文，没有东西可交给发布用例：它与`发布未落定`分格，因为恢复动作不同——那一格照发布
// 用例的答案续办，这一格要操作者重新录入（`待批准`）或换版本号（`已批准`）。
type PublishPublicationDraftOutcome uint8

const (
	PublishPublicationDraftOutcomeInvalid PublishPublicationDraftOutcome = iota
	PublicationDraftPublished
	PublicationDraftNotFound
	PublicationDraftNotApproved
	PublicationDraftAlreadyPublished
	PublicationDraftAwaitsEffectiveStart
	PublicationDraftPublicationNotLanded
	PublicationDraftChanged
	PublicationDraftNotReadable
	// PublicationDraftSigningEvidenceRequired：发布用例答了缺签署证据。载体留在已批准，版本不入册。
	PublicationDraftSigningEvidenceRequired
)

func (outcome PublishPublicationDraftOutcome) String() string {
	switch outcome {
	case PublicationDraftPublished:
		return "DRAFT_PUBLISHED"
	case PublicationDraftNotFound:
		return "DRAFT_NOT_FOUND"
	case PublicationDraftNotApproved:
		return "DRAFT_NOT_APPROVED"
	case PublicationDraftAlreadyPublished:
		return "DRAFT_ALREADY_PUBLISHED"
	case PublicationDraftAwaitsEffectiveStart:
		return "DRAFT_AWAITS_EFFECTIVE_START"
	case PublicationDraftPublicationNotLanded:
		return "PUBLICATION_NOT_LANDED"
	case PublicationDraftChanged:
		return "DRAFT_CHANGED"
	case PublicationDraftNotReadable:
		return "DRAFT_NOT_READABLE"
	case PublicationDraftSigningEvidenceRequired:
		return "SIGNING_EVIDENCE_REQUIRED"
	default:
		return ""
	}
}

// PublishPublicationDraftCommand 按版本身份四元指名载体。没有身份格：发布不再记谁按的键——批准者已在载体上，
// 发布只是把批准过的东西交出去（ADR-0126 Decision 三）。
type PublishPublicationDraftCommand struct {
	Publisher string
	Tenant    domain.TenantID
	Kind      domain.CommercialObjectKind
	ObjectID  domain.CommercialObjectID
	Version   domain.CommercialVersionLabel
	// ExpectedDigest 同 ApprovePublicationDraftCommand.ExpectedDigest：发布的是调用方看到的那份已批准内容，载体此刻的摘要
	// 与它不同就答`已变更`、不发布（ADR-0314 决定二）。
	ExpectedDigest string
	// ExpectedShellDigest 同 ApprovePublicationDraftCommand.ExpectedShellDigest。
	ExpectedShellDigest string
}

type PublishPublicationDraftResult struct {
	outcome        PublishPublicationDraftOutcome
	publication    PublishCommercialAuthorityResult
	hasPublication bool
	unreadable     *domain.UnreadablePublicationDraft
}

func (result PublishPublicationDraftResult) Outcome() PublishPublicationDraftOutcome {
	return result.outcome
}

// Publication 交回受控发布用例的答案，只在真交给了它时在场（`已发布`与`发布未落定`两格）。
func (result PublishPublicationDraftResult) Publication() (PublishCommercialAuthorityResult, bool) {
	return result.publication, result.hasPublication
}

// Unreadable 交回读不回的那一行在库上剩下的事实（状态、成因），只在`读不回`时在场。
func (result PublishPublicationDraftResult) Unreadable() (*domain.UnreadablePublicationDraft, bool) {
	return result.unreadable, result.unreadable != nil
}

// PublishPublicationDraftHandler 收的是具体的 *PublishCommercialAuthorityHandler 而不是接口：发布 = 交既有用例
// 是 ADR-0126 Decision 三的形，接口会让装配点把别的东西接进来而编译仍绿。
type PublishPublicationDraftHandler struct {
	drafts    ports.PublicationDraftRegistry
	publisher *PublishCommercialAuthorityHandler
	clock     ports.Clock
}

func NewPublishPublicationDraftHandler(
	drafts ports.PublicationDraftRegistry,
	publisher *PublishCommercialAuthorityHandler,
	clock ports.Clock,
) *PublishPublicationDraftHandler {
	return &PublishPublicationDraftHandler{drafts: drafts, publisher: publisher, clock: clock}
}

// Handle 只接`已批准`载体：壳 + 算出的摘要作规格、载体交出的批准依据作批准、角色确认由批准门代答、正文折成
// 声明，交给受控发布；落定（含重放）即推进载体为`已发布`，没落定载体原样留着。调用方把本方法与发布用例的
// 写入包在同一笔事务里。
func (handler *PublishPublicationDraftHandler) Handle(
	ctx context.Context,
	command PublishPublicationDraftCommand,
) (PublishPublicationDraftResult, error) {
	draft, found, err := handler.drafts.LoadDraft(ctx, command.Tenant, command.Kind, command.ObjectID, command.Version)
	if unreadable, ok := unreadableDraftOf(err); ok {
		return publicationOfUnreadable(unreadable, command), nil
	}
	if err != nil {
		return PublishPublicationDraftResult{}, fmt.Errorf("publish publication draft: %w", err)
	}
	if !found {
		return PublishPublicationDraftResult{outcome: PublicationDraftNotFound}, nil
	}
	if draftChangedSince(draft.Canonical().Digest().String(), draft.ShellDigest(), command.ExpectedDigest, command.ExpectedShellDigest) {
		return PublishPublicationDraftResult{outcome: PublicationDraftChanged}, nil
	}
	switch draft.Status() {
	case domain.PublicationDraftPendingApproval:
		return PublishPublicationDraftResult{outcome: PublicationDraftNotApproved}, nil
	case domain.PublicationDraftPublished:
		return PublishPublicationDraftResult{outcome: PublicationDraftAlreadyPublished}, nil
	}
	now := handler.clock.Now()
	if now.Before(draft.Effective().StartsAt()) {
		// 到界前发布会把正文挂在`已计划生效`的版本上，发布用例整项拒——那是它的既有语义（声明只能随已生效
		// 版本登记），这里把它翻成一格答案而不是让调用方撞一个 error。
		return PublishPublicationDraftResult{outcome: PublicationDraftAwaitsEffectiveStart}, nil
	}

	approval, err := draft.PublicationApproval()
	if err != nil {
		return PublishPublicationDraftResult{}, fmt.Errorf("publish publication draft: %w", err)
	}
	publication, err := handler.publisher.Handle(ctx, PublishCommercialAuthorityCommand{
		Spec:     draft.PublicationSpec(),
		Approval: approval,
		// 角色是否够由批准门按审批职责规则判过了（ADR-0126 Decision 三），这一格不再是载荷里一句自报。
		RoleStanding: domain.ApprovalRoleConfirmed,
		Declarations: declarationsOfContent(draft.Content()),
	})
	if err != nil {
		return PublishPublicationDraftResult{}, fmt.Errorf("publish publication draft: %w", err)
	}
	result := PublishPublicationDraftResult{publication: publication, hasPublication: true}
	switch publication.Outcome() {
	case CommercialVersionPublishedEffective, CommercialVersionPlannedEffective, CommercialPublicationReplayed:
	case CommercialPublicationSigningEvidenceRequired:
		result.outcome = PublicationDraftSigningEvidenceRequired
		return result, nil
	default:
		result.outcome = PublicationDraftPublicationNotLanded
		return result, nil
	}

	published, err := draft.MarkPublished(now)
	if err != nil {
		return PublishPublicationDraftResult{}, fmt.Errorf("publish publication draft: %w", err)
	}
	outcome, err := handler.drafts.AdvanceDraft(ctx, published.WithPublisher(command.Publisher))
	if err != nil {
		return PublishPublicationDraftResult{}, fmt.Errorf("publish publication draft: %w", err)
	}
	switch outcome {
	case ports.PublicationDraftAdvanced:
		result.outcome = PublicationDraftPublished
	case ports.PublicationDraftAdvanceNotFound:
		// 读时在、写时不在：载体行不删，这一格正常运行里到不了；照实翻译，让事务回滚由调用方按 error 处置。
		return PublishPublicationDraftResult{}, fmt.Errorf("publish publication draft: 载体在发布落定后读不回")
	case ports.PublicationDraftAdvanceSuperseded:
		// 载体在读与写之间被别的操作者动过：发布已落定，但载体状态没跟上——上抛让整笔事务回滚，两边一起重来。
		return PublishPublicationDraftResult{}, fmt.Errorf("publish publication draft: 载体在发布过程中被替换，整笔回滚")
	default:
		return PublishPublicationDraftResult{}, fmt.Errorf("publish publication draft: unexpected register outcome %q", outcome)
	}
	return result, nil
}

// publicationOfUnreadable 答发布遇到本构建折不回正文的载体行，判法同 approvalOfUnreadable：内容身份先于状态，`已发布`如实答
// 已发布，其余两格（`待批准`也在内：批准它同样要正文）答`读不回`而不是「还没批准」。
func publicationOfUnreadable(unreadable *domain.UnreadablePublicationDraft, command PublishPublicationDraftCommand) PublishPublicationDraftResult {
	switch {
	case draftChangedSince(unreadable.ContentDigest().String(), unreadable.ShellDigest(), command.ExpectedDigest, command.ExpectedShellDigest):
		return PublishPublicationDraftResult{outcome: PublicationDraftChanged}
	case unreadable.Status() == domain.PublicationDraftPublished:
		return PublishPublicationDraftResult{outcome: PublicationDraftAlreadyPublished}
	default:
		return PublishPublicationDraftResult{outcome: PublicationDraftNotReadable, unreadable: unreadable}
	}
}

// declarationsOfContent 把载体上的正文折成发布用例的声明输入面——publicationContentOf 的反向。首例是信用
// 政策一格，其余各册由各自的子票在此加一分支；两个方向要同笔加。
func declarationsOfContent(content domain.PublicationContent) CommercialDeclarations {
	var declarations CommercialDeclarations
	if content.CreditPolicy != nil {
		body := content.CreditPolicy
		declarations.CreditPolicyBody = &CreditPolicyBodyDeclaration{
			LegalEntity: body.LegalEntity,
			Level:       body.Level,
			ChargeType:  body.ChargeType,
			Limit:       body.Limit,
			Effective:   body.Effective,
		}
	}
	if content.SupplierAgreement != nil {
		body := content.SupplierAgreement
		declarations.SupplierAgreementBody = &SupplierAgreementBodyDeclaration{
			Profile:                 body.Profile,
			Supplier:                body.Supplier,
			LegalEntity:             body.LegalEntity,
			Scope:                   body.Scope,
			PurchasePlan:            body.PurchasePlan,
			Effective:               body.Effective,
			ChargeConditions:        body.ChargeConditions,
			AdditionalPurchasePlans: body.AdditionalPurchasePlans,
			Liability:               body.Liability,
		}
	}
	if content.ServiceProduct != nil {
		// 三格各自可缺：载体上录了哪一格就交哪一格，没录的发布用例不替它补。
		body := content.ServiceProduct
		if body.Name.String() != "" || body.Form != domain.ServiceProductFormInvalid {
			declarations.ServiceProduct = &ServiceProductDeclaration{Name: body.Name, Form: body.Form}
		}
		if body.DeliveryConditions != nil {
			declarations.DeliveryConditions = deliveryConditionDeclarationOf(*body.DeliveryConditions)
		}
	}
	if content.CustomerContract != nil {
		body := content.CustomerContract
		declarations.ContractContent = &ContractContentDeclaration{
			CustomerAccount: body.CustomerAccount, RulePackage: body.RulePackage, Bindings: body.Bindings,
		}
		// 合同级声明缺席就不交这一通道：载体上没说「要不要」，发布用例也不替它说。合同层交付条件同理。
		if body.Control != nil {
			declarations.PreAcceptanceControl = &PreAcceptanceControlInstruction{
				Requirement: body.Control.Requirement,
				Basis:       body.Control.Basis,
			}
		}
		if body.DeliveryConditions != nil {
			declarations.DeliveryConditions = deliveryConditionDeclarationOf(*body.DeliveryConditions)
		}
		// 销售价格约定同理：载体上没有这一层就不交这一通道，发布用例不替它补一份列表。
		if body.SellPriceArrangement != nil {
			declarations.SellPriceArrangement = &SellPriceArrangementDeclaration{
				Sources:          body.SellPriceArrangement.Sources,
				NoSellPriceBasis: body.SellPriceArrangement.NoSellPriceBasis,
			}
		}
	}
	if content.AuthorizationRule != nil {
		// 授权规则的正文是取消授权目录一通道（票 admin-write-faces/17），或授予一通道；行照载体上的原样交给发布用例，
		// 各自的门在那里再过一遍。
		declarations.CancellationAuthority = append([]domain.CancellationAuthorityDeclaration(nil), content.AuthorizationRule.CancellationAuthority...)
		if grant := content.AuthorizationRule.AuthorityGrant; grant != nil {
			declarations.AuthorityGrant = &AuthorityGrantDeclaration{
				Action:      grant.Action,
				LegalEntity: grant.LegalEntity,
				Level:       grant.Level,
				Scope:       grant.Scope,
				Effective:   grant.Effective,
			}
		}
	}
	if content.SettlementPolicy != nil {
		declarations.SettlementPolicyBody = &SettlementPolicyBodyDeclaration{
			Method:        content.SettlementPolicy.Method,
			Applicability: content.SettlementPolicy.Applicability,
		}
	}
	if content.PricePolicy != nil {
		body := content.PricePolicy
		declarations.PricePolicyBody = &PricePolicyBodyDeclaration{
			Direction:     body.Direction,
			PricingPlan:   body.PricingPlan,
			PlanDirection: body.PlanDirection,
			Conversion:    body.Conversion,
			Scope:         body.Scope,
			Effective:     body.Effective,
		}
		// 口径随正文同一份声明交回、由发布用例紧跟正文写进 0022：载体上口径缺席就不交，发布用例不替它补一份。
		if body.Caliber != nil {
			declarations.PricePolicyBody.Caliber = &PricePolicyCaliberDeclaration{
				Tax: body.Caliber.Tax,
				Fx:  body.Caliber.Fx,
			}
		}
	}
	if content.AcceptanceRulePackage != nil {
		// 各声明节缺席就不交那一通道：整节留空 = 该通道未声明（票 admin-write-faces/12），发布用例不替它补一句。
		body := content.AcceptanceRulePackage
		declarations.RulePackageBody = &RulePackageBodyDeclaration{Applicability: body.Applicability, Rules: body.Rules}
		declarations.AsOfPolicies = body.AsOfPolicies
		declarations.FinalRules = body.FinalRules
		declarations.FinalRuleValidity = body.FinalRuleValidity
		if body.AcceptanceContent != nil {
			declarations.AcceptanceContent = &AcceptanceContentDeclaration{
				ApplicableGroups: body.AcceptanceContent.ApplicableGroups,
				ManualReview:     body.AcceptanceContent.ManualReview,
			}
		}
		if body.IntakeQualification != nil {
			declarations.IntakeQualification = &IntakeQualificationDeclaration{
				Sources:        body.IntakeQualification.Sources,
				Qualifications: body.IntakeQualification.Qualifications,
			}
		}
		if body.SourceDataAmendment != nil {
			declarations.SourceDataAmendment = &SourceDataAmendmentDeclaration{
				Closed: body.SourceDataAmendment.Closed,
				Rules:  body.SourceDataAmendment.Rules,
			}
		}
	}
	if content.PreAcceptanceFinancialControlPolicy != nil {
		declarations.PreAcceptanceFinancialControlPolicyBody = &PreAcceptanceFinancialControlPolicyBodyDeclaration{
			JointPass: content.PreAcceptanceFinancialControlPolicy.JointPass,
			Items:     content.PreAcceptanceFinancialControlPolicy.Items,
		}
	}
	if content.CustomerServiceRule != nil {
		// 三张子表照载体上的原样交给发布用例：跨行的门在 NewCustomerServiceRuleVersion 再过一遍，壳与正文的适用一致在
		// declarationWrites 核；载体上没有的那张表交空，发布用例不替它补一行。漏交哪一张，发布用例按声明重算的摘要就少那一段，
		// 与载体录入时的摘要对不上，整版发不出去。
		body := content.CustomerServiceRule
		declarations.CustomerServiceRuleBody = &CustomerServiceRuleBodyDeclaration{
			Applicability: body.Applicability,
			Responsible:   body.Responsible,
			Scope:         body.Scope,
			Deadlines:     body.Deadlines,
			Materials:     body.Materials,
			Compensations: body.Compensations,
		}
	}
	return declarations
}

// deliveryConditionDeclarationOf 是 deliveryConditionBodyOf 的反向：载体上那一节折回发布用例的声明输入，字段一一对应。
func deliveryConditionDeclarationOf(body domain.DeliveryConditionBody) *DeliveryConditionDeclaration {
	return &DeliveryConditionDeclaration{Tightens: body.Tightens, Terms: body.Terms}
}

// draftChangedSince 答载体此刻是不是已经不是调用方看到的那份：内容摘要与壳摘要各自非空才各自比较，空串即不带那一半
// 前置条件（ADR-0314 决定二）。比的两串是载体此刻的摘要，读得回的载体与读不回的行各自交出，口径是同一个。
func draftChangedSince(contentDigest, shellDigest, expectedDigest, expectedShellDigest string) bool {
	if expectedDigest != "" && expectedDigest != contentDigest {
		return true
	}
	return expectedShellDigest != "" && expectedShellDigest != shellDigest
}
