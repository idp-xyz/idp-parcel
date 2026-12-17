package visibilityhttp

import (
	"context"
	"fmt"
	"net/http"
	"strconv"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件是向供应商（或别的责任方）追偿的各口：立项、期限、提出、对方答复与结束。前四步是一种决定，结束是另一种：日常去追的人不因此
// 能放弃一笔该追的钱。租户与办的人只取认证结果。

const (
	OperatorDecisionRecoveryHandling OperatorDecision = "RECOVERY_HANDLING"
	OperatorDecisionRecoveryClosure  OperatorDecision = "RECOVERY_CLOSURE"
)

// RecoveryDesk 是各口转交的编排，装配处按步各套一层事务。
type RecoveryDesk interface {
	Open(ctx context.Context, command application.OpenRecoveryCommand) (application.RecoveryResult, error)
	SetDeadline(ctx context.Context, command application.SetRecoveryDeadlineCommand) (application.RecoveryResult, error)
	RecordAction(ctx context.Context, command application.RecordRecoveryActionCommand) (application.RecoveryResult, error)
	RecordResponse(ctx context.Context, command application.RecordRecoveryResponseCommand) (application.RecoveryResult, error)
	Close(ctx context.Context, command application.CloseRecoveryCommand) (application.RecoveryResult, error)
}

// RecoveryIntake 把各口的请求译成命令，生产实现是 OperatorDecisionIntake。
type RecoveryIntake interface {
	IntakeRecoveryOpening(ctx context.Context, request *http.Request) (application.OpenRecoveryCommand, error)
	IntakeRecoveryDeadline(ctx context.Context, request *http.Request) (application.SetRecoveryDeadlineCommand, error)
	IntakeRecoveryAction(ctx context.Context, request *http.Request) (application.RecordRecoveryActionCommand, error)
	IntakeRecoveryResponse(ctx context.Context, request *http.Request) (application.RecordRecoveryResponseCommand, error)
	IntakeRecoveryClosure(ctx context.Context, request *http.Request) (application.CloseRecoveryCommand, error)
}

var _ RecoveryIntake = (*OperatorDecisionIntake)(nil)

// RecoveryOpeningPayload 立一项。agreement 在场即凭供应商协议追，责任法人由那一版协议的成本给出；不在场即由 grounds 说明凭什么追、
// legalEntity 说明归哪个主体。claim 与 case 说从哪里来，都可以没有。
type RecoveryOpeningPayload struct {
	Parcel       string                    `json:"parcel"`
	Kind         string                    `json:"kind"`
	Counterparty string                    `json:"counterparty"`
	Agreement    string                    `json:"agreement"`
	LegalEntity  string                    `json:"legalEntity"`
	Grounds      string                    `json:"grounds"`
	Deadlines    []RecoveryEnteredDeadline `json:"deadlines"`
	ClaimBatch   string                    `json:"claimBatch"`
	ClaimItem    string                    `json:"claimItem"`
	Case         string                    `json:"case"`
}

type RecoveryEnteredDeadline struct {
	Kind  string `json:"kind"`
	At    string `json:"at"`
	MetBy string `json:"metBy"`
	Basis string `json:"basis"`
}

func (intake *OperatorDecisionIntake) IntakeRecoveryOpening(ctx context.Context, request *http.Request) (application.OpenRecoveryCommand, error) {
	none := application.OpenRecoveryCommand{}
	var payload RecoveryOpeningPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionRecoveryHandling, &payload)
	if err != nil {
		return none, err
	}
	command := application.OpenRecoveryCommand{TenantID: operator.Tenant, Grounds: payload.Grounds, Operator: operator.Operator}
	if command.Parcel, err = domain.NewTrackedParcelReference(payload.Parcel); err != nil {
		return none, fmt.Errorf("%w: parcel: %v", ErrMalformedRequest, err)
	}
	if command.Kind, err = domain.NewClaimKindReference(payload.Kind); err != nil {
		return none, fmt.Errorf("%w: kind: %v", ErrMalformedRequest, err)
	}
	if command.Counterparty, err = domain.NewCounterpartyReference(payload.Counterparty); err != nil {
		return none, fmt.Errorf("%w: counterparty: %v", ErrMalformedRequest, err)
	}
	if payload.Agreement != "" {
		if command.Agreement, err = domain.NewLiabilityBasisReference(payload.Agreement); err != nil {
			return none, fmt.Errorf("%w: agreement: %v", ErrMalformedRequest, err)
		}
	}
	if payload.LegalEntity != "" {
		if command.LegalEntity, err = domain.NewLegalEntityReference(payload.LegalEntity); err != nil {
			return none, fmt.Errorf("%w: legalEntity: %v", ErrMalformedRequest, err)
		}
	}
	if payload.Case != "" {
		if command.Case, err = domain.NewCaseID(payload.Case); err != nil {
			return none, fmt.Errorf("%w: case: %v", ErrMalformedRequest, err)
		}
	}
	if payload.ClaimBatch != "" || payload.ClaimItem != "" {
		if command.Claim, err = (claimDecisionPayload{Batch: payload.ClaimBatch, Item: payload.ClaimItem}).reference(); err != nil {
			return none, err
		}
	}
	for _, entered := range payload.Deadlines {
		deadline := application.EnteredDeadline{Basis: entered.Basis}
		if deadline.Kind, deadline.MetBy, err = recoveryDeadlineWords(entered.Kind, entered.MetBy); err != nil {
			return none, err
		}
		if deadline.At, err = requiredInstant(entered.At, "deadlines.at"); err != nil {
			return none, err
		}
		command.Deadlines = append(command.Deadlines, deadline)
	}
	return command, nil
}

