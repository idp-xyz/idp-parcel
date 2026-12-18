package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// 价卡草稿的批准与发布（ADR-0101 决定四至六；票 price-card-import/04）。批准是另一个操作者动作：批准者身份由 Intake 从
// 操作者信封交进命令，门由租户的审批职责规则说。发布 = 把已批准的草稿交给既有的价卡登记用例，答案代数一格不改；
// 受控 CLI 不经草稿，照旧直接登记（ADR-0101 决定五）。

// ApprovePriceCardDraftOutcome 是批准的答复。拒绝按恢复动作分格（ADR-0029）：`未配置`要租户登规则；`需换人批准`与
// `批准者不合格`要换人；`未校验`要先把文件改到读得通再录；`已批准`/`已发布`是草稿已过了这一格；`草稿已变`是两个操作者
// 先后动手，后到的重读再来。
type ApprovePriceCardDraftOutcome uint8

const (
	ApprovePriceCardDraftOutcomeInvalid ApprovePriceCardDraftOutcome = iota
	PriceCardDraftApproved
	PriceCardApprovalDraftNotFound
	PriceCardApprovalNotConfigured
	PriceCardApprovalNeedsAnotherApprover
	PriceCardApprovalApproverNotQualified
	PriceCardApprovalDraftNotValidated
	PriceCardApprovalDraftAlreadyApproved
	PriceCardApprovalDraftAlreadyPublished
	PriceCardApprovalDraftWithdrawn
	PriceCardApprovalDraftChanged
)

func (outcome ApprovePriceCardDraftOutcome) String() string {
	switch outcome {
	case PriceCardDraftApproved:
		return "DRAFT_APPROVED"
	case PriceCardApprovalDraftNotFound:
		return "DRAFT_NOT_FOUND"
	case PriceCardApprovalNotConfigured:
		return "NOT_CONFIGURED"
	case PriceCardApprovalNeedsAnotherApprover:
		return "NEEDS_ANOTHER_APPROVER"
	case PriceCardApprovalApproverNotQualified:
		return "APPROVER_NOT_QUALIFIED"
	case PriceCardApprovalDraftNotValidated:
		return "DRAFT_NOT_VALIDATED"
	case PriceCardApprovalDraftAlreadyApproved:
		return "DRAFT_ALREADY_APPROVED"
	case PriceCardApprovalDraftAlreadyPublished:
		return "DRAFT_ALREADY_PUBLISHED"
	case PriceCardApprovalDraftWithdrawn:
		return "DRAFT_WITHDRAWN"
	case PriceCardApprovalDraftChanged:
		return "DRAFT_CHANGED"
	default:
		return ""
	}
}

// ApprovePriceCardDraftCommand 按（租户，方案版本）指名草稿；批准者是操作者主体（引用 + 授予集）。
type ApprovePriceCardDraftCommand struct {
	// 仅从操作者信封取得，受控命令不带该时间。
	AuthorizedAt time.Time
	Tenant       domain.TenantID
	Plan         domain.VersionReference
	Approver     domain.OperatorSubject
}

// ApprovePriceCardDraftResult 是批准的结果。Draft 是推进后的草稿，只在`已批准`时在场。
// Overlaps 也只在`已批准`时在场：与这张卡同时适用的在册版本。有重叠仍是`已批准`。
type ApprovePriceCardDraftResult struct {
	Outcome  ApprovePriceCardDraftOutcome
	Draft    domain.PriceCardDraft
	HasDraft bool
	Overlaps []domain.PriceCardOverlap
}

type ApprovePriceCardDraftHandler struct {
	drafts   ports.PriceCardDraftProgress
	rules    ports.PriceCardApprovalDutyRuleView
	clock    ports.Clock
	overlaps ports.PriceCardOverlapFinder
}

func NewApprovePriceCardDraftHandler(
	drafts ports.PriceCardDraftProgress,
	rules ports.PriceCardApprovalDutyRuleView,
	clock ports.Clock,
	options ...PriceCardImportOption,
) (*ApprovePriceCardDraftHandler, error) {
	if drafts == nil || rules == nil || clock == nil {
		return nil, errors.New("parcel pricing: price card draft approval needs a draft register, an approval duty rule view and a clock")
	}
	return &ApprovePriceCardDraftHandler{
		drafts: drafts, rules: rules, clock: clock, overlaps: importOptionsOf(options).overlaps,
	}, nil
}

