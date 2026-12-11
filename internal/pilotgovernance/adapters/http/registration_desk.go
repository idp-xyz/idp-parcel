package governancehttp

// 治理登记的在线口：「试点治理」页上的开通准入、暂停与两人确认的提议。登记本身走受控命令行同一条执行链（翻译、事务、留痕），
// 由组合根交进来的 RegistrationDesk 做；本文件只管认证、收载荷、把答复摆成格。
//
// 契约（管理台「试点治理」页镜像此处，改这里须同改那一页的接口文件）：
//
//	POST /governance-admission-openings         运营决定 GOVERNANCE_ADMISSION_OPENING
//	  {"objectScope","startsAt","basis","items":[{"capability","factKind"}]}
//	  200 {"outcome":"ADMISSION_OPENING_ANSWERED","items":[{"capability","factKind",
//	       "mapping":{"state","outcome","message"},"interval":{"state","outcome","message","conflicts"}}]}
//	POST /governance-suspensions                运营决定 GOVERNANCE_SUSPENSION；载荷即暂停九件
//	  200 {"outcome":"REGISTRATION_ANSWERED","registration":{...}}
//	GET  /governance-proposals                  主数据与运营查阅读
//	  200 {"outcome":"PROPOSALS_LISTED","proposals":[...]}
//	POST /governance-proposals/submissions      运营决定 GOVERNANCE_PROPOSAL；{"command","payload"}
//	  command 取 stage-review / resume / takeover / admission-rescope；改归范围的 payload 是
//	  {"toScope","switchAt","basis","items":[{"capability","factKind"}]}，租户与权威串由登记台填，页上传不进来
//	  200 {"outcome":"PROPOSED"|"ALREADY_PROPOSED"|"PREVIEW_REFUSED","proposal"?,"registration"?}
//	POST /governance-proposals/confirmations    运营决定 GOVERNANCE_CONFIRMATION；{"proposalId"}
//	  200 {"outcome":"CONFIRMED"|"ALREADY_CONFIRMED"|"REFUSED","proposal","registration"?}
//	POST /governance-proposals/withdrawals      运营决定 GOVERNANCE_PROPOSAL_WITHDRAWAL；{"proposalId"}
//	  200 {"outcome":"WITHDRAWN","proposal"}
//	GET  /governance-scope-names                主数据与运营查阅读
//	  200 {"outcome":"SCOPE_NAMES_LISTED","names":[{"scope","name","note","namedBy","namedAt"}]}
//	POST /governance-scope-names/namings        运营决定 GOVERNANCE_ADMISSION_OPENING；{"scope","name","note"?}
//	  给范围版本起名或改名：名称只供人读，不动任何一本册。能把写入放进范围的人就能给范围起名
//	  200 {"outcome":"SCOPE_NAMED","name":{...}}
//
// 失败一律 {"error":{"code"}}：400 MALFORMED_REQUEST、401 OPERATOR_CREDENTIAL_REJECTED、403 OPERATOR_NOT_GRANTED /
// ACCESS_CHANNEL_NOT_CONFIGURED、404 PROPOSAL_NOT_FOUND、405 METHOD_NOT_ALLOWED、409 SELF_CONFIRMATION_REFUSED /
// NOT_THE_PROPOSER / PROPOSAL_CLOSED、500 NO_ANSWER_FORMED、503 IDENTITY_DEPENDENCY_UNAVAILABLE / REGISTRATION_UNDECIDED。
//
// 登记册不肯落的（冲突、输入被拒、引用悬空）不是失败：200 带 registration，人照着改。

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 各口的路径。parcel-api 端点表按字面量登记同一批路径（管理台路径门禁只认端点表上的字符串，不认常量引用）。
const (
	AdmissionOpeningsPath     = "/governance-admission-openings"
	SuspensionsPath           = "/governance-suspensions"
	ProposalsPath             = "/governance-proposals"
	ProposalSubmissionsPath   = "/governance-proposals/submissions"
	ProposalConfirmationsPath = "/governance-proposals/confirmations"
	ProposalWithdrawalsPath   = "/governance-proposals/withdrawals"
	ScopeNamesPath            = "/governance-scope-names"
	ScopeNamingsPath          = "/governance-scope-names/namings"
)

