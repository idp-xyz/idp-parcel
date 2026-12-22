package settlementhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/compensationjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 本文件是应追偿金额的运营入口：看一项追偿该向对方要多少、核定。第几次、核定的人与时刻都由服务端给，载荷里没有。

// OperatorDecisionRecoveryAmount 是核定一项追偿的应追偿金额，改定也是它。
const OperatorDecisionRecoveryAmount OperatorDecision = "RECOVERY_AMOUNT"

// RecoveryAmountPayload 是核定口的线格式。priorDecisions 是核定的人当时看到先前核定过几次，对不上就答 RECOVERY_AMOUNT_STALE。
// currency 空就按默认。loss、reason 与金额的写法同 ClaimCompensationPayload。
type RecoveryAmountPayload struct {
	Matter         string                  `json:"matter"`
	PriorDecisions int                     `json:"priorDecisions"`
	Currency       string                  `json:"currency"`
	Loss           *compensationjson.Money `json:"loss"`
	GoodsMinor     string                  `json:"goodsMinor"`
	FreightMinor   string                  `json:"freightMinor"`
	Reason         string                  `json:"reason"`
}

// RecoveryAmountIntake 译核定口的请求。
type RecoveryAmountIntake interface {
	IntakeRecoveryAmount(ctx context.Context, request *http.Request) (application.DecideRecoveryAmountCommand, error)
}

var _ RecoveryAmountIntake = (*OperatorDecisionIntake)(nil)

// RecoveryAmountDecider 是核定口转交的编排（事务壳在组合根）。
type RecoveryAmountDecider interface {
	DecideRecoveryAmount(ctx context.Context, command application.DecideRecoveryAmountCommand) (application.RecoveryAmountResult, error)
}

// RecoveryAmountStandingReader 是看一项追偿应追偿金额全貌的窄口。
type RecoveryAmountStandingReader interface {
	Standing(ctx context.Context, tenant domain.TenantID, query application.RecoveryAmountQuery) (application.RecoveryAmountStanding, application.LossRefusal, error)
}

func (intake *OperatorDecisionIntake) IntakeRecoveryAmount(ctx context.Context, request *http.Request) (application.DecideRecoveryAmountCommand, error) {
	none := application.DecideRecoveryAmountCommand{}
	var payload RecoveryAmountPayload
	operator, err := intake.followUpPayload(ctx, request, OperatorDecisionRecoveryAmount, &payload)
	if err != nil {
		return none, err
	}
	matter, err := domain.NewRecoveryMatterReference(payload.Matter)
	if err != nil {
		return none, fmt.Errorf("%w: matter: %v", ErrMalformedRequest, err)
	}
	goods, err := minorFromWord("goodsMinor", payload.GoodsMinor)
	if err != nil {
		return none, err
	}
	freight, err := minorFromWord("freightMinor", payload.FreightMinor)
	if err != nil {
		return none, err
	}
	command := application.DecideRecoveryAmountCommand{
		TenantID: operator.Tenant, Matter: matter, PriorDecisions: payload.PriorDecisions, Currency: strings.TrimSpace(payload.Currency),
		GoodsMinor: goods, FreightMinor: freight, Reason: strings.TrimSpace(payload.Reason), DecidedBy: operatorEvidence(operator),
		Customers: operator.Customers,
	}
	if payload.Loss != nil {
		loss := domain.CompensationMoney(*payload.Loss)
		command.Loss = &loss
	}
	return command, nil
}

type recoveryForAmountBody struct {
	Matter       string `json:"matter"`
	Parcel       string `json:"parcel"`
	Kind         string `json:"kind"`
	Counterparty string `json:"counterparty"`
	Agreement    string `json:"agreement,omitempty"`
	Grounds      string `json:"grounds,omitempty"`
	LegalEntity  string `json:"legalEntity"`
}

// recoveryAmountBody 是一次核定。
type recoveryAmountBody struct {
	Sequence     int                          `json:"sequence"`
	Basis        string                       `json:"basis"`
	Currency     string                       `json:"currency"`
	GoodsMinor   string                       `json:"goodsMinor"`
	FreightMinor string                       `json:"freightMinor"`
	TotalMinor   string                       `json:"totalMinor"`
	Reason       string                       `json:"reason,omitempty"`
	DecidedBy    string                       `json:"decidedBy"`
	DecidedAt    string                       `json:"decidedAt"`
	Computation  compensationjson.Computation `json:"computation"`
}

func recoveryAmountBodyOf(amount domain.RecoveryAmount) recoveryAmountBody {
	return recoveryAmountBody{
		Sequence: amount.Sequence(), Basis: amount.Basis(), Currency: amount.Currency().String(),
		GoodsMinor: minorAmount(amount.GoodsMinor()), FreightMinor: minorAmount(amount.FreightMinor()), TotalMinor: minorAmount(amount.TotalMinor()),
		Reason: amount.Reason(), DecidedBy: amount.DecidedBy(), DecidedAt: rfc3339(amount.DecidedAt()),
		Computation: compensationjson.From(amount.Computation()),
	}
}