// Handle 读草稿、按它在哪一格先答，只有`已校验`才读审批职责规则、交领域批准门裁、写回。规则未登记即`未配置`、不放行
// （ADR-0101 决定六）——不以任何默认代替。
func (handler *ApprovePriceCardDraftHandler) Handle(ctx context.Context, command ApprovePriceCardDraftCommand) (ApprovePriceCardDraftResult, error) {
	draft, found, err := handler.drafts.LoadPriceCardDraft(ctx, command.Tenant, command.Plan)
	if err != nil {
		return ApprovePriceCardDraftResult{}, fmt.Errorf("approve price card draft: %w", err)
	}
	if !found {
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalDraftNotFound}, nil
	}
	switch draft.Status() {
	case domain.PriceCardDraftStatusDraft:
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalDraftNotValidated}, nil
	case domain.PriceCardDraftStatusApproved:
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalDraftAlreadyApproved}, nil
	case domain.PriceCardDraftStatusPublished:
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalDraftAlreadyPublished}, nil
	case domain.PriceCardDraftStatusWithdrawn:
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalDraftWithdrawn}, nil
	}

	approvedAt := command.AuthorizedAt
	if approvedAt.IsZero() {
		approvedAt = handler.clock.Now()
	}
	rule, configured, err := handler.rules.LoadPriceCardApprovalDutyRule(ctx, command.Tenant, approvedAt)
	if err != nil {
		return ApprovePriceCardDraftResult{}, fmt.Errorf("approve price card draft: %w", err)
	}
	if !configured {
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalNotConfigured}, nil
	}

	approved, err := draft.Approve(command.Approver, rule, approvedAt)
	switch {
	case errors.Is(err, domain.ErrDraftApproverIsSubmitter):
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalNeedsAnotherApprover}, nil
	case errors.Is(err, domain.ErrDraftApproverLacksRequiredGrant):
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalApproverNotQualified}, nil
	case err != nil:
		// 规则不是本租户的、批准者立不住、时钟早于录入：都是装配或调用方的错，不是业务答案。
		return ApprovePriceCardDraftResult{}, fmt.Errorf("approve price card draft: %w", err)
	}

	overlaps, err := overlapsOfDraft(ctx, handler.overlaps, command.Tenant, approved)
	if err != nil {
		return ApprovePriceCardDraftResult{}, fmt.Errorf("approve price card draft: %w", err)
	}

	outcome, err := handler.drafts.AdvancePriceCardDraft(ctx, approved)
	if err != nil {
		return ApprovePriceCardDraftResult{}, fmt.Errorf("approve price card draft: %w", err)
	}
	switch outcome {
	case ports.PriceCardDraftAdvanced:
		return ApprovePriceCardDraftResult{Outcome: PriceCardDraftApproved, Draft: approved, HasDraft: true, Overlaps: overlaps}, nil
	case ports.PriceCardDraftAdvanceNotFound:
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalDraftNotFound}, nil
	case ports.PriceCardDraftAdvanceSuperseded:
		return ApprovePriceCardDraftResult{Outcome: PriceCardApprovalDraftChanged}, nil
	default:
		return ApprovePriceCardDraftResult{}, fmt.Errorf("approve price card draft: unexpected advance outcome %q", outcome)
	}
}

// PublishPriceCardDraftOutcome 是发布的答复。`已发布`说的是登记落定（入册或重放）且草稿已推进；`发布未落定`说的是登记
// 用例答了冲突、规范化不可比、未受理、较新规范化版本未启用或未决之一——草稿留在`已批准`，登记的那一格随结果原样交回，续办照那一格办。
type PublishPriceCardDraftOutcome uint8

const (
	PublishPriceCardDraftOutcomeInvalid PublishPriceCardDraftOutcome = iota
	PriceCardDraftPublished
	PriceCardPublicationDraftNotFound
	PriceCardPublicationDraftNotApproved
	PriceCardPublicationDraftAlreadyPublished
	PriceCardPublicationDraftWithdrawn
	PriceCardPublicationAcceptanceRequired
	PriceCardPublicationCitationRejected
	PriceCardPublicationNotLanded
)