// RegistrationDecision 是治理登记各口要的那一种运营决定，词与共享接入身份的决定种类同拼。
type RegistrationDecision string

const (
	DecisionAdmissionOpening   RegistrationDecision = "GOVERNANCE_ADMISSION_OPENING"
	DecisionSuspension         RegistrationDecision = "GOVERNANCE_SUSPENSION"
	DecisionProposal           RegistrationDecision = "GOVERNANCE_PROPOSAL"
	DecisionConfirmation       RegistrationDecision = "GOVERNANCE_CONFIRMATION"
	DecisionProposalWithdrawal RegistrationDecision = "GOVERNANCE_PROPOSAL_WITHDRAWAL"
)

// Requester 是一次治理登记的出示者：信封上的租户与操作者（「OPERATOR/发行方#主体」）。操作者是第①轨的通道技术身份，落进执行
// 留痕与提议册；执行人、决定人仍是载荷里声明的那一格。
type Requester struct {
	Tenant   string
	Operator string
}

// RegistrationAuthenticator 认证一次治理登记决定的出示。失败只交回本包的格。
type RegistrationAuthenticator interface {
	AuthenticateRegistration(ctx context.Context, bearerToken string, decision RegistrationDecision) (Requester, error)
}

var (
	// ErrProposalNotFound：提议册上没有这一条（404）。
	ErrProposalNotFound = errors.New("pilot governance http: registration proposal not found")
	// ErrRegistrationUndecided：依赖故障，落没落不知道（503）——重试同一份即可续办。
	ErrRegistrationUndecided = errors.New("pilot governance http: registration undecided")
)

// RegistrationAnswer 是登记链的一次答复。Verdict 取 REGISTERED / INPUT_REJECTED / GOVERNANCE_ANSWER / UNDECIDED。
type RegistrationAnswer struct {
	Verdict       string   `json:"verdict"`
	Outcome       string   `json:"outcome,omitempty"`
	Message       string   `json:"message"`
	Reference     string   `json:"reference,omitempty"`
	Landed        bool     `json:"landed"`
	Conflicts     []string `json:"conflicts"`
	Continuations []string `json:"continuations"`
}

// Proposal 是提议册的一行。
type Proposal struct {
	ProposalID    string          `json:"proposalId"`
	Command       string          `json:"command"`
	Payload       json.RawMessage `json:"payload"`
	ProposedBy    string          `json:"proposedBy"`
	ProposedAt    time.Time       `json:"proposedAt"`
	State         string          `json:"state"`
	ClosedBy      string          `json:"closedBy,omitempty"`
	ClosedAt      *time.Time      `json:"closedAt,omitempty"`
	Outcome       string          `json:"outcome,omitempty"`
	OutcomeDetail string          `json:"outcomeDetail,omitempty"`
}

// ProposalAnswer 是提议、确认、撤回的答复。
type ProposalAnswer struct {
	Outcome      string              `json:"outcome"`
	Proposal     *Proposal           `json:"proposal,omitempty"`
	Registration *RegistrationAnswer `json:"registration,omitempty"`
}

// AdmissionItem 是一对要开通的准入要求。
type AdmissionItem struct {
	Capability string `json:"capability"`
	FactKind   string `json:"factKind"`
}

// OpeningRequest 是一次「开通」：这几对准入要求，在本租户落到同一个对象范围，自 StartsAt 起生效。
type OpeningRequest struct {
	Requester   Requester
	ObjectScope string
	StartsAt    time.Time
	Basis       string
	Items       []AdmissionItem
}

// OpeningStep 是开通里一步（对照或区间）的答复。State 取 LANDED / ALREADY_IN_PLACE / REFUSED / NOT_REACHED / UNDECIDED：
// 停在半路时，人从这两格读得出哪一步已落、哪一步没到。
type OpeningStep struct {
	State     string   `json:"state"`
	Outcome   string   `json:"outcome,omitempty"`
	Message   string   `json:"message,omitempty"`
	Conflicts []string `json:"conflicts"`
}