func recoveryDeadlineWords(kindWord, metByWord string) (domain.RecoveryStepKind, domain.RecoveryReceipt, error) {
	kind, known := domain.ParseRecoveryStepKind(kindWord)
	if !known {
		return kind, domain.RecoveryReceiptInvalid, fmt.Errorf("%w: kind %q", ErrMalformedRequest, kindWord)
	}
	metBy, known := domain.ParseRecoveryReceipt(metByWord)
	if !known {
		return kind, metBy, fmt.Errorf("%w: metBy %q", ErrMalformedRequest, metByWord)
	}
	return kind, metBy, nil
}

// recoveryStepPayload 是往下办一步各口共有的两格：哪一项，页面打开时它记到第几笔。
type recoveryStepPayload struct {
	Matter   string `json:"matter"`
	Revision int    `json:"revision"`
}

func (payload recoveryStepPayload) step(operator OperatorIdentity) (application.RecoveryStep, error) {
	matter, err := domain.NewRecoveryMatterID(payload.Matter)
	if err != nil {
		return application.RecoveryStep{}, fmt.Errorf("%w: matter: %v", ErrMalformedRequest, err)
	}
	return application.RecoveryStep{TenantID: operator.Tenant, Matter: matter, Revision: payload.Revision, Operator: operator.Operator}, nil
}

// RecoveryDeadlinePayload 加一个期限版本。source 为 AGREEMENT 时只看 kind，其余由服务端照协议重算；EXTENDED 的 basis 写对方的确认，
// 做到哪一步算数沿用原期限，metBy 不看。
type RecoveryDeadlinePayload struct {
	recoveryStepPayload
	Kind   string `json:"kind"`
	Source string `json:"source"`
	At     string `json:"at"`
	MetBy  string `json:"metBy"`
	Basis  string `json:"basis"`
}

func (intake *OperatorDecisionIntake) IntakeRecoveryDeadline(ctx context.Context, request *http.Request) (application.SetRecoveryDeadlineCommand, error) {
	none := application.SetRecoveryDeadlineCommand{}
	var payload RecoveryDeadlinePayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionRecoveryHandling, &payload)
	if err != nil {
		return none, err
	}
	command := application.SetRecoveryDeadlineCommand{Basis: payload.Basis}
	if command.RecoveryStep, err = payload.step(operator); err != nil {
		return none, err
	}
	var known bool
	if command.Source, known = domain.ParseRecoveryDeadlineSource(payload.Source); !known {
		return none, fmt.Errorf("%w: source %q", ErrMalformedRequest, payload.Source)
	}
	if command.Kind, known = domain.ParseRecoveryStepKind(payload.Kind); !known {
		return none, fmt.Errorf("%w: kind %q", ErrMalformedRequest, payload.Kind)
	}
	if command.Source == domain.RecoveryDeadlineEntered {
		if command.MetBy, known = domain.ParseRecoveryReceipt(payload.MetBy); !known {
			return none, fmt.Errorf("%w: metBy %q", ErrMalformedRequest, payload.MetBy)
		}
	}
	if command.Source != domain.RecoveryDeadlineFromAgreement {
		if command.At, err = requiredInstant(payload.At, "at"); err != nil {
			return none, err
		}
	}
	return command, nil
}

// RecoveryActionPayload 记通知或索赔的一步。attempt 只在接着某一次往下记时用；新提出的由服务端编次。
type RecoveryActionPayload struct {
	recoveryStepPayload
	Kind       string `json:"kind"`
	Milestone  string `json:"milestone"`
	Attempt    int    `json:"attempt"`
	Channel    string `json:"channel"`
	Reference  string `json:"reference"`
	Content    string `json:"content"`
	OccurredAt string `json:"occurredAt"`
}

func (intake *OperatorDecisionIntake) IntakeRecoveryAction(ctx context.Context, request *http.Request) (application.RecordRecoveryActionCommand, error) {
	none := application.RecordRecoveryActionCommand{}
	var payload RecoveryActionPayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionRecoveryHandling, &payload)
	if err != nil {
		return none, err
	}
	command := application.RecordRecoveryActionCommand{
		Attempt: payload.Attempt, Channel: payload.Channel, Reference: payload.Reference, Content: payload.Content,
	}
	if command.RecoveryStep, err = payload.step(operator); err != nil {
		return none, err
	}
	var known bool
	if command.Kind, known = domain.ParseRecoveryStepKind(payload.Kind); !known {
		return none, fmt.Errorf("%w: kind %q", ErrMalformedRequest, payload.Kind)
	}
	if command.Milestone, known = domain.ParseRecoveryMilestone(payload.Milestone); !known {
		return none, fmt.Errorf("%w: milestone %q", ErrMalformedRequest, payload.Milestone)
	}
	if command.OccurredAt, err = requiredInstant(payload.OccurredAt, "occurredAt"); err != nil {
		return none, err
	}
	return command, nil
}

