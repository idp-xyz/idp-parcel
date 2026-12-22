package settlementhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type compensationDesk struct {
	standing application.CompensationStanding
	refusal  application.LossRefusal
	result   application.ClaimCompensationResult
	err      error
	asked    *application.CompensationQuery
	decided  *application.DecideClaimCompensationCommand
	listed   *cataloguepage.Query
	rows     []ports.ClaimCompensationStanding
}

func (desk *compensationDesk) Standing(
	_ context.Context, _ domain.TenantID, query application.CompensationQuery,
) (application.CompensationStanding, application.LossRefusal, error) {
	desk.asked = &query
	return desk.standing, desk.refusal, desk.err
}

func (desk *compensationDesk) DecideClaimCompensation(
	_ context.Context, command application.DecideClaimCompensationCommand,
) (application.ClaimCompensationResult, error) {
	desk.decided = &command
	return desk.result, desk.err
}

func (desk *compensationDesk) ListClaimCompensations(
	_ context.Context, _ domain.TenantID, _ domain.CustomerVisibility, _ int, query cataloguepage.Query,
) (cataloguepage.Result[ports.ClaimCompensationStanding], error) {
	desk.listed = &query
	return cataloguepage.Result[ports.ClaimCompensationStanding]{Rows: desk.rows, Total: int64(len(desk.rows))}, desk.err
}

func compensationScope(t *testing.T) domain.SettlementScope {
	t.Helper()
	entity, entityErr := domain.NewLegalEntityReference("SYN-LE-01")
	account, accountErr := domain.NewSettlementAccountID("SYN-ACCOUNT-01")
	currency, currencyErr := domain.NewCurrencyCode("USD")
	scope, err := domain.NewSettlementScope(entity, account, currency)
	if err = errors.Join(entityErr, accountErr, currencyErr, err); err != nil {
		t.Fatal(err)
	}
	return scope
}

func decidedOnce(t *testing.T) ports.ClaimCompensationStanding {
	t.Helper()
	claim, claimErr := domain.NewCompensatedClaim("SYN-BATCH-1", "SYN-ITEM-1")
	id, idErr := domain.NewClaimCompensationID("SYN-COMP-1")
	parcel, parcelErr := domain.NewParcelReference("SYN-PARCEL-1")
	if err := errors.Join(claimErr, idErr, parcelErr); err != nil {
		t.Fatal(err)
	}
	compensation, _, err := domain.DecideClaimCompensation(domain.ClaimCompensationDecision{
		ID: id, Claim: claim, Reference: "CLM-1", Customer: "customer-1", Parcel: parcel, ConclusionVersion: 1, Liability: domain.ClaimLiabilityEstablished, Scope: compensationScope(t),
		GoodsMinor: 4000, FreightMinor: 900, Method: domain.CompensationPayout, Computation: domain.CompensationComputation{Currency: "USD"},
		Reason: "照凭据核定", DecidedBy: "SYN-OPERATOR", DecidedAt: time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC),
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return ports.ClaimCompensationStanding{
		EarlierCompensation: domain.EarlierCompensation{Compensation: compensation}, Progress: ports.CompensationAwaitingPayment,
	}
}

func answerOf(t *testing.T, response *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var answer map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		t.Fatalf("响应不是 JSON：%v %s", err, response.Body.String())
	}
	return answer
}

