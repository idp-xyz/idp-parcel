package visibilityhttp

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件是索赔受理之后由人办的各口（UC-VE-007）：客服代登记与代撤回、按规则核资格、裁定、批准延期、责任认定、复核，以及材料收讫
// 与撤销。全在「运营决定」能力面上，五种决定分开授予；租户与办的人只取认证结果。

const (
	OperatorDecisionClaimRecordOnBehalf       OperatorDecision = "CLAIM_RECORD_ON_BEHALF"
	OperatorDecisionClaimEligibilityScreening OperatorDecision = "CLAIM_ELIGIBILITY_SCREENING"
	OperatorDecisionClaimEligibilityRuling    OperatorDecision = "CLAIM_ELIGIBILITY_RULING"
	OperatorDecisionClaimLiabilityConclusion  OperatorDecision = "CLAIM_LIABILITY_CONCLUSION"
	OperatorDecisionClaimLiabilityReview      OperatorDecision = "CLAIM_LIABILITY_REVIEW"
)

// ClaimHandlingDesk 是各口转交的编排，装配处按步各套一层事务（application.HandleClaimHandler 与 application.ClaimEntryHandler）。
type ClaimHandlingDesk interface {
	RecordOnBehalf(ctx context.Context, command application.RecordClaimOnBehalfCommand) (application.HandleClaimResult, error)
	ScreenClaim(ctx context.Context, command application.ScreenClaimCommand) (application.HandleClaimResult, error)
	RuleClaim(ctx context.Context, command application.RuleClaimCommand) (application.HandleClaimResult, error)
	ExtendClaimSupplement(ctx context.Context, command application.ExtendClaimSupplementCommand) (application.HandleClaimResult, error)
	ConcludeClaim(ctx context.Context, command application.ConcludeClaimCommand) (application.HandleClaimResult, error)
	ReviewClaim(ctx context.Context, command application.ReviewClaimCommand) (application.HandleClaimResult, error)
	WithdrawClaim(ctx context.Context, command application.WithdrawClaimCommand) (application.HandleClaimResult, error)
}

// ClaimHandlingIntake 把各口的请求译成命令，生产实现是 OperatorDecisionIntake。
type ClaimHandlingIntake interface {
	IntakeClaimRecordOnBehalf(ctx context.Context, request *http.Request) (application.RecordClaimOnBehalfCommand, error)
	IntakeClaimScreening(ctx context.Context, request *http.Request) (application.ScreenClaimCommand, error)
	IntakeClaimRuling(ctx context.Context, request *http.Request) (application.RuleClaimCommand, error)
	IntakeClaimSupplementExtension(ctx context.Context, request *http.Request) (application.ExtendClaimSupplementCommand, error)
	IntakeClaimConclusion(ctx context.Context, request *http.Request) (application.ConcludeClaimCommand, error)
	IntakeClaimReview(ctx context.Context, request *http.Request) (application.ReviewClaimCommand, error)
	IntakeClaimWithdrawal(ctx context.Context, request *http.Request) (application.WithdrawClaimCommand, error)
}

var (
	_ ClaimHandlingIntake               = (*OperatorDecisionIntake)(nil)
	_ MaterialReceiptRegistrationIntake = (*OperatorDecisionIntake)(nil)
	_ MaterialReceiptRevocationIntake   = (*OperatorDecisionIntake)(nil)
)

// claimDecisionPayload 是各口载荷共有的那两格；批次与项都是系统里已有的标识，由页面照行带出，不由人填。
type claimDecisionPayload struct {
	Batch string `json:"batch"`
	Item  string `json:"item"`
}

func (payload claimDecisionPayload) reference() (domain.ClaimReference, error) {
	batch, err := domain.NewClaimBatchReference(payload.Batch)
	if err != nil {
		return domain.ClaimReference{}, fmt.Errorf("%w: batch: %v", ErrMalformedRequest, err)
	}
	item, err := domain.NewClaimItemID(payload.Item)
	if err != nil {
		return domain.ClaimReference{}, fmt.Errorf("%w: item: %v", ErrMalformedRequest, err)
	}
	return domain.ClaimReference{Batch: batch, Item: item}, nil
}

