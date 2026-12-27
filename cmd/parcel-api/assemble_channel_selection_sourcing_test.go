package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pscommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件对真实 PostgreSQL 证渠道择优取数登记与并列裁决在组合根上的接法：登记口、查看口与裁决口按各自的授予进，生产装配
// 的择优从登记册上取租户取值。合成标识只记 `S`。

const selectionOperatorEvidence = "OPERATOR/https://id.syn.example/dex#SYN-OPERATOR-01"

// selectionIntakes 交回按给定决定种类授予的运营决定 Intake（租户 SYN-TENANT-01）。
func selectionIntakes(t *testing.T, db *bentopg.DB, admitted []accessidentity.DecisionKind) func(kinds ...accessidentity.DecisionKind) *shipmenthttp.OperatorDecisionIntake {
	t.Helper()
	registerOperationDecisionAdmission(t, db, isolatedSelfAuthority, admitted...)
	admission, err := buildAdmissionScope(db, isolatedSelfAuthority)
	if err != nil {
		t.Fatal(err)
	}
	return func(kinds ...accessidentity.DecisionKind) *shipmenthttp.OperatorDecisionIntake {
		t.Helper()
		minter, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: kinds}, admission)
		if err != nil {
			t.Fatal(err)
		}
		decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, operatorChannelParcels{})
		if err != nil {
			t.Fatal(err)
		}
		return decisions.shipment
	}
}

// selectionPost 打一口并把答复译成松散的键值；状态码不对即失败。
func selectionPost(t *testing.T, endpoint http.Handler, method, body string, status int) map[string]any {
	t.Helper()
	request := httptest.NewRequest(method, "/", strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer presented.operator.token")
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, request)
	if response.Code != status {
		t.Fatalf("答 %d %s，want %d", response.Code, response.Body.String(), status)
	}
	var got map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
		t.Fatalf("译响应：%v（%s）", err, response.Body.String())
	}
	return got
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优取数登记」——持登记授予的人登一个商业范围的取数，再登即新修订，查看口
// 列每个范围的最新一条；只持经办授予的人登不了；缺格的登记是坏报文。生产装配的择优照登记取租户取值：范围没登时停在
// 约束未配置，登了之后约束那一问过了，停到下一格（产品—渠道映射没登）。
func TestTheProductionSelectionReadsItsTenantValuesFromTheRegisteredSourcing(t *testing.T) {
	db := labelChannelTestDB(t)
	operation, registration := accessidentity.DecisionLabelTransactionOperation, accessidentity.DecisionChannelSelectionSourcingRegistration
	intakesFor := selectionIntakes(t, db, []accessidentity.DecisionKind{operation, registration})
	chain, err := buildLabelChannelOrchestration(db)
	if err != nil {
		t.Fatalf("装配面单渠道链：%v", err)
	}
	command := labelChannelCommand(t, "SYN-TENANT-01", "SYN-LT-SOURCING-1")

	if _, err := chain.Flow.Establish(t.Context(), command); !errors.Is(err, pscommercial.ErrChannelConstraintNotConfigured) {
		t.Fatalf("范围没登：%v，want ErrChannelConstraintNotConfigured", err)
	}

	body := `{"scope":"SYN-SCOPE-LC28","constraint":"UNCONSTRAINED","pricingScope":"SYN-PRICING-SCOPE-LABEL-BUY",` +
		`"candidates":[{"candidate":"SYN-CAND-LC28-A","authorization":"SYN-AUTH-A","agreement":"SYN-AGREEMENT-A","agreementVersion":"v1","buyPlan":"SYN-PLAN-A","buyPlanVersion":"v1"}]}`
	selectionPost(t, shipmenthttp.NewRegisterChannelSelectionSourcingEndpoint(intakesFor(operation), chain.SourcingRegistrar), http.MethodPost, body, http.StatusForbidden)
	register := shipmenthttp.NewRegisterChannelSelectionSourcingEndpoint(intakesFor(registration), chain.SourcingRegistrar)
	selectionPost(t, register, http.MethodPost, strings.Replace(body, `"pricingScope":"SYN-PRICING-SCOPE-LABEL-BUY",`, `"pricingScope":"SYN-PRICING-SCOPE-LABEL-BUY","grantee":"SYN-PARTY-OPERATOR",`, 1), http.StatusBadRequest)
	selectionPost(t, register, http.MethodPost, strings.Replace(body, `"UNCONSTRAINED"`, `"CONSTRAINED"`, 1), http.StatusBadRequest)
	first := selectionPost(t, register, http.MethodPost, body, http.StatusCreated)
	sourcing, _ := first["sourcing"].(map[string]any)
	if first["outcome"] != "REGISTERED" || sourcing["revision"] != float64(1) || sourcing["registeredBy"] != selectionOperatorEvidence {
		t.Fatalf("登记 = %v", first)
	}
	// 再登那一次两格版本都不给：随协议换版、随价卡调价，查看口上这两键不出现。
	following := strings.NewReplacer(`"agreementVersion":"v1",`, "", `,"buyPlanVersion":"v1"`, "").Replace(body)
	second := selectionPost(t, register, http.MethodPost,
		strings.Replace(following, `"constraint":"UNCONSTRAINED"`, `"constraint":"CONSTRAINED","allowedChannels":["SYN-CAND-LC28-A"]`, 1), http.StatusCreated)
	if revised, _ := second["sourcing"].(map[string]any); revised["revision"] != float64(2) || revised["constraint"] != "CONSTRAINED" {
		t.Fatalf("再登 = %v", second)
	}

	// 查看口挂操作者查阅读：租户取自信封（册上把这个操作者绑在本用例的租户上）。
	minter, err := buildOperatorMinter(acceptingVerifier{}, tenantOperationsReaderRegister{tenant: "SYN-TENANT-01"}, admissionScopeUnset())
	if err != nil {
		t.Fatalf("构造查阅读铸造器：%v", err)
	}
	reads, err := buildOperatorRegistryIntakes(minter)
	if err != nil {
		t.Fatalf("构造查阅读 Intake：%v", err)
	}
	listed := selectionPost(t, shipmenthttp.NewQueryChannelSelectionSourcingsEndpoint(reads.shipmentOperationsRead, chain.Sourcings), http.MethodGet, "", http.StatusOK)
	rows, _ := listed["rows"].([]any)
	if listed["outcome"] != "CHANNEL_SELECTION_SOURCINGS_LISTED" || len(rows) != 1 {
		t.Fatalf("查看 = %v", listed)
	}
	if row, _ := rows[0].(map[string]any); row["scope"] != "SYN-SCOPE-LC28" || row["revision"] != float64(2) || row["pricingScope"] != "SYN-PRICING-SCOPE-LABEL-BUY" {
		t.Fatalf("查看的那一条 = %v", rows[0])
	}
	if row, _ := rows[0].(map[string]any); row != nil {
		candidates, _ := row["candidates"].([]any)
		candidate, _ := candidates[0].(map[string]any)
		_, pinnedAgreement := candidate["agreementVersion"]
		_, pinnedPlan := candidate["buyPlanVersion"]
		if candidate["agreement"] != "SYN-AGREEMENT-A" || pinnedAgreement || pinnedPlan {
			t.Fatalf("随换版的候选 = %v", candidate)
		}
	}

	_, err = chain.Flow.Establish(t.Context(), command)
	if !errors.Is(err, shipmentapp.ErrChannelSelectionStopped) || errors.Is(err, pscommercial.ErrChannelConstraintNotConfigured) ||
		!errors.Is(err, pscommercial.ErrProductChannelMappingNotRegistered) {
		t.Fatalf("范围登了之后：%v，want 约束那一问已过、停在产品—渠道映射没登", err)
	}
}