// OpeningItemAnswer 是开通里一对准入要求的答复。
type OpeningItemAnswer struct {
	Capability string      `json:"capability"`
	FactKind   string      `json:"factKind"`
	Mapping    OpeningStep `json:"mapping"`
	Interval   OpeningStep `json:"interval"`
}

// ScopeName 是范围版本给人读的叫法。
type ScopeName struct {
	Scope   string    `json:"scope"`
	Name    string    `json:"name"`
	Note    string    `json:"note"`
	NamedBy string    `json:"namedBy"`
	NamedAt time.Time `json:"namedAt"`
}

// RegistrationDesk 是在线口消费的登记台。实现在组合根那一侧，走受控命令行同一条执行链。
type RegistrationDesk interface {
	OpenAdmission(ctx context.Context, request OpeningRequest) ([]OpeningItemAnswer, error)
	Suspend(ctx context.Context, requester Requester, payload []byte) (RegistrationAnswer, error)
	ListProposals(ctx context.Context) ([]Proposal, error)
	Propose(ctx context.Context, requester Requester, command string, payload []byte) (ProposalAnswer, error)
	Confirm(ctx context.Context, requester Requester, proposalID string) (ProposalAnswer, error)
	Withdraw(ctx context.Context, requester Requester, proposalID string) (ProposalAnswer, error)
	ListScopeNames(ctx context.Context) ([]ScopeName, error)
	NameScope(ctx context.Context, requester Requester, scope, name, note string) (ScopeName, error)
}

// RegistrationEndpoints 是在线口的各个处理器。
type RegistrationEndpoints struct {
	AdmissionOpenings     http.Handler
	Suspensions           http.Handler
	Proposals             http.Handler
	ProposalSubmissions   http.Handler
	ProposalConfirmations http.Handler
	ProposalWithdrawals   http.Handler
	ScopeNames            http.Handler
	ScopeNamings          http.Handler
}

const (
	outcomeAdmissionOpeningAnswered = "ADMISSION_OPENING_ANSWERED"
	outcomeRegistrationAnswered     = "REGISTRATION_ANSWERED"
	outcomeProposalsListed          = "PROPOSALS_LISTED"
	outcomeScopeNamesListed         = "SCOPE_NAMES_LISTED"
	outcomeScopeNamed               = "SCOPE_NAMED"

	codeProposalNotFound        = "PROPOSAL_NOT_FOUND"
	codeSelfConfirmationRefused = "SELF_CONFIRMATION_REFUSED"
	codeNotTheProposer          = "NOT_THE_PROPOSER"
	codeProposalClosed          = "PROPOSAL_CLOSED"
	codeRegistrationUndecided   = "REGISTRATION_UNDECIDED"

	// openingItemLimit 是一次开通最多几对：页上「未放行的写入」一组几十对，几百对一次过已经不是看过之后的操作。
	openingItemLimit = 200
	// registrationBodyLimit 是一份登记载荷的上限：接管与恢复带盘点，几百行也在这之内。
	registrationBodyLimit = 1 << 20
)