// claimDecision 是各口共用的前半段：按本口的决定种类认证，再读封闭载荷。先认证后读载荷：没有授予的调用方看不到载荷校验的结果。
func claimDecision(
	ctx context.Context,
	intake *OperatorDecisionIntake,
	request *http.Request,
	decision OperatorDecision,
	payload any,
) (OperatorIdentity, error) {
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), decision)
	if err != nil {
		return OperatorIdentity{}, err
	}
	return operator, decodeClosedDecision(request.Body, payload)
}

// optionalInstant 读一格可缺的时刻；空即没给。
func optionalInstant(raw, field string) (time.Time, error) {
	if raw == "" {
		return time.Time{}, nil
	}
	return requiredInstant(raw, field)
}

func requiredInstant(raw, field string) (time.Time, error) {
	instant, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}, fmt.Errorf("%w: %s: %v", ErrMalformedRequest, field, err)
	}
	return instant.UTC(), nil
}

// ClaimRecordOnBehalfPayload 没有客户一格：客户由包裹查出来。entryId 由页面为这一次登记生成，重发同一份答原项。
type ClaimRecordOnBehalfPayload struct {
	EntryID     string `json:"entryId"`
	Parcel      string `json:"parcel"`
	Contract    string `json:"contract"`
	Kind        string `json:"kind"`
	Applicant   string `json:"applicant"`
	SubmittedAt string `json:"submittedAt"`
	Original    string `json:"original"`
}

func (intake *OperatorDecisionIntake) IntakeClaimRecordOnBehalf(ctx context.Context, request *http.Request) (application.RecordClaimOnBehalfCommand, error) {
	none := application.RecordClaimOnBehalfCommand{}
	var payload ClaimRecordOnBehalfPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimRecordOnBehalf, &payload)
	if err != nil {
		return none, err
	}
	command := application.RecordClaimOnBehalfCommand{
		TenantID: operator.Tenant, Original: payload.Original, Operator: operator.Operator, Customers: operator.Customers,
	}
	if command.Entry, err = domain.NewClaimItemID(payload.EntryID); err != nil {
		return none, fmt.Errorf("%w: entryId: %v", ErrMalformedRequest, err)
	}
	if command.Parcel, err = domain.NewTrackedParcelReference(payload.Parcel); err != nil {
		return none, fmt.Errorf("%w: parcel: %v", ErrMalformedRequest, err)
	}
	if command.Contract, err = domain.NewContractScopeReference(payload.Contract); err != nil {
		return none, fmt.Errorf("%w: contract: %v", ErrMalformedRequest, err)
	}
	if command.Kind, err = domain.NewClaimKindReference(payload.Kind); err != nil {
		return none, fmt.Errorf("%w: kind: %v", ErrMalformedRequest, err)
	}
	if command.Applicant, err = domain.NewApplicantReference(payload.Applicant); err != nil {
		return none, fmt.Errorf("%w: applicant: %v", ErrMalformedRequest, err)
	}
	if command.SubmittedAt, err = requiredInstant(payload.SubmittedAt, "submittedAt"); err != nil {
		return none, err
	}
	return command, nil
}

// ClaimScreeningPayload 的 supplementBy 只在材料不齐、而适用规则算不出补充期限时用。
type ClaimScreeningPayload struct {
	claimDecisionPayload
	SupplementBy string `json:"supplementBy"`
}

func (intake *OperatorDecisionIntake) IntakeClaimScreening(ctx context.Context, request *http.Request) (application.ScreenClaimCommand, error) {
	var payload ClaimScreeningPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimEligibilityScreening, &payload)
	if err != nil {
		return application.ScreenClaimCommand{}, err
	}
	claim, err := payload.reference()
	if err != nil {
		return application.ScreenClaimCommand{}, err
	}
	supplementBy, err := optionalInstant(payload.SupplementBy, "supplementBy")
	if err != nil {
		return application.ScreenClaimCommand{}, err
	}
	return application.ScreenClaimCommand{
		TenantID: operator.Tenant, Batch: claim.Batch, Item: claim.Item, SupplementBy: supplementBy, Operator: operator.Operator,
	}, nil
}

// ClaimRulingPayload 的 ruling 取 domain.ClaimRuling 的词。
type ClaimRulingPayload struct {
	claimDecisionPayload
	Ruling string `json:"ruling"`
	Reason string `json:"reason"`
}