// Covers: dox/contexts/parcel-shipment.md 渠道择优——最低价并列时择优建立答并列、不建立；持并列裁决授予的人点名并列中的
// 一条并给依据，按点名的那一条建立交易，裁决记下所裁的决定、候选、依据与裁的人；同一笔交易再投读回原来那一笔、不多记
// 裁决。只持经办授予的人裁不了；不带依据是坏报文；点名的不在并列之中、这一次没有并列，各答各的格、不建立。
func TestATiedSelectionIsEstablishedThroughATieRuling(t *testing.T) {
	db := labelChannelTestDB(t)
	operation, ruling := accessidentity.DecisionLabelTransactionOperation, accessidentity.DecisionLabelChannelTieRuling
	intakesFor := selectionIntakes(t, db, []accessidentity.DecisionKind{operation, ruling})
	priced := func(id, amount string) shipmentdomain.ChannelCandidateCost {
		t.Helper()
		cost, err := pricedChannelCandidate(t, id, amount, "SYN-EVAL-"+id).WithRate(mustValue(t, shipmentdomain.NewChannelRateReference, "SYN-BUY-PLAN-"+id+"/v1"))
		if err != nil {
			t.Fatal(err)
		}
		return cost
	}
	chainOf := func(costs ...shipmentdomain.ChannelCandidateCost) labelChannelOrchestration {
		t.Helper()
		candidates := make([]shipmentdomain.ChannelCandidateID, 0, len(costs))
		for _, cost := range costs {
			candidates = append(candidates, cost.Candidate())
		}
		chain, err := buildLabelChannelOrchestrationWith(db, labelChannelSeams{
			Assembly:   labelChannelAssemblyDouble{candidates: candidates},
			Costs:      labelChannelCostsDouble{costs: costs},
			Translator: labelChannelTranslatorDouble{basis: labelChannelBasis(t)},
		})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		return chain
	}
	tied := chainOf(priced("SYN-CAND-TIE-A", "9.00"), priced("SYN-CAND-TIE-B", "9.00"), priced("SYN-CAND-TIE-C", "12.00"))
	now := systemClock{}.Now
	rulingBody := func(transaction, candidate, basis string) string {
		return `{"transaction":"` + transaction + `","parcels":["SYN-PARCEL-TIE-1"],"scope":"SYN-SCOPE-TIE","mapping":"SYN-MAPPING-TIE","candidate":"` + candidate + `","basis":"` + basis + `"}`
	}
	count := func(query string) int {
		t.Helper()
		querier, err := db.ReadExecutor(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		var rows int
		if err := querier.QueryRow(t.Context(), query).Scan(&rows); err != nil {
			t.Fatalf("%s：%v", query, err)
		}
		return rows
	}

	establish := shipmenthttp.NewEstablishSelectedLabelTransactionEndpoint(intakesFor(operation), tied.Operator, now)
	if got := selectionPost(t, establish, http.MethodPost, `{"transaction":"SYN-LT-TIE-1","parcels":["SYN-PARCEL-TIE-1"],"scope":"SYN-SCOPE-TIE","mapping":"SYN-MAPPING-TIE"}`, http.StatusOK); got["outcome"] != "SELECTION_TIED" {
		t.Fatalf("并列时择优建立 = %v", got)
	} else if shown, err := json.Marshal(got["selectionDecision"]); err != nil || bytes.Contains(shown, []byte(`"cost"`)) {
		t.Fatalf("出面单的答复带了采购成本：%s，%v", shown, err)
	}

	selectionPost(t, shipmenthttp.NewRuleLabelChannelTieEndpoint(intakesFor(operation), tied.Operator, now), http.MethodPost,
		rulingBody("SYN-LT-TIE-1", "SYN-CAND-TIE-B", "SYN-BASIS-CAPACITY"), http.StatusForbidden)
	rule := shipmenthttp.NewRuleLabelChannelTieEndpoint(intakesFor(ruling), tied.Operator, now)
	selectionPost(t, rule, http.MethodPost, rulingBody("SYN-LT-TIE-1", "SYN-CAND-TIE-B", " "), http.StatusBadRequest)
	if got := selectionPost(t, rule, http.MethodPost, rulingBody("SYN-LT-TIE-1", "SYN-CAND-TIE-C", "SYN-BASIS-CAPACITY"), http.StatusOK); got["outcome"] != "RULED_CANDIDATE_NOT_TIED" {
		t.Fatalf("点名落选的候选 = %v", got)
	}
	if rulings := count(`SELECT count(*) FROM parcel_shipment.channel_tie_ruling`); rulings != 0 {
		t.Fatalf("没成立的裁决落了 %d 条", rulings)
	}

	ruled := selectionPost(t, rule, http.MethodPost, rulingBody("SYN-LT-TIE-1", "SYN-CAND-TIE-B", "SYN-BASIS-CAPACITY"), http.StatusCreated)
	establishment, _ := ruled["establishment"].(map[string]any)
	if ruled["outcome"] != "ESTABLISHED" || ruled["selectedCandidate"] != "SYN-CAND-TIE-B" || establishment["outcome"] != "APPLIED" {
		t.Fatalf("裁定并建立 = %v", ruled)
	}
	if rulings := count(`SELECT count(*) FROM parcel_shipment.channel_tie_ruling AS ruling
		JOIN parcel_shipment.channel_selection_decision AS decision
		  ON decision.tenant_id = ruling.tenant_id AND decision.decision_id = ruling.decision_id
		WHERE ruling.tenant_id = 'SYN-TENANT-01' AND ruling.candidate = 'SYN-CAND-TIE-B' AND ruling.basis = 'SYN-BASIS-CAPACITY'
		  AND ruling.ruled_by = '` + selectionOperatorEvidence + `' AND decision.conclusion = 'TIED'`); rulings != 1 {
		t.Fatalf("挂在并列决定上的裁决 = %d 条，want 1", rulings)
	}
	if got := selectionPost(t, rule, http.MethodPost, rulingBody("SYN-LT-TIE-1", "SYN-CAND-TIE-B", "SYN-BASIS-CAPACITY"), http.StatusOK); got["outcome"] != "ESTABLISHED" {
		t.Fatalf("同一笔交易再投 = %v", got)
	}
	if rulings := count(`SELECT count(*) FROM parcel_shipment.channel_tie_ruling`); rulings != 1 {
		t.Fatalf("再投之后裁决 = %d 条，want 1", rulings)
	}

	unique := chainOf(priced("SYN-CAND-TIE-A", "9.00"), priced("SYN-CAND-TIE-B", "9.50"))
	withoutTie := shipmenthttp.NewRuleLabelChannelTieEndpoint(intakesFor(ruling), unique.Operator, now)
	if got := selectionPost(t, withoutTie, http.MethodPost, rulingBody("SYN-LT-TIE-2", "SYN-CAND-TIE-B", "SYN-BASIS-CAPACITY"), http.StatusOK); got["outcome"] != "RULING_WITHOUT_TIE" {
		t.Fatalf("没有并列时的裁决 = %v", got)
	}
	if transactions := count(`SELECT count(*) FROM parcel_shipment.label_transaction WHERE label_transaction_id = 'SYN-LT-TIE-2'`); transactions != 0 {
		t.Fatalf("没有并列的裁决建立了 %d 笔交易", transactions)
	}
}