// recoveryAmountStandingBody 是一项追偿的应追偿金额全貌。hold 在场就是此刻核定不了，computation 随之缺席。paidToCustomer 是对应那项
// 索赔给客户的合计，只给人参照；看不见那家客户的人读到的缺席。
type recoveryAmountStandingBody struct {
	Matter               recoveryForAmountBody         `json:"matter"`
	Hold                 string                        `json:"hold,omitempty"`
	Currency             string                        `json:"currency,omitempty"`
	DeclaredValue        *compensationjson.Money       `json:"declaredValue,omitempty"`
	DeclaredValueAbsence string                        `json:"declaredValueAbsence,omitempty"`
	PaidToCustomer       *compensationjson.Money       `json:"paidToCustomer,omitempty"`
	Computation          *compensationjson.Computation `json:"computation,omitempty"`
	Decisions            []recoveryAmountBody          `json:"decisions"`
}

func recoveryAmountStandingBodyOf(matter domain.RecoveryMatterReference, standing application.RecoveryAmountStanding) recoveryAmountStandingBody {
	body := recoveryAmountStandingBody{
		Matter: recoveryForAmountBody{
			Matter: matter.String(), Parcel: standing.Matter.Parcel, Kind: standing.Matter.Kind, Counterparty: standing.Matter.Counterparty,
			Agreement: standing.Matter.Agreement, Grounds: standing.Matter.Grounds, LegalEntity: standing.Matter.LegalEntity,
		},
		Hold:                 string(standing.Hold),
		Currency:             standing.Currency,
		DeclaredValueAbsence: string(standing.DeclaredValueAbsence),
		Decisions:            make([]recoveryAmountBody, 0, len(standing.Decisions)),
	}
	for _, decision := range standing.Decisions {
		body.Decisions = append(body.Decisions, recoveryAmountBodyOf(decision))
	}
	body.DeclaredValue, body.PaidToCustomer = moneyOrNil(standing.DeclaredValue), moneyOrNil(standing.PaidToCustomer)
	if standing.Hold == "" {
		computation := compensationjson.From(standing.Computation)
		body.Computation = &computation
	}
	return body
}

func moneyOrNil(money domain.CompensationMoney) *compensationjson.Money {
	if money.Currency == "" {
		return nil
	}
	written := compensationjson.Money(money)
	return &written
}

const (
	outcomeRecoveryAmountStanding = "RECOVERY_AMOUNT_STANDING"
	codeRecoveryMatterNotFound    = "RECOVERY_MATTER_NOT_FOUND"
	codeRecoveryCurrencyUnknown   = "RECOVERY_CURRENCY_UNKNOWN"
)

type recoveryAmountStandingResponse struct {
	Outcome     string                     `json:"outcome"`
	LossRefusal string                     `json:"lossRefusal,omitempty"`
	Standing    recoveryAmountStandingBody `json:"standing"`
}

// NewQueryRecoveryAmountEndpoint 交回一项追偿的应追偿金额全貌（GET /settlement-recovery-amount?matter=，可带 currency、lossCurrency 与
// lossMinor 照填的重算）。它只算不落。
func NewQueryRecoveryAmountEndpoint(intake CatalogueQueryIntake, reader RecoveryAmountStandingReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		asked, err := recoveryAmountQueryFrom(request.URL.Query())
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		asked.Customers = query.Scope.Customers()
		standing, refusal, err := reader.Standing(request.Context(), query.Scope.Tenant(), asked)
		switch {
		case errors.Is(err, application.ErrRecoveryMatterNotFound):
			writeProblem(response, http.StatusNotFound, codeRecoveryMatterNotFound)
			return
		case errors.Is(err, application.ErrRecoveryCurrencyUnknown):
			writeProblem(response, http.StatusBadRequest, codeRecoveryCurrencyUnknown)
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeJSON(response, http.StatusOK, recoveryAmountStandingResponse{
			Outcome: outcomeRecoveryAmountStanding, LossRefusal: string(refusal),
			Standing: recoveryAmountStandingBodyOf(asked.Matter, standing),
		})
	})
}

func recoveryAmountQueryFrom(conditions url.Values) (application.RecoveryAmountQuery, error) {
	matter, err := domain.NewRecoveryMatterReference(conditions.Get("matter"))
	if err != nil {
		return application.RecoveryAmountQuery{}, err
	}
	loss, err := enteredLossFrom(conditions)
	if err != nil {
		return application.RecoveryAmountQuery{}, err
	}
	return application.RecoveryAmountQuery{Matter: matter, Currency: strings.TrimSpace(conditions.Get("currency")), Loss: loss}, nil
}

type recoveryAmountDecisionResponse struct {
	Outcome  string                      `json:"outcome"`
	Refusal  string                      `json:"refusal,omitempty"`
	Standing *recoveryAmountStandingBody `json:"standing,omitempty"`
}

// NewDecideRecoveryAmountEndpoint 交回核定口（POST /settlement-recovery-amount-decisions）。定下了 201，其余 200。
func NewDecideRecoveryAmountEndpoint(intake RecoveryAmountIntake, decider RecoveryAmountDecider) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeRecoveryAmount(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		result, err := decider.DecideRecoveryAmount(request.Context(), command)
		if errors.Is(err, application.ErrRecoveryMatterNotFound) {
			writeProblem(response, http.StatusNotFound, codeRecoveryMatterNotFound)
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
		if result.Outcome == application.RecoveryAmountDecided {
			status = http.StatusCreated
		}
		answer := recoveryAmountDecisionResponse{Outcome: outcome, Refusal: string(result.Refusal)}
		// 币种认不出时没有算过，交不出全貌。
		if result.Refusal != application.RecoveryAmountRefusedCurrency {
			standing := recoveryAmountStandingBodyOf(command.Matter, result.Standing)
			answer.Standing = &standing
		}
		writeJSON(response, status, answer)
	})
}