func (intake *OperatorDecisionIntake) IntakeClaimRuling(ctx context.Context, request *http.Request) (application.RuleClaimCommand, error) {
	var payload ClaimRulingPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimEligibilityRuling, &payload)
	if err != nil {
		return application.RuleClaimCommand{}, err
	}
	claim, err := payload.reference()
	if err != nil {
		return application.RuleClaimCommand{}, err
	}
	ruling, known := domain.ParseClaimRuling(payload.Ruling)
	if !known {
		return application.RuleClaimCommand{}, fmt.Errorf("%w: ruling %q", ErrMalformedRequest, payload.Ruling)
	}
	return application.RuleClaimCommand{
		TenantID: operator.Tenant, Batch: claim.Batch, Item: claim.Item, Ruling: ruling, Reason: payload.Reason, Operator: operator.Operator,
	}, nil
}

type ClaimSupplementExtensionPayload struct {
	claimDecisionPayload
	Deadline string `json:"deadline"`
	Reason   string `json:"reason"`
}

func (intake *OperatorDecisionIntake) IntakeClaimSupplementExtension(ctx context.Context, request *http.Request) (application.ExtendClaimSupplementCommand, error) {
	var payload ClaimSupplementExtensionPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimEligibilityRuling, &payload)
	if err != nil {
		return application.ExtendClaimSupplementCommand{}, err
	}
	claim, err := payload.reference()
	if err != nil {
		return application.ExtendClaimSupplementCommand{}, err
	}
	deadline, err := requiredInstant(payload.Deadline, "deadline")
	if err != nil {
		return application.ExtendClaimSupplementCommand{}, err
	}
	return application.ExtendClaimSupplementCommand{
		TenantID: operator.Tenant, Batch: claim.Batch, Item: claim.Item, Deadline: deadline, Reason: payload.Reason, Operator: operator.Operator,
	}, nil
}

// ClaimConclusionPayload 的 reviewBy 只在适用规则算不出结论复核期限时用。
type ClaimConclusionPayload struct {
	claimDecisionPayload
	Conclusion string `json:"conclusion"`
	Basis      string `json:"basis"`
	ReviewBy   string `json:"reviewBy"`
}

func (intake *OperatorDecisionIntake) IntakeClaimConclusion(ctx context.Context, request *http.Request) (application.ConcludeClaimCommand, error) {
	var payload ClaimConclusionPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimLiabilityConclusion, &payload)
	if err != nil {
		return application.ConcludeClaimCommand{}, err
	}
	claim, err := payload.reference()
	if err != nil {
		return application.ConcludeClaimCommand{}, err
	}
	conclusion, err := liabilityConclusionOf(payload.Conclusion)
	if err != nil {
		return application.ConcludeClaimCommand{}, err
	}
	reviewBy, err := optionalInstant(payload.ReviewBy, "reviewBy")
	if err != nil {
		return application.ConcludeClaimCommand{}, err
	}
	return application.ConcludeClaimCommand{
		TenantID: operator.Tenant, Batch: claim.Batch, Item: claim.Item,
		Conclusion: conclusion, Basis: payload.Basis, ReviewBy: reviewBy, Operator: operator.Operator,
	}, nil
}

// ClaimReviewPayload 的 conclusion 可以与原结论相同：复核后维持。
type ClaimReviewPayload struct {
	claimDecisionPayload
	Conclusion string `json:"conclusion"`
	Basis      string `json:"basis"`
}

func (intake *OperatorDecisionIntake) IntakeClaimReview(ctx context.Context, request *http.Request) (application.ReviewClaimCommand, error) {
	var payload ClaimReviewPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimLiabilityReview, &payload)
	if err != nil {
		return application.ReviewClaimCommand{}, err
	}
	claim, err := payload.reference()
	if err != nil {
		return application.ReviewClaimCommand{}, err
	}
	conclusion, err := liabilityConclusionOf(payload.Conclusion)
	if err != nil {
		return application.ReviewClaimCommand{}, err
	}
	return application.ReviewClaimCommand{
		TenantID: operator.Tenant, Batch: claim.Batch, Item: claim.Item,
		Conclusion: conclusion, Basis: payload.Basis, Operator: operator.Operator,
	}, nil
}

func liabilityConclusionOf(raw string) (domain.LiabilityConclusion, error) {
	conclusion, known := domain.ParseLiabilityConclusion(raw)
	if !known {
		return conclusion, fmt.Errorf("%w: conclusion %q", ErrMalformedRequest, raw)
	}
	return conclusion, nil
}

