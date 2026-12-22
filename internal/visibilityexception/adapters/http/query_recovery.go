package visibilityhttp

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 本文件是追偿的两个读口：一项追偿的全貌（GET /recovery-matter），与为一件包裹立项之前能追谁（GET /recovery-options）。

const (
	outcomeRecoveryDescribed     = "RECOVERY_DESCRIBED"
	outcomeRecoveryNotFound      = "RECOVERY_NOT_FOUND"
	outcomeRecoveryOptionsListed = "RECOVERY_OPTIONS_LISTED"
	outcomeRecoveryParcelUnknown = "PARCEL_NOT_FOUND"
)

// RecoveryReader 交出追偿的两份只读答复。
type RecoveryReader interface {
	Describe(ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, id domain.RecoveryMatterID) (application.RecoveryDescription, bool, error)
	Options(ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, parcel domain.TrackedParcelReference, kind domain.ClaimKindReference) (application.RecoveryOptions, bool, error)
}

func NewQueryRecoveryMatterEndpoint(intake OperationsTrackingIntake, reader RecoveryReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		scope, ok := operationsReadScope(response, request, intake)
		if !ok {
			return
		}
		id, err := domain.NewRecoveryMatterID(request.URL.Query().Get("matter"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		description, found, err := reader.Describe(request.Context(), scope.Tenant(), scope.Customers(), id)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !found {
			writeJSON(response, http.StatusOK, recoveryDescriptionResponse{Outcome: outcomeRecoveryNotFound})
			return
		}
		matter, agreed := recoveryMatterBodyOf(description.Matter), agreedDeadlinesBodyOf(description.Agreed)
		writeJSON(response, http.StatusOK, recoveryDescriptionResponse{Outcome: outcomeRecoveryDescribed, Matter: &matter, Agreed: &agreed})
	})
}