// Covers: 看全貌——核定不了时只说为什么，不给账户也不给算法；算得出来时金额一律是整数串；照填的货损重算按查询参数带给编排。
func TestTheCompensationStandingSaysWhyItCannotBeDecidedOrHowItIsComputed(t *testing.T) {
	desk := &compensationDesk{standing: application.CompensationStanding{
		Claim: ports.ClaimForCompensation{Reference: "SYN-CLM-1", Kind: "LOSS", Target: "SYN-PARCEL-1", Liability: domain.ClaimLiabilityPending},
		Hold:  application.CompensationHold("LIABILITY_PENDING"),
	}}
	endpoint := settlementhttp.NewQueryClaimCompensationEndpoint(grantedIntake(), desk)
	const path = "/settlement-claim-compensation?batch=SYN-BATCH-1&item=SYN-ITEM-1"
	response := serveGet(endpoint, path)
	answer := answerOf(t, response)
	standing, _ := answer["standing"].(map[string]any)
	if response.Code != http.StatusOK || answer["outcome"] != "CLAIM_COMPENSATION_STANDING" || standing["hold"] != "LIABILITY_PENDING" ||
		standing["account"] != nil || standing["computation"] != nil || desk.asked.Loss != nil {
		t.Fatalf("核定不了 = %d %v", response.Code, answer)
	}
	if decisions, _ := standing["decisions"].([]any); decisions == nil || len(decisions) != 0 {
		t.Fatalf("没核定过时 decisions = %v，want 空列表", standing["decisions"])
	}

	desk.standing.Hold, desk.standing.Scope = "", compensationScope(t)
	desk.standing.Computation = domain.CompensationComputation{Currency: "USD", GoodsMinor: 4000, GoodsKnown: true, Blocks: []domain.CompensationBlock{domain.CompensationFreightShared}}
	desk.standing.Decisions = []ports.ClaimCompensationStanding{decidedOnce(t)}
	desk.refusal = application.LossOverDeclared
	answer = answerOf(t, serveGet(endpoint, path+"&lossCurrency=CNY&lossMinor=37000"))
	standing = answer["standing"].(map[string]any)
	computation, _ := standing["computation"].(map[string]any)
	decision := standing["decisions"].([]any)[0].(map[string]any)
	if answer["lossRefusal"] != "OVER_DECLARED" || *desk.asked.Loss != (domain.CompensationMoney{Currency: "CNY", AmountMinor: 37000}) ||
		computation["goodsMinor"] != "4000" || computation["freightMinor"] != nil || computation["blocks"].([]any)[0] != "FREIGHT_SHARED" || standing["account"].(map[string]any)["account"] != "SYN-ACCOUNT-01" ||
		decision["totalMinor"] != "4900" || decision["entryMinor"] != "4900" || decision["progress"] != "AWAITING_PAYMENT" || decision["method"] != "PAYOUT" {
		t.Fatalf("算得出来 = %v，问的货损 %+v", answer, desk.asked.Loss)
	}

	for _, broken := range []string{"?item=SYN-ITEM-1", "?batch=SYN-BATCH-1", "?batch=B&item=I&lossCurrency=CNY", "?batch=B&item=I&lossCurrency=CNY&lossMinor=1.5"} {
		if response := serveGet(endpoint, "/settlement-claim-compensation"+broken); response.Code != http.StatusBadRequest {
			t.Errorf("%s = %d，want 400", broken, response.Code)
		}
	}
	desk.err = application.ErrClaimNotFound
	if response := serveGet(endpoint, path); response.Code != http.StatusNotFound || problemCode(t, response) != "CLAIM_NOT_FOUND" {
		t.Fatalf("查无此项 = %d %s", response.Code, response.Body.String())
	}
}

