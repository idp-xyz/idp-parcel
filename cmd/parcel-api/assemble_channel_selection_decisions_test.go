package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	shipmentports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

var channelSelectionDecidedAt = time.Date(2026, 9, 4, 19, 0, 0, 0, time.UTC)

// Covers: `/channel-selection-decisions` 的读口是登记册本尊（票 label-channel/23）——择优编排那一半写进去的
// 决定，查阅端点这一半在真实 PostgreSQL 上读得出来：并列冲突列表只列 TIED、按标识取回逐候选四格与出局因由、
// 别的标识答 404 单一 code。同一只读口挂未配置 Intake 时照旧 403（ADR-0055）：读口接真不改变准入。测试输入
// 是隔离合成，只记 `S`，不进生产装配。
func TestTheWiredChannelSelectionDecisionReadAnswersHonestlyAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	reader, err := buildChannelSelectionDecisionRead(db)
	if err != nil {
		t.Fatalf("装配读口：%v", err)
	}
	registry, err := pspostgres.NewChannelSelectionDecisions(db)
	if err != nil {
		t.Fatalf("构造决定登记册：%v", err)
	}

	tenant := "SYN-TENANT-LC23"
	subject := channelSelectionSubject(t, "SYN-SCOPE-LC23", "SYN-MAPPING-LC23")
	tied := channelSelectionDecision(t, "SYN-CSDN-LC23-TIED", tenant, subject, channelSelectionDecidedAt,
		pricedChannelCandidate(t, "SYN-CAND-A", "10.00", "SYN-EVAL-A"),
		pricedChannelCandidate(t, "SYN-CAND-B", "10.00", "SYN-EVAL-B"),
		unpriceableChannelCandidate(t, "SYN-CAND-C", shipmentdomain.ChannelCostPendingEvidence),
	)
	resolved := channelSelectionDecision(t, "SYN-CSDN-LC23-RESOLVED", tenant, subject, channelSelectionDecidedAt.Add(time.Hour),
		pricedChannelCandidate(t, "SYN-CAND-A", "9.00", "SYN-EVAL-A2"),
		pricedChannelCandidate(t, "SYN-CAND-B", "10.00", "SYN-EVAL-B2"),
	)
	// 闭包只做 IO 并回 error，断言留在闭包外（判据同其余 assemble_*_test）。
	for _, decision := range []shipmentdomain.ChannelSelectionDecision{tied, resolved} {
		var appended shipmentports.ChannelSelectionDecisionAppendOutcome
		if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
			var appendErr error
			appended, appendErr = registry.Append(txCtx, decision)
			return appendErr
		}); err != nil {
			t.Fatalf("落决定 %s：%v", decision.ID(), err)
		}
		if appended != shipmentports.ChannelSelectionDecisionAppended {
			t.Fatalf("夹具落库 outcome = %d", appended)
		}
	}

	minter, err := buildOperatorMinter(acceptingVerifier{}, tenantOperationsReaderRegister{tenant: tenant}, admissionScopeUnset())
	if err != nil {
		t.Fatalf("构造查阅读铸造器：%v", err)
	}
	reads, err := buildOperatorRegistryIntakes(minter)
	if err != nil {
		t.Fatalf("构造查阅读 Intake：%v", err)
	}
	query := shipmenthttp.NewQueryChannelSelectionDecisionsEndpoint(reads.shipmentOperationsRead, reader)
	// 查阅员出示令牌，租户取自信封（册上把这个操作者绑在本用例的租户上）。
	endpoint := http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		request.Header.Set("Authorization", "Bearer "+presentedOperatorToken)
		query.ServeHTTP(response, request)
	})

	listed := serveChannelSelectionDecisions(t, endpoint, "/channel-selection-decisions?view=tied")
	if listed.Code != http.StatusOK {
		t.Fatalf("列并列冲突 status = %d, body = %s", listed.Code, listed.Body)
	}
	var list struct {
		Outcome   string `json:"outcome"`
		Decisions []struct {
			DecisionID  string `json:"decisionId"`
			Conclusion  string `json:"conclusion"`
			Parcel      string `json:"parcel"`
			TieStanding string `json:"tieStanding"`
			Candidates  []struct {
				Candidate string `json:"candidate"`
				Outcome   string `json:"outcome"`
				Exclusion string `json:"exclusion"`
			} `json:"candidates"`
		} `json:"decisions"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode %s: %v", listed.Body, err)
	}
	if list.Outcome != "TIED_CHANNEL_SELECTION_DECISIONS_LISTED" || len(list.Decisions) != 1 ||
		list.Decisions[0].DecisionID != "SYN-CSDN-LC23-TIED" || list.Decisions[0].Conclusion != "TIED" {
		t.Fatalf("并列冲突列表应只有那一条 TIED：%s", listed.Body)
	}
	if candidates := list.Decisions[0].Candidates; len(candidates) != 3 ||
		candidates[0].Outcome != "TIED" || candidates[1].Outcome != "TIED" ||
		candidates[2].Outcome != "EXCLUDED" || candidates[2].Exclusion != "PENDING_EVIDENCE" {
		t.Fatalf("逐候选四格与因由没从库里带回：%s", listed.Body)
	}
	// 同一对象、同一件包裹一小时后又比过一次并选出了唯一一条：那条并列被取代，不再留在等人裁的清单上。
	if list.Decisions[0].Parcel != "SYN-PARCEL-LC23" || list.Decisions[0].TieStanding != "SUPERSEDED" {
		t.Fatalf("包裹与去向没从库里带回：%s", listed.Body)
	}
	awaiting := serveChannelSelectionDecisions(t, endpoint, "/channel-selection-decisions?view=awaiting")
	if awaiting.Code != http.StatusOK || !strings.Contains(awaiting.Body.String(), `"decisions":[]`) {
		t.Fatalf("被取代的并列不该还等人裁：%d %s", awaiting.Code, awaiting.Body)
	}

	single := serveChannelSelectionDecisions(t, endpoint, "/channel-selection-decisions?decisionId=SYN-CSDN-LC23-RESOLVED")
	if single.Code != http.StatusOK {
		t.Fatalf("按标识取 status = %d, body = %s", single.Code, single.Body)
	}
	var detail struct {
		Outcome  string `json:"outcome"`
		Decision struct {
			Conclusion        string `json:"conclusion"`
			SelectedCandidate string `json:"selectedCandidate"`
		} `json:"decision"`
	}
	if err := json.Unmarshal(single.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode %s: %v", single.Body, err)
	}
	if detail.Outcome != "CHANNEL_SELECTION_DECISION" || detail.Decision.Conclusion != "SELECTED" || detail.Decision.SelectedCandidate != "SYN-CAND-A" {
		t.Fatalf("选出唯一者的记录按标识取回不对：%s", single.Body)
	}

	missing := serveChannelSelectionDecisions(t, endpoint, "/channel-selection-decisions?decisionId=SYN-CSDN-NEVER")
	if missing.Code != http.StatusNotFound || problemCode(t, missing) != "CHANNEL_SELECTION_DECISION_NOT_VISIBLE" {
		t.Fatalf("不存在的标识应答 404 单一 code：%d %s", missing.Code, missing.Body)
	}

	unconfigured := serveChannelSelectionDecisions(t,
		shipmenthttp.NewQueryChannelSelectionDecisionsEndpoint(shipmenthttp.UnconfiguredIntake{}, reader),
		"/channel-selection-decisions?view=tied")
	if unconfigured.Code != http.StatusForbidden || problemCode(t, unconfigured) != "ACCESS_CHANNEL_NOT_CONFIGURED" {
		t.Fatalf("读口接真不改变准入：未配置 Intake 应仍答 403，实得 %d %s", unconfigured.Code, unconfigured.Body)
	}
}

func serveChannelSelectionDecisions(t *testing.T, endpoint http.Handler, target string) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, httptest.NewRequest(http.MethodGet, target, nil))
	return response
}

func channelSelectionSubject(t *testing.T, scope, mapping string) shipmentdomain.ChannelSelectionSubject {
	t.Helper()
	subject, err := shipmentdomain.NewChannelSelectionSubject(
		mustValue(t, shipmentdomain.NewCommercialScopeReference, scope),
		mustValue(t, shipmentdomain.NewProductChannelMappingReference, mapping),
	)
	if err != nil {
		t.Fatalf("造对象引用：%v", err)
	}
	return subject
}

func pricedChannelCandidate(t *testing.T, id, amount, evaluation string) shipmentdomain.ChannelCandidateCost {
	t.Helper()
	cost, err := shipmentdomain.PricedChannelCandidate(
		mustValue(t, shipmentdomain.NewChannelCandidateID, id),
		mustValue(t, shipmentdomain.NewChannelCostAmount, amount),
		mustValue(t, shipmentdomain.NewChannelCostCurrency, "SYN"),
	)
	if err != nil {
		t.Fatalf("造已定价候选 %s：%v", id, err)
	}
	cost, err = cost.WithEvaluation(mustValue(t, shipmentdomain.NewChannelCostEvaluationReference, evaluation))
	if err != nil {
		t.Fatalf("带评价引用：%v", err)
	}
	return cost
}

func unpriceableChannelCandidate(t *testing.T, id string, grade shipmentdomain.ChannelCostUnavailability) shipmentdomain.ChannelCandidateCost {
	t.Helper()
	cost, err := shipmentdomain.UnpriceableChannelCandidate(mustValue(t, shipmentdomain.NewChannelCandidateID, id), grade)
	if err != nil {
		t.Fatalf("造不可计价候选 %s：%v", id, err)
	}
	return cost
}

func channelSelectionDecision(
	t *testing.T,
	id, tenant string,
	subject shipmentdomain.ChannelSelectionSubject,
	decidedAt time.Time,
	costs ...shipmentdomain.ChannelCandidateCost,
) shipmentdomain.ChannelSelectionDecision {
	t.Helper()
	decision, err := shipmentdomain.FormChannelSelectionDecision(shipmentdomain.ChannelSelectionDecisionSpec{
		ID:            mustValue(t, shipmentdomain.NewChannelSelectionDecisionID, id),
		Tenant:        mustValue(t, shipmentdomain.NewTenantID, tenant),
		Subject:       subject,
		Parcel:        mustValue(t, shipmentdomain.NewDeclaredParcelID, "SYN-PARCEL-LC23"),
		AssembledAsOf: decidedAt.Add(-time.Minute),
		DecidedAt:     decidedAt,
		Costs:         costs,
	})
	if err != nil {
		t.Fatalf("形成决定 %s：%v", id, err)
	}
	return decision
}

// tenantOperationsReaderRegister 同 operationsReaderRegister，只是把操作者绑在给定租户上：本文件的夹具落在自己的租户下。
// 它看得见全部客户账户：择优决定按客户可见范围收窄（ADR-0385），不带可见范围的人一条也读不到。
type tenantOperationsReaderRegister struct{ tenant string }

func (register tenantOperationsReaderRegister) FindOperator(_ context.Context, subject accessidentity.OperatorSubject) (accessidentity.OperatorStanding, bool, error) {
	binding, err := accessidentity.NewOperatorBinding(subject, register.tenant, "SYN-BASIS-BINDING")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	grant, err := accessidentity.NewOperatorGrant(register.tenant, "SYN-GRANT-READ", subject, accessidentity.CapabilityMasterDataAndOperationsRead, interval, "SYN-BASIS-GRANT")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	recorded, err := accessidentity.NewRecordedGrant(grant, nil)
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	visibility, err := accessidentity.NewDataVisibility(accessidentity.DataVisibilityCustomerAccount, accessidentity.DataVisibilityAll)
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	visible, err := accessidentity.NewDataVisibilityGrant(register.tenant, "SYN-GRANT-READ-CUSTOMERS", subject, visibility, interval, "SYN-BASIS-GRANT")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	seeing, err := accessidentity.NewRecordedGrant(visible, nil)
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	standing, err := accessidentity.NewOperatorStanding(binding, []accessidentity.RecordedGrant{recorded, seeing})
	return standing, err == nil, err
}