func (outcome PublishPriceCardDraftOutcome) String() string {
	switch outcome {
	case PriceCardDraftPublished:
		return "DRAFT_PUBLISHED"
	case PriceCardPublicationDraftNotFound:
		return "DRAFT_NOT_FOUND"
	case PriceCardPublicationDraftNotApproved:
		return "DRAFT_NOT_APPROVED"
	case PriceCardPublicationDraftAlreadyPublished:
		return "DRAFT_ALREADY_PUBLISHED"
	case PriceCardPublicationDraftWithdrawn:
		return "DRAFT_WITHDRAWN"
	case PriceCardPublicationAcceptanceRequired:
		return "ACCEPTANCE_REQUIRED"
	case PriceCardPublicationCitationRejected:
		return "CITATION_REJECTED"
	case PriceCardPublicationNotLanded:
		return "PUBLICATION_NOT_LANDED"
	default:
		return ""
	}
}

// PublishPriceCardDraftCommand 按（租户，方案版本）指名草稿。没有身份格：批准者已记在草稿上，发布只是把批准过的东西交出去。
type PublishPriceCardDraftCommand struct {
	Tenant domain.TenantID
	Plan   domain.VersionReference
	// Basis 是可缺的不透明依据。空着表示这次发布不带依据。
	Basis string
}

// PublishPriceCardDraftResult 是发布的结果。Registration 是登记用例的答复，只在真交给了它时在场（`已发布`与`发布
// 未落定`两格）；Draft 是推进后的草稿，只在`已发布`时在场。Overlaps 也只在`已发布`时在场，不改登记那一格。
type PublishPriceCardDraftResult struct {
	Outcome         PublishPriceCardDraftOutcome
	Registration    RegisterPriceCardOutcome
	HasRegistration bool
	Draft           domain.PriceCardDraft
	HasDraft        bool
	Overlaps        []domain.PriceCardOverlap
}

// PublishPriceCardDraftHandler 收的是具体的 *RegisterPriceCardHandler 而不是接口：发布 = 交既有登记用例是 ADR-0101
// 决定五的形，接口会让装配点把别的东西接进来而编译仍绿。
type PublishPriceCardDraftHandler struct {
	drafts       ports.PriceCardDraftProgress
	registrar    *RegisterPriceCardHandler
	clock        ports.Clock
	overlaps     ports.PriceCardOverlapFinder
	basis        ports.PublicationBasisReader
	basisRecords ports.PublicationBasisRecord
}

func NewPublishPriceCardDraftHandler(
	drafts ports.PriceCardDraftProgress,
	registrar *RegisterPriceCardHandler,
	clock ports.Clock,
	options ...PriceCardImportOption,
) (*PublishPriceCardDraftHandler, error) {
	if drafts == nil || registrar == nil || clock == nil {
		return nil, errors.New("parcel pricing: price card draft publication needs a draft register, the price card registration and a clock")
	}
	resolved := importOptionsOf(options)
	return &PublishPriceCardDraftHandler{
		drafts: drafts, registrar: registrar, clock: clock, overlaps: resolved.overlaps,
		basis: resolved.basis, basisRecords: resolved.basisRecords,
	}, nil
}

