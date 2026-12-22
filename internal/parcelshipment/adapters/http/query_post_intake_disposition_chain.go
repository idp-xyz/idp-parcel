package shipmenthttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 一件包裹的收寄后处置决定链的运营查阅端点（GET /post-intake-disposition-chains?parcel=…）。改去向要指名取代哪一份，
// 而等回应请求那张清单只列还没回应的请求：一票做过决定就离开清单，运营要改去向时得先按包裹号读出当前那一份。只有读。

// PostIntakeDispositionChainReader 是本端点消费的读口：按操作者看得见的客户账户收住，看不见与没决定过一样答空链。
type PostIntakeDispositionChainReader interface {
	ListVisiblePostIntakeDispositionChain(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		parcel domain.DeclaredParcelID,
	) ([]domain.PostIntakeDisposition, error)
	// ListVisiblePostIntakeCompletions 是这件包裹的收尾登记，按登记先后；没收过尾答空。
	ListVisiblePostIntakeCompletions(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		parcel domain.DeclaredParcelID,
	) ([]ports.PostIntakeCompletion, error)
}

// 空链仍是 LISTED：「这件包裹没有处置决定」是如实答案。
const outcomePostIntakeDispositionChainListed = "POST_INTAKE_DISPOSITION_CHAIN_LISTED"

// NewQueryPostIntakeDispositionChainEndpoint 交回处置决定链查阅的 HTTP 入口。作用域与等回应请求查阅同一只 Intake。
func NewQueryPostIntakeDispositionChainEndpoint(
	intake PostIntakeDispositionRequestQueryIntake,
	reader PostIntakeDispositionChainReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakePostIntakeDispositionRequestQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		parcel, err := domain.NewDeclaredParcelID(request.URL.Query().Get("parcel"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		chain, err := reader.ListVisiblePostIntakeDispositionChain(request.Context(), query.Scope, parcel)
		if err != nil {
			// 读不回不伪装成空链：空链会让人以为这件没决定过，照着「首份决定」去提，答前一份已变。
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		registered, err := reader.ListVisiblePostIntakeCompletions(request.Context(), query.Scope, parcel)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		completions := make([]postIntakeCompletionEntry, 0, len(registered))
		for _, completion := range registered {
			completions = append(completions, postIntakeCompletionEntry{
				DispositionVersion: completion.DecisionVersion,
				Outcome:            completion.Key.Kind.String(),
				Evidence:           completion.Evidence,
				OccurredAt:         completion.OccurredAt.UTC().Format(time.RFC3339Nano),
				RegisteredBy:       completion.RegisteredBy.String(),
				RegisteredAt:       completion.RegisteredAt.UTC().Format(time.RFC3339Nano),
			})
		}
		decisions := make([]postIntakeDispositionChainEntry, 0, len(chain))
		for _, disposition := range chain {
			decisions = append(decisions, postIntakeDispositionChainEntry{
				Version:     disposition.Version(),
				Supersedes:  disposition.Supersedes(),
				Direction:   disposition.Direction().String(),
				Source:      disposition.Source().String(),
				RequestKey:  disposition.RequestKey().String(),
				Destination: disposition.Destination().String(),
				DecidedBy:   disposition.Decider().String(),
				Basis:       disposition.Basis().String(),
				DecidedAt:   disposition.DecidedAt().UTC().Format(time.RFC3339Nano),
			})
		}
		writeJSON(response, http.StatusOK, postIntakeDispositionChainResponse{
			Outcome:     outcomePostIntakeDispositionChainListed,
			ParcelID:    parcel.String(),
			Decisions:   decisions,
			Completions: completions,
		})
	})
}

type postIntakeDispositionChainResponse struct {
	Outcome     string                            `json:"outcome"`
	ParcelID    string                            `json:"parcelId"`
	Decisions   []postIntakeDispositionChainEntry `json:"decisions"`
	Completions []postIntakeCompletionEntry       `json:"completions"`
}

// postIntakeCompletionEntry 是一笔收尾登记：凭哪版处置、收成什么、照哪份原件、谁登的。
type postIntakeCompletionEntry struct {
	DispositionVersion int    `json:"dispositionVersion"`
	Outcome            string `json:"outcome"`
	Evidence           string `json:"evidence"`
	OccurredAt         string `json:"occurredAt"`
	RegisteredBy       string `json:"registeredBy"`
	RegisteredAt       string `json:"registeredAt"`
}

// postIntakeDispositionChainEntry 逐字段给出链上一份决定，版本小的在前；理由与决定人照记，改去向的人要看前一份为什么那样定。
type postIntakeDispositionChainEntry struct {
	Version     int    `json:"version"`
	Supersedes  int    `json:"supersedes"`
	Direction   string `json:"direction"`
	Source      string `json:"source"`
	RequestKey  string `json:"requestKey,omitempty"`
	Destination string `json:"destination,omitempty"`
	DecidedBy   string `json:"decidedBy"`
	Basis       string `json:"basis"`
	DecidedAt   string `json:"decidedAt"`
}