// NewRegistrationEndpoints 交回在线口的各个处理器。
func NewRegistrationEndpoints(
	reader OperatorOperationsReadAuthenticator,
	authenticator RegistrationAuthenticator,
	desk RegistrationDesk,
) (RegistrationEndpoints, error) {
	if reader == nil || authenticator == nil || desk == nil {
		return RegistrationEndpoints{}, errors.New("pilot governance http: registration endpoints need authenticators and a desk")
	}
	write := func(decision RegistrationDecision, serve func(http.ResponseWriter, *http.Request, Requester, []byte)) http.Handler {
		return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
			if !allowMethod(response, request, http.MethodPost) {
				return
			}
			requester, err := authenticator.AuthenticateRegistration(request.Context(), httpapi.BearerToken(request), decision)
			if err != nil {
				writeRegistryIntakeProblem(response, err)
				return
			}
			if strings.TrimSpace(requester.Tenant) == "" || strings.TrimSpace(requester.Operator) == "" {
				writeProblem(response, http.StatusInternalServerError, codeIntakeFailed)
				return
			}
			body, err := io.ReadAll(io.LimitReader(request.Body, registrationBodyLimit+1))
			if err != nil || len(body) > registrationBodyLimit || !json.Valid(body) {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
			serve(response, request, requester, body)
		})
	}
	return RegistrationEndpoints{
		AdmissionOpenings: write(DecisionAdmissionOpening, func(response http.ResponseWriter, request *http.Request, requester Requester, body []byte) {
			var payload openingPayload
			if decodeClosed(body, &payload) != nil || !payload.complete() {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
			items, err := desk.OpenAdmission(request.Context(), OpeningRequest{
				Requester: requester, ObjectScope: strings.TrimSpace(payload.ObjectScope), StartsAt: payload.StartsAt,
				Basis: strings.TrimSpace(payload.Basis), Items: payload.Items,
			})
			if err != nil {
				writeDeskProblem(response, err)
				return
			}
			writeJSON(response, http.StatusOK, openingResponse{Outcome: outcomeAdmissionOpeningAnswered, Items: items})
		}),
		Suspensions: write(DecisionSuspension, func(response http.ResponseWriter, request *http.Request, requester Requester, body []byte) {
			answer, err := desk.Suspend(request.Context(), requester, body)
			if err != nil {
				writeDeskProblem(response, err)
				return
			}
			writeJSON(response, http.StatusOK, registrationResponse{Outcome: outcomeRegistrationAnswered, Registration: answer})
		}),
		Proposals: http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
			if !allowMethod(response, request, http.MethodGet) {
				return
			}
			if err := reader.AuthenticateOperationsRead(request.Context(), httpapi.BearerToken(request)); err != nil {
				writeRegistryIntakeProblem(response, err)
				return
			}
			proposals, err := desk.ListProposals(request.Context())
			if err != nil {
				writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
				return
			}
			if proposals == nil {
				proposals = []Proposal{}
			}
			writeJSON(response, http.StatusOK, proposalsResponse{Outcome: outcomeProposalsListed, Proposals: proposals})
		}),
		ProposalSubmissions: write(DecisionProposal, func(response http.ResponseWriter, request *http.Request, requester Requester, body []byte) {
			var payload submissionPayload
			if decodeClosed(body, &payload) != nil || strings.TrimSpace(payload.Command) == "" || len(payload.Payload) == 0 {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
			answer, err := desk.Propose(request.Context(), requester, strings.TrimSpace(payload.Command), payload.Payload)
			writeProposalAnswer(response, answer, err)
		}),
		ProposalConfirmations: write(DecisionConfirmation, func(response http.ResponseWriter, request *http.Request, requester Requester, body []byte) {
			proposalID, ok := proposalIDOf(body)
			if !ok {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
			answer, err := desk.Confirm(request.Context(), requester, proposalID)
			writeProposalAnswer(response, answer, err)
		}),
		ProposalWithdrawals: write(DecisionProposalWithdrawal, func(response http.ResponseWriter, request *http.Request, requester Requester, body []byte) {
			proposalID, ok := proposalIDOf(body)
			if !ok {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
			answer, err := desk.Withdraw(request.Context(), requester, proposalID)
			writeProposalAnswer(response, answer, err)
		}),
		ScopeNames: http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
			if !allowMethod(response, request, http.MethodGet) {
				return
			}
			if err := reader.AuthenticateOperationsRead(request.Context(), httpapi.BearerToken(request)); err != nil {
				writeRegistryIntakeProblem(response, err)
				return
			}
			names, err := desk.ListScopeNames(request.Context())
			if err != nil {
				writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
				return
			}
			if names == nil {
				names = []ScopeName{}
			}
			writeJSON(response, http.StatusOK, scopeNamesResponse{Outcome: outcomeScopeNamesListed, Names: names})
		}),
		ScopeNamings: write(DecisionAdmissionOpening, func(response http.ResponseWriter, request *http.Request, requester Requester, body []byte) {
			var payload scopeNamingPayload
			if decodeClosed(body, &payload) != nil {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
			named, err := desk.NameScope(request.Context(), requester, payload.Scope, payload.Name, payload.Note)
			switch {
			case errors.Is(err, domain.ErrIncompleteScopeVersionName):
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			case err != nil:
				writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			default:
				writeJSON(response, http.StatusOK, scopeNamedResponse{Outcome: outcomeScopeNamed, Name: named})
			}
		}),
	}, nil
}