// Handle 只接`已批准`草稿：草稿交出的登记交给登记用例，落定（含重放）即推进草稿为`已发布`，没落定草稿原样留着。调用方
// 把本方法与登记用例的写入包在同一笔事务里——登记落定而草稿没跟上时这里上抛，整笔回滚。
func (handler *PublishPriceCardDraftHandler) Handle(ctx context.Context, command PublishPriceCardDraftCommand) (PublishPriceCardDraftResult, error) {
	draft, found, err := handler.drafts.LoadPriceCardDraft(ctx, command.Tenant, command.Plan)
	if err != nil {
		return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: %w", err)
	}
	if !found {
		return PublishPriceCardDraftResult{Outcome: PriceCardPublicationDraftNotFound}, nil
	}
	switch draft.Status() {
	case domain.PriceCardDraftStatusDraft, domain.PriceCardDraftStatusValidated:
		return PublishPriceCardDraftResult{Outcome: PriceCardPublicationDraftNotApproved}, nil
	case domain.PriceCardDraftStatusPublished:
		return PublishPriceCardDraftResult{Outcome: PriceCardPublicationDraftAlreadyPublished}, nil
	case domain.PriceCardDraftStatusWithdrawn:
		// 已撤下的草稿不能发布，也不交给登记：价卡册里不该出现这一版。
		return PublishPriceCardDraftResult{Outcome: PriceCardPublicationDraftWithdrawn}, nil
	}

	if handler.basis != nil {
		content, hasContent := draft.Content()
		if !hasContent {
			return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: approved draft has no content")
		}
		standing, judgeErr := handler.basis.JudgePublicationBasis(ctx, ports.PublicationBasisQuery{
			Tenant: command.Tenant, PlanID: command.Plan.ID(), PlanVersion: command.Plan.Version(),
			ContentDigest: content.Plan.ContentDigest(), Basis: command.Basis,
		})
		if judgeErr != nil {
			return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: %w", judgeErr)
		}
		switch standing {
		case ports.PublicationBasisAllow:
		case ports.PublicationBasisAcceptanceRequired:
			return PublishPriceCardDraftResult{Outcome: PriceCardPublicationAcceptanceRequired}, nil
		case ports.PublicationBasisCitationRejected:
			return PublishPriceCardDraftResult{Outcome: PriceCardPublicationCitationRejected}, nil
		default:
			return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: basis standing %s", standing)
		}
	}

	registration, err := draft.Registration()
	if err != nil {
		return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: %w", err)
	}
	registered, err := handler.registrar.Handle(ctx, RegisterPriceCardCommand{Registration: registration})
	result := PublishPriceCardDraftResult{Registration: registered, HasRegistration: true}
	if err != nil {
		result.Outcome = PriceCardPublicationNotLanded
		return result, fmt.Errorf("publish price card draft: %w", err)
	}
	switch registered {
	case PriceCardRecorded, PriceCardAlreadyOnRegister:
	default:
		result.Outcome = PriceCardPublicationNotLanded
		return result, nil
	}
	if command.Basis != "" {
		if handler.basisRecords == nil {
			return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: basis was accepted but there is nowhere to record it")
		}
		if err := handler.basisRecords.SavePublicationBasis(ctx, command.Tenant, command.Plan.ID(), command.Plan.Version(), command.Basis); err != nil {
			return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: %w", err)
		}
	}

	overlaps, err := overlapsOfDraft(ctx, handler.overlaps, command.Tenant, draft)
	if err != nil {
		// 登记已经写进这一笔调用；调用方把本方法包在事务里，这里上抛让整笔回滚。重叠没问成就没有「已发布」可交。
		return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: %w", err)
	}

	published, err := draft.MarkPublished(handler.clock.Now())
	if err != nil {
		return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: %w", err)
	}
	outcome, err := handler.drafts.AdvancePriceCardDraft(ctx, published)
	if err != nil {
		return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: %w", err)
	}
	if outcome != ports.PriceCardDraftAdvanced {
		// 读时在、写时不在或已被别人动过：登记已写、草稿没跟上，上抛让整笔回滚、两边一起重来。
		return PublishPriceCardDraftResult{}, fmt.Errorf("publish price card draft: the draft could not follow the landed registration (%s)", outcome)
	}
	result.Outcome, result.Draft, result.HasDraft, result.Overlaps = PriceCardDraftPublished, published, true, overlaps
	return result, nil
}

// overlapsOfDraft 用草稿上那张已通过构造门的卡去问。没有内容就没有可比较的适用期，交回空，不当成故障。
func overlapsOfDraft(ctx context.Context, finder ports.PriceCardOverlapFinder, tenant domain.TenantID, draft domain.PriceCardDraft) ([]domain.PriceCardOverlap, error) {
	content, ok := draft.Content()
	if !ok {
		return nil, nil
	}
	return overlapsOnPlan(ctx, finder, tenant, content.Plan)
}