// NewQueryRecoveryOptionsEndpoint 的 kind 可缺：还没选是哪种损失时只列经手的各家，不算期限。
func NewQueryRecoveryOptionsEndpoint(intake OperationsTrackingIntake, reader RecoveryReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		scope, ok := operationsReadScope(response, request, intake)
		if !ok {
			return
		}
		conditions := request.URL.Query()
		parcel, err := domain.NewTrackedParcelReference(conditions.Get("parcel"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		var kind domain.ClaimKindReference
		if word := conditions.Get("kind"); word != "" {
			if kind, err = domain.NewClaimKindReference(word); err != nil {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
		}
		options, known, err := reader.Options(request.Context(), scope.Tenant(), scope.Customers(), parcel, kind)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !known {
			writeJSON(response, http.StatusOK, recoveryOptionsResponse{Outcome: outcomeRecoveryParcelUnknown})
			return
		}
		body := recoveryOptionsResponse{
			Outcome:    outcomeRecoveryOptionsListed,
			Candidates: make([]recoveryCandidateBody, 0, len(options.Candidates)),
			Matters:    make([]recoveryMatterBody, 0, len(options.Matters)),
		}
		for _, candidate := range options.Candidates {
			services := make([]recoveryServiceBody, 0, len(candidate.Services))
			for _, service := range candidate.Services {
				services = append(services, recoveryServiceBody{Scope: service.Scope, At: catalogueInstant(service.At)})
			}
			body.Candidates = append(body.Candidates, recoveryCandidateBody{
				Supplier: candidate.Supplier, Agreement: candidate.Agreement, LegalEntity: candidate.LegalEntity,
				Services: services, Agreed: agreedDeadlinesBodyOf(candidate.Agreed),
			})
		}
		for _, matter := range options.Matters {
			body.Matters = append(body.Matters, recoveryMatterBodyOf(matter))
		}
		writeJSON(response, http.StatusOK, body)
	})
}

type recoveryDescriptionResponse struct {
	Outcome string               `json:"outcome"`
	Matter  *recoveryMatterBody  `json:"matter,omitempty"`
	Agreed  *agreedDeadlinesBody `json:"agreed,omitempty"`
}

type recoveryOptionsResponse struct {
	Outcome    string                  `json:"outcome"`
	Candidates []recoveryCandidateBody `json:"candidates,omitempty"`
	Matters    []recoveryMatterBody    `json:"matters,omitempty"`
}

type recoveryCandidateBody struct {
	Supplier    string                `json:"supplier"`
	Agreement   string                `json:"agreement"`
	LegalEntity string                `json:"legalEntity"`
	Services    []recoveryServiceBody `json:"services"`
	Agreed      agreedDeadlinesBody   `json:"agreed"`
}

type recoveryServiceBody struct {
	Scope string `json:"scope"`
	At    string `json:"at"`
}

// agreedDeadlinesBody 是照协议此刻算出来的期限。state 为 NOT_STATED 时其余缺席；AWAITING_DELIVERY 时说得出约定了几天，没有日子。
type agreedDeadlinesBody struct {
	State      string                 `json:"state"`
	StartsFrom string                 `json:"startsFrom,omitempty"`
	NoticeDays int                    `json:"noticeDays,omitempty"`
	ClaimDays  int                    `json:"claimDays,omitempty"`
	MetBy      string                 `json:"metBy,omitempty"`
	Deadlines  []recoveryDeadlineBody `json:"deadlines,omitempty"`
}

func agreedDeadlinesBodyOf(agreed application.AgreementDeadlines) agreedDeadlinesBody {
	body := agreedDeadlinesBody{State: string(agreed.State)}
	if agreed.State == application.AgreementLimitNotStated {
		return body
	}
	body.StartsFrom, body.MetBy = agreed.Limit.Start.String(), agreed.Limit.CountsWhen.String()
	body.NoticeDays, body.ClaimDays = agreed.Limit.NoticeDays, agreed.Limit.ClaimDays
	for _, deadline := range agreed.Deadlines {
		body.Deadlines = append(body.Deadlines, recoveryDeadlineBodyOf(deadline))
	}
	return body
}

// recoveryMatterBody 是一项追偿的全貌。amount 缺席即应追偿多少还没核定；accepted 缺席即对方还没认可（或最近一次是拒赔）；deadlines、
// actions、responses 都按记下的先后，同一步的期限以最后一版为准。金额是最小单位的整数串。
type recoveryMatterBody struct {
	MatterID       string                 `json:"matterId"`
	Revision       int                    `json:"revision"`
	Parcel         string                 `json:"parcel"`
	Kind           string                 `json:"kind"`
	Counterparty   string                 `json:"counterparty"`
	Agreement      string                 `json:"agreement,omitempty"`
	Grounds        string                 `json:"grounds,omitempty"`
	LegalEntity    string                 `json:"legalEntity"`
	CaseID         string                 `json:"caseId,omitempty"`
	ClaimBatch     string                 `json:"claimBatch,omitempty"`
	ClaimItem      string                 `json:"claimItem,omitempty"`
	OpenedBy       string                 `json:"openedBy"`
	OpenedAt       string                 `json:"openedAt"`
	Stage          string                 `json:"stage"`
	NextDeadline   *recoveryDueBody       `json:"nextDeadline,omitempty"`
	Amount         *recoveryAmountBody    `json:"amount,omitempty"`
	AcceptedMinor  string                 `json:"acceptedMinor,omitempty"`
	CollectedMinor string                 `json:"collectedMinor"`
	Deadlines      []recoveryDeadlineBody `json:"deadlines"`
	Actions        []recoveryActionBody   `json:"actions"`
	Responses      []recoveryResponseBody `json:"responses"`
	Closure        *recoveryClosureBody   `json:"closure,omitempty"`
}

type recoveryDueBody struct {
	Kind string `json:"kind"`
	At   string `json:"at"`
}

type recoveryAmountBody struct {
	Sequence   int    `json:"sequence"`
	Currency   string `json:"currency"`
	TotalMinor string `json:"totalMinor"`
	DecidedAt  string `json:"decidedAt"`
}

type recoveryDeadlineBody struct {
	Kind       string `json:"kind"`
	At         string `json:"at"`
	MetBy      string `json:"metBy"`
	Source     string `json:"source"`
	Basis      string `json:"basis"`
	StartsFrom string `json:"startsFrom,omitempty"`
	StartedAt  string `json:"startedAt,omitempty"`
	Days       int    `json:"days,omitempty"`
	Met        bool   `json:"met"`
	RecordedBy string `json:"recordedBy,omitempty"`
	RecordedAt string `json:"recordedAt,omitempty"`
}

type recoveryActionBody struct {
	Kind       string `json:"kind"`
	Attempt    int    `json:"attempt"`
	Milestone  string `json:"milestone"`
	Channel    string `json:"channel,omitempty"`
	Reference  string `json:"reference,omitempty"`
	Content    string `json:"content,omitempty"`
	OccurredAt string `json:"occurredAt"`
	RecordedBy string `json:"recordedBy"`
	RecordedAt string `json:"recordedAt"`
}

type recoveryResponseBody struct {
	Answer        string `json:"answer"`
	Reference     string `json:"reference"`
	Note          string `json:"note,omitempty"`
	Currency      string `json:"currency,omitempty"`
	AcceptedMinor string `json:"acceptedMinor,omitempty"`
	ReplyBy       string `json:"replyBy,omitempty"`
	RespondedAt   string `json:"respondedAt"`
	RecordedBy    string `json:"recordedBy"`
	RecordedAt    string `json:"recordedAt"`
}

type recoveryClosureBody struct {
	Reason   string `json:"reason"`
	ClosedBy string `json:"closedBy"`
	ClosedAt string `json:"closedAt"`
}

func instantIfAny(at time.Time) string {
	if at.IsZero() {
		return ""
	}
	return catalogueInstant(at)
}

func recoveryDeadlineBodyOf(deadline domain.RecoveryDeadline) recoveryDeadlineBody {
	return recoveryDeadlineBody{
		Kind: deadline.Kind.String(), At: catalogueInstant(deadline.At), MetBy: deadline.MetBy.String(), Source: deadline.Source.String(),
		Basis: deadline.Basis, StartsFrom: deadline.Start.String(), StartedAt: instantIfAny(deadline.StartedAt), Days: deadline.Days,
		RecordedBy: deadline.RecordedBy, RecordedAt: instantIfAny(deadline.RecordedAt),
	}
}

func recoveryMatterBodyOf(matter *domain.RecoveryMatter) recoveryMatterBody {
	agreement, _ := matter.Agreement()
	caseID, _ := matter.Case()
	claim, _ := matter.Claim()
	body := recoveryMatterBody{
		MatterID: matter.ID().String(), Revision: matter.Revision(), Parcel: matter.Parcel().String(), Kind: matter.Kind().String(),
		Counterparty: matter.Counterparty().String(), Agreement: agreement.String(), Grounds: matter.Grounds(),
		LegalEntity: matter.LegalEntity().String(), CaseID: caseID.String(),
		ClaimBatch: claim.Batch.String(), ClaimItem: claim.Item.String(),
		OpenedBy: matter.OpenedBy(), OpenedAt: catalogueInstant(matter.OpenedAt()), Stage: matter.Stage().String(),
		CollectedMinor: strconv.FormatInt(matter.Collected().AmountMinor, 10),
		Deadlines:      []recoveryDeadlineBody{}, Actions: []recoveryActionBody{}, Responses: []recoveryResponseBody{},
	}
	if next, due := matter.NextDeadline(); due {
		body.NextDeadline = &recoveryDueBody{Kind: next.Kind.String(), At: catalogueInstant(next.At)}
	}
	if amount, decided := matter.Amount(); decided {
		body.Amount = &recoveryAmountBody{
			Sequence: amount.Sequence, Currency: amount.Currency, TotalMinor: strconv.FormatInt(amount.TotalMinor, 10),
			DecidedAt: catalogueInstant(amount.DecidedAt),
		}
	}
	if verdict, decided := matter.Verdict(); decided && verdict.Answer != domain.RecoveryRejected {
		body.AcceptedMinor = strconv.FormatInt(verdict.AcceptedMinor, 10)
	}
	for _, deadline := range matter.Deadlines() {
		line := recoveryDeadlineBodyOf(deadline)
		line.Met = matter.DeadlineMet(deadline)
		body.Deadlines = append(body.Deadlines, line)
	}
	for _, action := range matter.Actions() {
		body.Actions = append(body.Actions, recoveryActionBody{
			Kind: action.Kind.String(), Attempt: action.Attempt, Milestone: action.Milestone.String(), Channel: action.Channel,
			Reference: action.Reference, Content: action.Content, OccurredAt: catalogueInstant(action.OccurredAt),
			RecordedBy: action.RecordedBy, RecordedAt: catalogueInstant(action.RecordedAt),
		})
	}
	for _, response := range matter.Responses() {
		line := recoveryResponseBody{
			Answer: response.Answer.String(), Reference: response.Reference, Note: response.Note, Currency: response.Currency,
			ReplyBy: instantIfAny(response.ReplyBy), RespondedAt: catalogueInstant(response.RespondedAt),
			RecordedBy: response.RecordedBy, RecordedAt: catalogueInstant(response.RecordedAt),
		}
		if response.Currency != "" {
			line.AcceptedMinor = strconv.FormatInt(response.AcceptedMinor, 10)
		}
		body.Responses = append(body.Responses, line)
	}
	if closure, closed := matter.Closure(); closed {
		body.Closure = &recoveryClosureBody{Reason: closure.Reason, ClosedBy: closure.ClosedBy, ClosedAt: catalogueInstant(closure.ClosedAt)}
	}
	return body
}

// recoveryRowBody 是追偿册上的一行；期限、提出与答复的经过在单项全貌里。
type recoveryRowBody struct {
	MatterID            string             `json:"matterId"`
	Parcel              string             `json:"parcel"`
	Kind                string             `json:"kind"`
	Counterparty        string             `json:"counterparty"`
	Agreement           string             `json:"agreement,omitempty"`
	Grounds             string             `json:"grounds,omitempty"`
	LegalEntity         string             `json:"legalEntity"`
	CaseID              string             `json:"caseId,omitempty"`
	CaseDocumentNumber  string             `json:"caseDocumentNumber,omitempty"`
	ClaimBatch          string             `json:"claimBatch,omitempty"`
	ClaimItem           string             `json:"claimItem,omitempty"`
	ClaimDocumentNumber string             `json:"claimDocumentNumber,omitempty"`
	OpenedBy            string             `json:"openedBy"`
	OpenedAt            string             `json:"openedAt"`
	Stage               string             `json:"stage"`
	StageSince          string             `json:"stageSince"`
	NextDeadline        *recoveryDueBody   `json:"nextDeadline,omitempty"`
	Amount              *recoveryMoneyBody `json:"amount,omitempty"`
	AcceptedMinor       string             `json:"acceptedMinor,omitempty"`
	CollectedMinor      string             `json:"collectedMinor"`
}

type recoveryMoneyBody struct {
	Currency   string `json:"currency"`
	TotalMinor string `json:"totalMinor"`
}

func recoveryRowBodyOf(row ports.RecoveryMatterCatalogueRow) recoveryRowBody {
	body := recoveryRowBody{
		MatterID: row.MatterID, Parcel: row.Parcel, Kind: row.Kind, Counterparty: row.Counterparty, Agreement: row.Agreement,
		Grounds: row.Grounds, LegalEntity: row.LegalEntity, CaseID: row.CaseID, CaseDocumentNumber: row.CaseDocumentNumber,
		ClaimBatch: row.ClaimBatch, ClaimItem: row.ClaimItem, ClaimDocumentNumber: row.ClaimDocumentNumber,
		OpenedBy: row.OpenedBy, OpenedAt: catalogueInstant(row.OpenedAt), Stage: row.Stage, StageSince: catalogueInstant(row.StageSince),
		CollectedMinor: strconv.FormatInt(row.CollectedMinor, 10),
	}
	if row.NextDeadline != nil {
		body.NextDeadline = &recoveryDueBody{Kind: row.NextDeadlineKind, At: catalogueInstant(*row.NextDeadline)}
	}
	if row.AmountCurrency != "" {
		body.Amount = &recoveryMoneyBody{Currency: row.AmountCurrency, TotalMinor: strconv.FormatInt(row.AmountMinor, 10)}
	}
	if row.AcceptedMinor != nil {
		body.AcceptedMinor = strconv.FormatInt(*row.AcceptedMinor, 10)
	}
	return body
}