type ClaimWithdrawalPayload struct {
	claimDecisionPayload
	Original string `json:"original"`
}

func (intake *OperatorDecisionIntake) IntakeClaimWithdrawal(ctx context.Context, request *http.Request) (application.WithdrawClaimCommand, error) {
	var payload ClaimWithdrawalPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimRecordOnBehalf, &payload)
	if err != nil {
		return application.WithdrawClaimCommand{}, err
	}
	claim, err := payload.reference()
	if err != nil {
		return application.WithdrawClaimCommand{}, err
	}
	return application.WithdrawClaimCommand{
		TenantID: operator.Tenant, Batch: claim.Batch, Item: claim.Item,
		Original: payload.Original, Operator: operator.Operator, Customers: operator.Customers,
	}, nil
}

// MaterialReceiptPayload 没有经手人一格：谁登录着办的就是谁，不收自报。
type MaterialReceiptPayload struct {
	claimDecisionPayload
	Material   string `json:"material"`
	ReceivedAt string `json:"receivedAt"`
}

func (payload MaterialReceiptPayload) parse() (domain.ClaimReference, domain.MaterialRequirementReference, time.Time, error) {
	var material domain.MaterialRequirementReference
	claim, err := payload.reference()
	if err != nil {
		return claim, material, time.Time{}, err
	}
	if material, err = domain.NewMaterialRequirementReference(payload.Material); err != nil {
		return claim, material, time.Time{}, fmt.Errorf("%w: material: %v", ErrMalformedRequest, err)
	}
	receivedAt, err := requiredInstant(payload.ReceivedAt, "receivedAt")
	return claim, material, receivedAt, err
}

func (intake *OperatorDecisionIntake) IntakeMaterialReceiptRegistration(ctx context.Context, request *http.Request) (application.RegisterMaterialReceiptCommand, error) {
	none := application.RegisterMaterialReceiptCommand{}
	var payload MaterialReceiptPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimEligibilityScreening, &payload)
	if err != nil {
		return none, err
	}
	claim, material, receivedAt, err := payload.parse()
	if err != nil {
		return none, err
	}
	return application.RegisterMaterialReceiptCommand{
		TenantID: operator.Tenant, Batch: claim.Batch, Item: claim.Item,
		Material: material, ReceivedAt: receivedAt, ReceivedBy: operator.Operator,
	}, nil
}

// MaterialReceiptRevocationPayload 在收讫那几格之外带撤销的时刻；撤销的人同样取认证结果。
type MaterialReceiptRevocationPayload struct {
	MaterialReceiptPayload
	RevokedAt string `json:"revokedAt"`
}

func (intake *OperatorDecisionIntake) IntakeMaterialReceiptRevocation(ctx context.Context, request *http.Request) (application.RevokeMaterialReceiptCommand, error) {
	none := application.RevokeMaterialReceiptCommand{}
	var payload MaterialReceiptRevocationPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionClaimEligibilityScreening, &payload)
	if err != nil {
		return none, err
	}
	claim, material, receivedAt, err := payload.parse()
	if err != nil {
		return none, err
	}
	revokedAt, err := requiredInstant(payload.RevokedAt, "revokedAt")
	if err != nil {
		return none, err
	}
	return application.RevokeMaterialReceiptCommand{
		TenantID: operator.Tenant, Batch: claim.Batch, Item: claim.Item,
		Material: material, ReceivedAt: receivedAt, RevokedBy: operator.Operator, RevokedAt: revokedAt,
	}, nil
}

// claimDecisionResponse 是各口的封闭响应形状。reason 在未决时说停在哪，在未受理时说为什么；screening 只在记下裁定时在场，是照这次
// 裁定当场重核得到的。handoffPending 说结论已落、交给结算的那一份没发出；再下一次结论会补交，原结论不变。
type claimDecisionResponse struct {
	Outcome        string                  `json:"outcome"`
	Reason         string                  `json:"reason,omitempty"`
	Batch          string                  `json:"batch,omitempty"`
	Item           string                  `json:"item,omitempty"`
	DocumentNumber string                  `json:"documentNumber,omitempty"`
	Screen         string                  `json:"screen,omitempty"`
	Screening      *claimScreeningResponse `json:"screening,omitempty"`
	HandoffPending bool                    `json:"handoffPending,omitempty"`
}