// RegistrationHandlerOrUnconfigured 把已装好的处理器交回端点表；没装时答未配置（装配测试不建铸造器，仍要这一行在表上）。
func RegistrationHandlerOrUnconfigured(wired http.Handler, method string) http.Handler {
	if wired != nil {
		return wired
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !allowMethod(response, request, method) {
			return
		}
		writeProblem(response, http.StatusForbidden, codeAccessChannelNotConfigured)
	})
}

func allowMethod(response http.ResponseWriter, request *http.Request, method string) bool {
	if request.Method == method {
		return true
	}
	response.Header().Set("Allow", method)
	writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
	return false
}

func writeProposalAnswer(response http.ResponseWriter, answer ProposalAnswer, err error) {
	if err != nil {
		writeDeskProblem(response, err)
		return
	}
	writeJSON(response, http.StatusOK, answer)
}

func writeDeskProblem(response http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrProposalNotFound):
		writeProblem(response, http.StatusNotFound, codeProposalNotFound)
	case errors.Is(err, domain.ErrSelfConfirmation):
		writeProblemWithDetail(response, http.StatusConflict, codeSelfConfirmationRefused, "提议人不能确认自己的提议，要另一位操作者确认")
	case errors.Is(err, domain.ErrNotTheProposer):
		writeProblemWithDetail(response, http.StatusConflict, codeNotTheProposer, "只有提议人能撤回；不同意就不确认")
	case errors.Is(err, domain.ErrProposalClosed):
		writeProblem(response, http.StatusConflict, codeProposalClosed)
	case errors.Is(err, domain.ErrProposalCommandNotTwoPerson), errors.Is(err, domain.ErrIncompleteRegistrationProposal):
		writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
	case errors.Is(err, ErrRegistrationUndecided):
		writeProblem(response, http.StatusServiceUnavailable, codeRegistrationUndecided)
	default:
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
	}
}

func decodeClosed(body []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	return decoder.Decode(target)
}

type openingPayload struct {
	ObjectScope string          `json:"objectScope"`
	StartsAt    time.Time       `json:"startsAt"`
	Basis       string          `json:"basis"`
	Items       []AdmissionItem `json:"items"`
}

func (payload openingPayload) complete() bool {
	if strings.TrimSpace(payload.ObjectScope) == "" || payload.StartsAt.IsZero() || strings.TrimSpace(payload.Basis) == "" ||
		len(payload.Items) == 0 || len(payload.Items) > openingItemLimit {
		return false
	}
	for _, item := range payload.Items {
		if strings.TrimSpace(item.Capability) == "" || strings.TrimSpace(item.FactKind) == "" {
			return false
		}
	}
	return true
}

type submissionPayload struct {
	Command string          `json:"command"`
	Payload json.RawMessage `json:"payload"`
}

func proposalIDOf(body []byte) (string, bool) {
	var payload struct {
		ProposalID string `json:"proposalId"`
	}
	if decodeClosed(body, &payload) != nil || strings.TrimSpace(payload.ProposalID) == "" {
		return "", false
	}
	return strings.TrimSpace(payload.ProposalID), true
}

type openingResponse struct {
	Outcome string              `json:"outcome"`
	Items   []OpeningItemAnswer `json:"items"`
}

type registrationResponse struct {
	Outcome      string             `json:"outcome"`
	Registration RegistrationAnswer `json:"registration"`
}

type scopeNamingPayload struct {
	Scope string `json:"scope"`
	Name  string `json:"name"`
	Note  string `json:"note"`
}

type scopeNamesResponse struct {
	Outcome string      `json:"outcome"`
	Names   []ScopeName `json:"names"`
}

type scopeNamedResponse struct {
	Outcome string    `json:"outcome"`
	Name    ScopeName `json:"name"`
}

type proposalsResponse struct {
	Outcome   string     `json:"outcome"`
	Proposals []Proposal `json:"proposals"`
}