// RecoveryResponsePayload 记对方一次答复。acceptedMinor 只在部分认可时给，是应追偿金额那个币种的最小单位整数串；全部认可由服务端取
// 应追偿金额。
type RecoveryResponsePayload struct {
	recoveryStepPayload
	Answer        string `json:"answer"`
	Reference     string `json:"reference"`
	Note          string `json:"note"`
	AcceptedMinor string `json:"acceptedMinor"`
	ReplyBy       string `json:"replyBy"`
	RespondedAt   string `json:"respondedAt"`
}

func (intake *OperatorDecisionIntake) IntakeRecoveryResponse(ctx context.Context, request *http.Request) (application.RecordRecoveryResponseCommand, error) {
	none := application.RecordRecoveryResponseCommand{}
	var payload RecoveryResponsePayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionRecoveryHandling, &payload)
	if err != nil {
		return none, err
	}
	command := application.RecordRecoveryResponseCommand{Reference: payload.Reference, Note: payload.Note}
	if command.RecoveryStep, err = payload.step(operator); err != nil {
		return none, err
	}
	var known bool
	if command.Answer, known = domain.ParseRecoveryAnswer(payload.Answer); !known {
		return none, fmt.Errorf("%w: answer %q", ErrMalformedRequest, payload.Answer)
	}
	if payload.AcceptedMinor != "" {
		if command.AcceptedMinor, err = strconv.ParseInt(payload.AcceptedMinor, 10, 64); err != nil {
			return none, fmt.Errorf("%w: acceptedMinor: %v", ErrMalformedRequest, err)
		}
	}
	if command.ReplyBy, err = optionalInstant(payload.ReplyBy, "replyBy"); err != nil {
		return none, err
	}
	if command.RespondedAt, err = requiredInstant(payload.RespondedAt, "respondedAt"); err != nil {
		return none, err
	}
	return command, nil
}

type RecoveryClosurePayload struct {
	recoveryStepPayload
	Reason string `json:"reason"`
}

func (intake *OperatorDecisionIntake) IntakeRecoveryClosure(ctx context.Context, request *http.Request) (application.CloseRecoveryCommand, error) {
	none := application.CloseRecoveryCommand{}
	var payload RecoveryClosurePayload
	operator, err := claimDecision(ctx, intake, request, OperatorDecisionRecoveryClosure, &payload)
	if err != nil {
		return none, err
	}
	command := application.CloseRecoveryCommand{Reason: payload.Reason}
	if command.RecoveryStep, err = payload.step(operator); err != nil {
		return none, err
	}
	return command, nil
}

func NewOpenRecoveryEndpoint(intake RecoveryIntake, desk RecoveryDesk) http.Handler {
	return newRecoveryDecisionEndpoint(intake.IntakeRecoveryOpening, desk.Open)
}

func NewSetRecoveryDeadlineEndpoint(intake RecoveryIntake, desk RecoveryDesk) http.Handler {
	return newRecoveryDecisionEndpoint(intake.IntakeRecoveryDeadline, desk.SetDeadline)
}

func NewRecordRecoveryActionEndpoint(intake RecoveryIntake, desk RecoveryDesk) http.Handler {
	return newRecoveryDecisionEndpoint(intake.IntakeRecoveryAction, desk.RecordAction)
}

func NewRecordRecoveryResponseEndpoint(intake RecoveryIntake, desk RecoveryDesk) http.Handler {
	return newRecoveryDecisionEndpoint(intake.IntakeRecoveryResponse, desk.RecordResponse)
}

func NewCloseRecoveryEndpoint(intake RecoveryIntake, desk RecoveryDesk) http.Handler {
	return newRecoveryDecisionEndpoint(intake.IntakeRecoveryClosure, desk.Close)
}

// recoveryDecisionResponse 是各口的封闭响应形状。refusal 只在未受理时在场；matter 在这一项存在时都在，办成了就是办完的样子。
type recoveryDecisionResponse struct {
	Outcome string              `json:"outcome"`
	Refusal string              `json:"refusal,omitempty"`
	Matter  *recoveryMatterBody `json:"matter,omitempty"`
}

// newRecoveryDecisionEndpoint 办成了答 201；已有、已变化、未受理与没有这一项都是 200 的业务答案。
func newRecoveryDecisionEndpoint[Command any](
	intake func(context.Context, *http.Request) (Command, error),
	handle func(context.Context, Command) (application.RecoveryResult, error),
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
		outcome := result.Outcome.String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := recoveryDecisionResponse{Outcome: outcome, Refusal: string(result.Refusal)}
		if result.Matter != nil {
			matter := recoveryMatterBodyOf(result.Matter)
			body.Matter = &matter
		}
		status := http.StatusOK
		if result.Outcome == application.RecoveryRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}