type claimScreeningResponse struct {
	Outcome string `json:"outcome"`
	Reason  string `json:"reason,omitempty"`
	Screen  string `json:"screen,omitempty"`
}

func claimDecisionReason(result application.HandleClaimResult) string {
	switch result.Outcome() {
	case application.HandleClaimUndecided:
		return result.UndecidedReason().String()
	case application.HandleClaimNotAccepted:
		return result.NotAcceptedReason().String()
	default:
		return ""
	}
}

func claimScreenOf(result application.HandleClaimResult) string {
	if claim, present := result.Claim(); present {
		if screen, screened := claim.Screen(); screened {
			return screen.String()
		}
	}
	return ""
}

func NewRecordClaimOnBehalfEndpoint(intake ClaimHandlingIntake, desk ClaimHandlingDesk) http.Handler {
	return newClaimDecisionEndpoint(intake.IntakeClaimRecordOnBehalf, desk.RecordOnBehalf)
}

func NewScreenClaimEndpoint(intake ClaimHandlingIntake, desk ClaimHandlingDesk) http.Handler {
	return newClaimDecisionEndpoint(intake.IntakeClaimScreening, desk.ScreenClaim)
}

func NewRuleClaimEndpoint(intake ClaimHandlingIntake, desk ClaimHandlingDesk) http.Handler {
	return newClaimDecisionEndpoint(intake.IntakeClaimRuling, desk.RuleClaim)
}

func NewExtendClaimSupplementEndpoint(intake ClaimHandlingIntake, desk ClaimHandlingDesk) http.Handler {
	return newClaimDecisionEndpoint(intake.IntakeClaimSupplementExtension, desk.ExtendClaimSupplement)
}

func NewConcludeClaimEndpoint(intake ClaimHandlingIntake, desk ClaimHandlingDesk) http.Handler {
	return newClaimDecisionEndpoint(intake.IntakeClaimConclusion, desk.ConcludeClaim)
}

func NewReviewClaimEndpoint(intake ClaimHandlingIntake, desk ClaimHandlingDesk) http.Handler {
	return newClaimDecisionEndpoint(intake.IntakeClaimReview, desk.ReviewClaim)
}

func NewWithdrawClaimEndpoint(intake ClaimHandlingIntake, desk ClaimHandlingDesk) http.Handler {
	return newClaimDecisionEndpoint(intake.IntakeClaimWithdrawal, desk.WithdrawClaim)
}

func newClaimDecisionEndpoint[Command any](
	intake func(context.Context, *http.Request) (Command, error),
	handle func(context.Context, Command) (application.HandleClaimResult, error),
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake(request.Context(), request)
		if err != nil {
			writeCaseDecisionIntakeProblem(response, err)
			return
		}
		result, err := handle(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeClaimDecision(response, result)
	})
}

// writeClaimDecision 逐名转写。真往前走了一步的答 201；已有结果、未受理、裁定不适用、被别人先改过是 200 的业务答案。未决里只有
// 索赔库读写不动是没形成答案，答 5xx；其余未决说得出停在哪一步、该补什么，照业务答案交出去。
func writeClaimDecision(response http.ResponseWriter, result application.HandleClaimResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	if result.Outcome() == application.HandleClaimUndecided && result.UndecidedReason() == application.ClaimStoreUnavailable {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	body := claimDecisionResponse{
		Outcome:        outcome,
		Reason:         claimDecisionReason(result),
		Screen:         claimScreenOf(result),
		HandoffPending: result.HandoffReference() != "",
	}
	if claim, present := result.Claim(); present {
		body.Batch, body.Item = claim.Batch().String(), claim.ID().String()
		body.DocumentNumber, _ = claim.DocumentNumber().Number()
	}
	if screening, present := result.Screening(); present {
		body.Screening = &claimScreeningResponse{
			Outcome: screening.Outcome().String(), Reason: claimDecisionReason(screening), Screen: claimScreenOf(screening),
		}
	}
	status := http.StatusOK
	switch result.Outcome() {
	case application.ClaimReceived, application.ClaimScreened, application.ClaimAwaitingSupplement, application.ClaimRulingRecorded,
		application.ClaimSupplementExtended, application.ClaimConcluded, application.ClaimReviewed, application.ClaimConclusionUpheld,
		application.ClaimWithdrawn:
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}
