package settlementhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/compensationjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件是索赔赔付核定的运营入口：看一项索赔该赔多少、核定、查核定册。赔付标识、核定的人与时刻都由服务端给，载荷里没有。

// OperatorDecisionClaimCompensation 是核定一项索赔的赔付，改定也是它。
const OperatorDecisionClaimCompensation OperatorDecision = "CLAIM_COMPENSATION"

// ClaimCompensationPayload 是核定口的线格式。conclusionVersion 与 priorDecisions 是核定的人当时看到的责任结论版本与先前核定过
// 几次，对不上就答 COMPENSATION_STALE。loss 是人填的货损，按条款默认就不给。method 取 OFFSET（记进对账单）或 PAYOUT（另行付款）。
// reason 在货损是人填的、金额与算出来的不同、有一部分算不出来、或这是改定时必带。金额都是最小货币单位的整数串。
type ClaimCompensationPayload struct {
	ClaimBatch        string                  `json:"claimBatch"`
	ClaimItem         string                  `json:"claimItem"`
	ConclusionVersion int                     `json:"conclusionVersion"`
	PriorDecisions    int                     `json:"priorDecisions"`
	Loss              *compensationjson.Money `json:"loss"`
	GoodsMinor        string                  `json:"goodsMinor"`
	FreightMinor      string                  `json:"freightMinor"`
	Method            string                  `json:"method"`
	Reason            string                  `json:"reason"`
}

// ClaimCompensationIntake 译核定口的请求。
type ClaimCompensationIntake interface {
	IntakeClaimCompensation(ctx context.Context, request *http.Request) (application.DecideClaimCompensationCommand, error)
}

var _ ClaimCompensationIntake = (*OperatorDecisionIntake)(nil)

// ClaimCompensationDecider 是核定口转交的编排（事务壳在组合根）。
type ClaimCompensationDecider interface {
	DecideClaimCompensation(ctx context.Context, command application.DecideClaimCompensationCommand) (application.ClaimCompensationResult, error)
}

// ClaimCompensationStandingReader 是看一项索赔赔付全貌的窄口。
type ClaimCompensationStandingReader interface {
	Standing(ctx context.Context, tenant domain.TenantID, query application.CompensationQuery) (application.CompensationStanding, application.LossRefusal, error)
}

func (intake *OperatorDecisionIntake) IntakeClaimCompensation(ctx context.Context, request *http.Request) (application.DecideClaimCompensationCommand, error) {
	none := application.DecideClaimCompensationCommand{}
	var payload ClaimCompensationPayload
	operator, err := intake.followUpPayload(ctx, request, OperatorDecisionClaimCompensation, &payload)
	if err != nil {
		return none, err
	}
	claim, err := domain.NewCompensatedClaim(payload.ClaimBatch, payload.ClaimItem)
	if err != nil {
		return none, fmt.Errorf("%w: claim: %v", ErrMalformedRequest, err)
	}
	if err := intake.requireVisible(ctx, operator, ports.CustomerObject{Kind: ports.CustomerObjectClaim, Reference: claim.Batch(), Item: claim.Item()}); err != nil {
		return none, err
	}
	goods, err := minorFromWord("goodsMinor", payload.GoodsMinor)
	if err != nil {
		return none, err
	}
	freight, err := minorFromWord("freightMinor", payload.FreightMinor)
	if err != nil {
		return none, err
	}
	method, named := domain.CompensationMethodNamed(payload.Method)
	if !named {
		return none, fmt.Errorf("%w: method %q is not a compensation method", ErrMalformedRequest, payload.Method)
	}
	command := application.DecideClaimCompensationCommand{
		TenantID: operator.Tenant, Claim: claim, ConclusionVersion: payload.ConclusionVersion, PriorDecisions: payload.PriorDecisions,
		GoodsMinor: goods, FreightMinor: freight, Method: method, Reason: strings.TrimSpace(payload.Reason), DecidedBy: operatorEvidence(operator),
	}
	if payload.Loss != nil {
		loss := domain.CompensationMoney(*payload.Loss)
		command.Loss = &loss
	}
	return command, nil
}

type claimForCompensationBody struct {
	Batch             string `json:"batch"`
	Item              string `json:"item"`
	Reference         string `json:"reference"`
	Customer          string `json:"customer"`
	Kind              string `json:"kind"`
	Target            string `json:"target"`
	Liability         string `json:"liability"`
	ConclusionVersion int    `json:"conclusionVersion"`
}