// Covers: 核定口——按自己那一种决定认证，人与租户取认证结果；定下了 201，没定下 200 带为什么；金额不成整数、处理方式认不出都是坏报文。
func TestDecidingACompensationRecordsTheOperatorAndAnswersByOutcome(t *testing.T) {
	var asked []settlementhttp.OperatorDecision
	intake := operatorDecisionIntakeForTest(t, decisionAuthenticator{asked: &asked})
	desk := &compensationDesk{result: application.ClaimCompensationResult{
		Outcome: application.ClaimCompensationDecided, Standing: application.CompensationStanding{Scope: compensationScope(t),
			Decisions: []ports.ClaimCompensationStanding{decidedOnce(t)}},
	}}
	endpoint := settlementhttp.NewDecideClaimCompensationEndpoint(intake, desk)
	post := func(body string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, commandRequest(body))
		return response
	}
	const body = `{"claimBatch":"SYN-BATCH-1","claimItem":"SYN-ITEM-1","conclusionVersion":1,"priorDecisions":0,
		"loss":{"currency":"CNY","amountMinor":"37000"},"goodsMinor":"4000","freightMinor":"900","method":"PAYOUT","reason":" 照凭据核定 "}`
	response := post(body)
	if answer := answerOf(t, response); response.Code != http.StatusCreated || answer["outcome"] != "COMPENSATION_DECIDED" {
		t.Fatalf("定下了 = %d %v", response.Code, answer)
	}
	got := desk.decided
	if len(asked) != 1 || asked[0] != settlementhttp.OperatorDecisionClaimCompensation || got.TenantID.String() != clientTenant ||
		got.DecidedBy != "OPERATOR/https://id.syn.example/dex#SYN-FINANCE-01" || got.GoodsMinor != 4000 || got.FreightMinor != 900 ||
		got.Method != domain.CompensationPayout || got.Reason != "照凭据核定" || *got.Loss != (domain.CompensationMoney{Currency: "CNY", AmountMinor: 37000}) {
		t.Fatalf("交给编排的 = %+v，问的决定 %v", got, asked)
	}

	desk.result = application.ClaimCompensationResult{Outcome: application.ClaimCompensationRefused, Refusal: application.CompensationRefusedReason}
	response = post(body)
	if answer := answerOf(t, response); response.Code != http.StatusOK || answer["outcome"] != "NOT_ACCEPTED" || answer["refusal"] != "REASON_REQUIRED" {
		t.Fatalf("没定下 = %d %v", response.Code, answer)
	}
	for name, change := range map[string][2]string{
		"金额是数字不是串": {`"goodsMinor":"4000"`, `"goodsMinor":4000`}, "金额带小数": {`"goodsMinor":"4000"`, `"goodsMinor":"40.00"`},
		"处理方式认不出": {`"PAYOUT"`, `"CASH"`}, "没说哪一项": {`"claimItem":"SYN-ITEM-1"`, `"claimItem":""`},
		"自己报了是谁定的": {`"priorDecisions":0`, `"priorDecisions":0,"decidedBy":"SYN-X"`},
	} {
		if response := post(strings.Replace(body, change[0], change[1], 1)); response.Code != http.StatusBadRequest {
			t.Errorf("%s = %d %s，want 400", name, response.Code, response.Body.String())
		}
	}
	desk.err = application.ErrClaimNotFound
	if response := post(body); response.Code != http.StatusNotFound || problemCode(t, response) != "CLAIM_NOT_FOUND" {
		t.Fatalf("查无此项 = %d %s", response.Code, response.Body.String())
	}
}

// Covers: 核定册——筛选条件原样交给读口，认不出的条件是坏请求。
func TestTheCompensationListPassesItsFiltersThrough(t *testing.T) {
	desk := &compensationDesk{rows: []ports.ClaimCompensationStanding{decidedOnce(t)}}
	endpoint := settlementhttp.NewQueryClaimCompensationsEndpoint(grantedIntake(), desk)
	response := serveGet(endpoint, "/settlement-claim-compensations?progress=AWAITING_PAYMENT&method=PAYOUT&q=SYN&pageSize=20")
	answer := answerOf(t, response)
	rows, _ := answer["compensations"].([]any)
	if response.Code != http.StatusOK || answer["outcome"] != "CLAIM_COMPENSATIONS_LISTED" || len(rows) != 1 || desk.listed == nil {
		t.Fatalf("列表 = %d %v", response.Code, answer)
	}
	if row := rows[0].(map[string]any); row["compensation"] != "SYN-COMP-1" || row["item"] != "SYN-ITEM-1" || row["currency"] != "USD" {
		t.Fatalf("一行 = %v", row)
	}
	if response := serveGet(endpoint, "/settlement-claim-compensations?progress=SOMEDAY"); response.Code != http.StatusBadRequest {
		t.Fatalf("认不出的进展 = %d", response.Code)
	}
}
