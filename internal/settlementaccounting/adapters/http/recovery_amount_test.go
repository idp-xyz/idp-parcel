package settlementhttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type recoveryAmountDesk struct {
	standing application.RecoveryAmountStanding
	refusal  application.LossRefusal
	result   application.RecoveryAmountResult
	err      error
	asked    *application.RecoveryAmountQuery
	decided  *application.DecideRecoveryAmountCommand
}

func (desk *recoveryAmountDesk) Standing(
	_ context.Context, _ domain.TenantID, query application.RecoveryAmountQuery,
) (application.RecoveryAmountStanding, application.LossRefusal, error) {
	desk.asked = &query
	return desk.standing, desk.refusal, desk.err
}

func (desk *recoveryAmountDesk) DecideRecoveryAmount(
	_ context.Context, command application.DecideRecoveryAmountCommand,
) (application.RecoveryAmountResult, error) {
	desk.decided = &command
	return desk.result, desk.err
}

func recoveryDecidedOnce(t *testing.T) domain.RecoveryAmount {
	t.Helper()
	matter, matterErr := domain.NewRecoveryMatterReference("RM-1")
	parcel, parcelErr := domain.NewParcelReference("SYN-PARCEL-1")
	counterparty, counterpartyErr := domain.NewRecoveryCounterpartyReference("SYN-HAIYU")
	entity, entityErr := domain.NewLegalEntityReference("SYN-LE-01")
	currency, currencyErr := domain.NewCurrencyCode("USD")
	if err := errors.Join(matterErr, parcelErr, counterpartyErr, entityErr, currencyErr); err != nil {
		t.Fatal(err)
	}
	amount, err := domain.DecideRecoveryAmount(domain.RecoveryAmountDecision{
		Matter: matter, Parcel: parcel, Counterparty: counterparty, Basis: "SYN-AGREEMENT-1/v2", LegalEntity: entity, Currency: currency,
		GoodsMinor: 4000, FreightMinor: 900, Computation: domain.CompensationComputation{Currency: "USD", GoodsMinor: 4000, GoodsKnown: true},
		Reason: "运费照来函", DecidedBy: "SYN-OPERATOR", DecidedAt: time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC),
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return amount
}

// Covers: 看应追偿金额——核定不了时只说为什么；算得出来时金额一律是整数串，给客户的那一笔只作参照；照填的币种与损失按查询参数带给编排。
func TestTheRecoveryAmountStandingSaysHowItIsComputed(t *testing.T) {
	matter := ports.RecoveryForAmount{
		Parcel: "SYN-PARCEL-1", Kind: "LOSS", Counterparty: "SYN-HAIYU", Agreement: "SYN-AGREEMENT-1/v2", LegalEntity: "SYN-LE-01",
	}
	desk := &recoveryAmountDesk{standing: application.RecoveryAmountStanding{Matter: matter, Hold: application.RecoveryAmountHoldCurrency}}
	endpoint := settlementhttp.NewQueryRecoveryAmountEndpoint(grantedIntake(), desk)
	const path = "/settlement-recovery-amount?matter=RM-1"
	response := serveGet(endpoint, path)
	answer := answerOf(t, response)
	standing, _ := answer["standing"].(map[string]any)
	if response.Code != http.StatusOK || answer["outcome"] != "RECOVERY_AMOUNT_STANDING" || standing["hold"] != "CURRENCY_REQUIRED" ||
		standing["computation"] != nil || standing["paidToCustomer"] != nil || desk.asked.Loss != nil || desk.asked.Currency != "" {
		t.Fatalf("核定不了 = %d %v", response.Code, answer)
	}
	if decisions, _ := standing["decisions"].([]any); decisions == nil || len(decisions) != 0 {
		t.Fatalf("没核定过时 decisions = %v，want 空列表", standing["decisions"])
	}

	desk.standing = application.RecoveryAmountStanding{
		Matter: matter, Currency: "USD", PaidToCustomer: domain.CompensationMoney{Currency: "USD", AmountMinor: 4900},
		Computation: domain.CompensationComputation{Currency: "USD", GoodsMinor: 4000, GoodsKnown: true},
		Decisions:   []domain.RecoveryAmount{recoveryDecidedOnce(t)},
	}
	desk.refusal = application.LossOverDeclared
	answer = answerOf(t, serveGet(endpoint, path+"&currency=USD&lossCurrency=CNY&lossMinor=37000"))
	standing = answer["standing"].(map[string]any)
	decision := standing["decisions"].([]any)[0].(map[string]any)
	if answer["lossRefusal"] != "OVER_DECLARED" || desk.asked.Currency != "USD" ||
		*desk.asked.Loss != (domain.CompensationMoney{Currency: "CNY", AmountMinor: 37000}) ||
		standing["matter"].(map[string]any)["agreement"] != "SYN-AGREEMENT-1/v2" ||
		standing["computation"].(map[string]any)["goodsMinor"] != "4000" ||
		standing["paidToCustomer"].(map[string]any)["amountMinor"] != "4900" ||
		decision["totalMinor"] != "4900" || decision["sequence"] != 1.0 || decision["basis"] != "SYN-AGREEMENT-1/v2" {
		t.Fatalf("算得出来 = %v，问的 %+v", answer, desk.asked)
	}

	for _, broken := range []string{"", "?matter=RM-1&lossCurrency=CNY", "?matter=RM-1&lossCurrency=CNY&lossMinor=1.5"} {
		if response := serveGet(endpoint, "/settlement-recovery-amount"+broken); response.Code != http.StatusBadRequest {
			t.Errorf("%q = %d，want 400", broken, response.Code)
		}
	}
	for err, want := range map[error]struct {
		status int
		code   string
	}{
		application.ErrRecoveryMatterNotFound:  {http.StatusNotFound, "RECOVERY_MATTER_NOT_FOUND"},
		application.ErrRecoveryCurrencyUnknown: {http.StatusBadRequest, "RECOVERY_CURRENCY_UNKNOWN"},
		errors.New("库不通"):                      {http.StatusInternalServerError, "NO_ANSWER_FORMED"},
	} {
		desk.err = err
		if response := serveGet(endpoint, path); response.Code != want.status || problemCode(t, response) != want.code {
			t.Errorf("%v = %d %s", err, response.Code, response.Body.String())
		}
	}
}

// Covers: 核定口——按自己那一种决定认证，人与租户取认证结果；定下了 201，没定下 200 带为什么；币种认不出时没算过，不带全貌。
func TestDecidingARecoveryAmountRecordsTheOperator(t *testing.T) {
	var asked []settlementhttp.OperatorDecision
	desk := &recoveryAmountDesk{result: application.RecoveryAmountResult{
		Outcome: application.RecoveryAmountDecided, Standing: application.RecoveryAmountStanding{Currency: "USD", Decisions: []domain.RecoveryAmount{recoveryDecidedOnce(t)}},
	}}
	endpoint := settlementhttp.NewDecideRecoveryAmountEndpoint(operatorDecisionIntakeForTest(t, decisionAuthenticator{asked: &asked}), desk)
	post := func(body string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, commandRequest(body))
		return response
	}
	const body = `{"matter":"RM-1","priorDecisions":0,"currency":" USD ","loss":{"currency":"CNY","amountMinor":"37000"},
		"goodsMinor":"4000","freightMinor":"900","reason":" 运费照来函 "}`
	response := post(body)
	if answer := answerOf(t, response); response.Code != http.StatusCreated || answer["outcome"] != "RECOVERY_AMOUNT_DECIDED" || answer["standing"] == nil {
		t.Fatalf("定下了 = %d %v", response.Code, answer)
	}
	got := desk.decided
	if len(asked) != 1 || asked[0] != settlementhttp.OperatorDecisionRecoveryAmount || got.TenantID.String() != clientTenant ||
		got.Matter.String() != "RM-1" || got.Currency != "USD" || got.GoodsMinor != 4000 || got.FreightMinor != 900 || got.Reason != "运费照来函" ||
		got.DecidedBy != "OPERATOR/https://id.syn.example/dex#SYN-FINANCE-01" || *got.Loss != (domain.CompensationMoney{Currency: "CNY", AmountMinor: 37000}) {
		t.Fatalf("交给编排的 = %+v，问的决定 %v", got, asked)
	}

	desk.result = application.RecoveryAmountResult{Outcome: application.RecoveryAmountRefused, Refusal: application.RecoveryAmountRefusedReason}
	if answer := answerOf(t, post(body)); answer["outcome"] != "NOT_ACCEPTED" || answer["refusal"] != "REASON_REQUIRED" || answer["standing"] == nil {
		t.Fatalf("没说理由 = %v", answer)
	}
	desk.result.Refusal = application.RecoveryAmountRefusedCurrency
	if answer := answerOf(t, post(body)); answer["refusal"] != "CURRENCY_UNKNOWN" || answer["standing"] != nil {
		t.Fatalf("币种认不出 = %v", answer)
	}
	for name, change := range map[string][2]string{
		"金额是数字不是串": {`"goodsMinor":"4000"`, `"goodsMinor":4000`},
		"没说哪一项":    {`"matter":"RM-1"`, `"matter":" "`},
		"自己报了是谁定的": {`"priorDecisions":0`, `"priorDecisions":0,"decidedBy":"SYN-X"`},
	} {
		if response := post(strings.Replace(body, change[0], change[1], 1)); response.Code != http.StatusBadRequest {
			t.Errorf("%s = %d %s，want 400", name, response.Code, response.Body.String())
		}
	}
	desk.err = application.ErrRecoveryMatterNotFound
	if response := post(body); response.Code != http.StatusNotFound || problemCode(t, response) != "RECOVERY_MATTER_NOT_FOUND" {
		t.Fatalf("没有这一项 = %d %s", response.Code, response.Body.String())
	}
}