// claimCompensationBody 是一次核定。entryMinor 是这一次记进账的差额：第一次核定等于合计，改定只记与先前已给出去的之差，为负就是
// 从客户收回。delivered 说这一次算不算已经给出去：对上了一笔付款、还没核销的也算，单看 progress 分不出来。
type claimCompensationBody struct {
	Compensation      string                       `json:"compensation"`
	Batch             string                       `json:"batch"`
	Item              string                       `json:"item"`
	Reference         string                       `json:"reference"`
	Customer          string                       `json:"customer"`
	Parcel            string                       `json:"parcel"`
	ConclusionVersion int                          `json:"conclusionVersion"`
	Sequence          int                          `json:"sequence"`
	LegalEntity       string                       `json:"legalEntity"`
	Account           string                       `json:"account"`
	Currency          string                       `json:"currency"`
	GoodsMinor        string                       `json:"goodsMinor"`
	FreightMinor      string                       `json:"freightMinor"`
	TotalMinor        string                       `json:"totalMinor"`
	EntryMinor        string                       `json:"entryMinor"`
	Method            string                       `json:"method"`
	Reason            string                       `json:"reason,omitempty"`
	DecidedBy         string                       `json:"decidedBy"`
	DecidedAt         string                       `json:"decidedAt"`
	Progress          string                       `json:"progress"`
	Statement         string                       `json:"statement,omitempty"`
	PaidMinor         string                       `json:"paidMinor"`
	Delivered         bool                         `json:"delivered"`
	SupersededBy      string                       `json:"supersededBy,omitempty"`
	Computation       compensationjson.Computation `json:"computation"`
}

func claimCompensationBodyOf(row ports.ClaimCompensationStanding) claimCompensationBody {
	compensation := row.Compensation
	scope, claim := compensation.Scope(), compensation.Claim()
	return claimCompensationBody{
		Compensation: compensation.ID().String(), Batch: claim.Batch(), Item: claim.Item(),
		Reference: compensation.Reference(), Customer: compensation.Customer(), Parcel: compensation.Parcel().String(),
		ConclusionVersion: compensation.ConclusionVersion(), Sequence: compensation.Sequence(),
		LegalEntity: scope.LegalEntity().String(), Account: scope.Account().String(), Currency: scope.Currency().String(),
		GoodsMinor: minorAmount(compensation.GoodsMinor()), FreightMinor: minorAmount(compensation.FreightMinor()),
		TotalMinor: minorAmount(compensation.TotalMinor()), EntryMinor: minorAmount(compensation.EntryMinor()),
		Method: compensation.Method().String(), Reason: compensation.Reason(),
		DecidedBy: compensation.DecidedBy(), DecidedAt: rfc3339(compensation.DecidedAt()),
		Progress: string(row.Progress), Statement: row.Statement, PaidMinor: minorAmount(row.PaidMinor), Delivered: row.Delivered,
		SupersededBy: row.SupersededBy,
		Computation:  compensationjson.From(compensation.Computation()),
	}
}

type compensationAccountBody struct {
	LegalEntity string `json:"legalEntity"`
	Account     string `json:"account"`
	Currency    string `json:"currency"`
}

// claimCompensationStandingBody 是一项索赔的赔付全貌。hold 在场就是此刻核定不了，account 与 computation 随之缺席。
type claimCompensationStandingBody struct {
	Claim                claimForCompensationBody      `json:"claim"`
	Hold                 string                        `json:"hold,omitempty"`
	Account              *compensationAccountBody      `json:"account,omitempty"`
	DeclaredValue        *compensationjson.Money       `json:"declaredValue,omitempty"`
	DeclaredValueAbsence string                        `json:"declaredValueAbsence,omitempty"`
	Computation          *compensationjson.Computation `json:"computation,omitempty"`
	Decisions            []claimCompensationBody       `json:"decisions"`
}

func claimCompensationStandingBodyOf(claim domain.CompensatedClaim, standing application.CompensationStanding) claimCompensationStandingBody {
	body := claimCompensationStandingBody{
		Claim: claimForCompensationBody{
			Batch: claim.Batch(), Item: claim.Item(), Reference: standing.Claim.Reference, Customer: standing.Claim.Customer,
			Kind: standing.Claim.Kind, Target: standing.Claim.Target, Liability: standing.Claim.Liability.String(),
			ConclusionVersion: standing.Claim.ConclusionVersion,
		},
		Hold:                 string(standing.Hold),
		DeclaredValueAbsence: string(standing.DeclaredValueAbsence),
		Decisions:            make([]claimCompensationBody, 0, len(standing.Decisions)),
	}
	for _, decision := range standing.Decisions {
		body.Decisions = append(body.Decisions, claimCompensationBodyOf(decision))
	}
	body.DeclaredValue = moneyOrNil(standing.DeclaredValue)
	if standing.Hold == "" {
		body.Account = &compensationAccountBody{
			LegalEntity: standing.Scope.LegalEntity().String(), Account: standing.Scope.Account().String(), Currency: standing.Scope.Currency().String(),
		}
		computation := compensationjson.From(standing.Computation)
		body.Computation = &computation
	}
	return body
}

const (
	outcomeClaimCompensationStanding = "CLAIM_COMPENSATION_STANDING"
	outcomeClaimCompensationsListed  = "CLAIM_COMPENSATIONS_LISTED"
	codeClaimNotFound                = "CLAIM_NOT_FOUND"
)

type claimCompensationStandingResponse struct {
	Outcome     string                        `json:"outcome"`
	LossRefusal string                        `json:"lossRefusal,omitempty"`
	Standing    claimCompensationStandingBody `json:"standing"`
}

// NewQueryClaimCompensationEndpoint 交回一项索赔的赔付全貌（GET /settlement-claim-compensation?batch=&item=，可带 lossCurrency 与
// lossMinor 照填的货损重算）。它只算不落：页面改一次货损就问一次，算法只在服务端有一份。
func NewQueryClaimCompensationEndpoint(intake CatalogueQueryIntake, reader ClaimCompensationStandingReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		asked, err := compensationQueryFrom(request.URL.Query())
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		standing, refusal, err := reader.Standing(request.Context(), query.Scope.Tenant(), asked)
		// 看不见这家客户的，答的与没有这一项相同。
		if errors.Is(err, application.ErrClaimNotFound) || err == nil && !query.Scope.Customers().Sees(standing.Claim.Customer) {
			writeProblem(response, http.StatusNotFound, codeClaimNotFound)
			return
		}
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeJSON(response, http.StatusOK, claimCompensationStandingResponse{
			Outcome: outcomeClaimCompensationStanding, LossRefusal: string(refusal),
			Standing: claimCompensationStandingBodyOf(asked.Claim, standing),
		})
	})
}

func compensationQueryFrom(conditions url.Values) (application.CompensationQuery, error) {
	claim, err := domain.NewCompensatedClaim(conditions.Get("batch"), conditions.Get("item"))
	if err != nil {
		return application.CompensationQuery{}, err
	}
	loss, err := enteredLossFrom(conditions)
	if err != nil {
		return application.CompensationQuery{}, err
	}
	return application.CompensationQuery{Claim: claim, Loss: loss}, nil
}

// enteredLossFrom 取核定的人填的货损；两格都没给就是没填。
func enteredLossFrom(conditions url.Values) (*domain.CompensationMoney, error) {
	currency, minor := strings.TrimSpace(conditions.Get("lossCurrency")), strings.TrimSpace(conditions.Get("lossMinor"))
	if currency == "" && minor == "" {
		return nil, nil
	}
	amount, err := minorFromWord("lossMinor", minor)
	if err != nil {
		return nil, err
	}
	return &domain.CompensationMoney{Currency: currency, AmountMinor: amount}, nil
}

type claimCompensationDecisionResponse struct {
	Outcome  string                         `json:"outcome"`
	Refusal  string                         `json:"refusal,omitempty"`
	Standing *claimCompensationStandingBody `json:"standing,omitempty"`
}

// NewDecideClaimCompensationEndpoint 交回核定口（POST /settlement-claim-compensation-decisions）。定下了 201，其余 200。
func NewDecideClaimCompensationEndpoint(intake ClaimCompensationIntake, decider ClaimCompensationDecider) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeClaimCompensation(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		result, err := decider.DecideClaimCompensation(request.Context(), command)
		if errors.Is(err, application.ErrClaimNotFound) {
			writeProblem(response, http.StatusNotFound, codeClaimNotFound)
			return
		}
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome.String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		status := http.StatusOK
		if result.Outcome == application.ClaimCompensationDecided {
			status = http.StatusCreated
		}
		standing := claimCompensationStandingBodyOf(command.Claim, result.Standing)
		writeJSON(response, status, claimCompensationDecisionResponse{
			Outcome: outcome, Refusal: string(result.Refusal), Standing: &standing,
		})
	})
}

type claimCompensationListResponse struct {
	Outcome       string                  `json:"outcome"`
	Compensations []claimCompensationBody `json:"compensations"`
	Page          cataloguepage.Page      `json:"page"`
	// Facets 给出走到每一步的各有几笔（progress）。
	Facets cataloguepage.Facets `json:"facets,omitempty"`
}

// NewQueryClaimCompensationsEndpoint 交回赔付核定册（GET /settlement-claim-compensations）：财务按「待付款」去付、按「待进对账单」看
// 还欠客户哪几笔。
func NewQueryClaimCompensationsEndpoint(intake CatalogueQueryIntake, reader ports.ClaimCompensationCatalogue) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		pageQuery, err := ports.ClaimCompensationPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListClaimCompensations(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]claimCompensationBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, claimCompensationBodyOf(row))
		}
		writeJSON(response, http.StatusOK, claimCompensationListResponse{
			Outcome: outcomeClaimCompensationsListed, Compensations: bodies, Page: page.Page(query.Limit), Facets: page.Facets,
		})
	})
}
