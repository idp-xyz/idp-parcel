package main

import (
	"encoding/json"
	"net/http"
	"testing"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// Covers: dox/contexts/parcel-shipment.md「渠道择优决定」——出面单（按映射择优）一个候选都没选出时，答复本身带着这一次落下的
// 决定号与逐候选出局因由（价卡没登、两版同时生效各说各的），不只答一句「没有合格的候选」；同一条决定在择优查阅的「没选出」
// 清单里列着，带去向，不混进并列清单。真实 PostgreSQL，合成标识只记 `S`。
func TestANoQualifiedSelectionAnswersWithEachExclusionAndIsListedAsUnselected(t *testing.T) {
	db := labelChannelTestDB(t)
	operation := accessidentity.DecisionLabelTransactionOperation
	intakesFor := selectionIntakes(t, db, []accessidentity.DecisionKind{operation})
	costs := []shipmentdomain.ChannelCandidateCost{
		unpriceableChannelCandidate(t, "SYN-CAND-NONE-A", shipmentdomain.ChannelCostPendingEvidence),
		unpriceableChannelCandidate(t, "SYN-CAND-NONE-B", shipmentdomain.ChannelCostConflict),
	}
	chain, err := buildLabelChannelOrchestrationWith(db, labelChannelSeams{
		Assembly:   labelChannelAssemblyDouble{candidates: []shipmentdomain.ChannelCandidateID{costs[0].Candidate(), costs[1].Candidate()}},
		Costs:      labelChannelCostsDouble{costs: costs},
		Translator: labelChannelTranslatorDouble{basis: labelChannelBasis(t)},
	})
	if err != nil {
		t.Fatalf("装配：%v", err)
	}
	establish := shipmenthttp.NewEstablishSelectedLabelTransactionEndpoint(intakesFor(operation), chain.Operator, systemClock{}.Now)
	got := selectionPost(t, establish, http.MethodPost,
		`{"transaction":"SYN-LT-NONE-1","parcels":["SYN-PARCEL-NONE-1"],"scope":"SYN-SCOPE-NONE","mapping":"SYN-MAPPING-NONE"}`, http.StatusOK)
	decision, _ := got["selectionDecision"].(map[string]any)
	if got["outcome"] != "NO_QUALIFIED_CANDIDATE" || decision == nil || decision["conclusion"] != "NONE_QUALIFIED" ||
		decision["mapping"] != "SYN-MAPPING-NONE" || decision["parcel"] != "SYN-PARCEL-NONE-1" {
		t.Fatalf("没选出的答复 = %v", got)
	}
	candidates, _ := decision["candidates"].([]any)
	exclusionOf := func(index int) any {
		row, _ := candidates[index].(map[string]any)
		return row["exclusion"]
	}
	if len(candidates) != 2 || exclusionOf(0) != "PENDING_EVIDENCE" || exclusionOf(1) != "CONFLICT" {
		t.Fatalf("逐候选出局因由 = %v", candidates)
	}
	decisionID, _ := decision["decisionId"].(string)

	reader, err := buildChannelSelectionDecisionRead(db)
	if err != nil {
		t.Fatalf("装配读口：%v", err)
	}
	minter, err := buildOperatorMinter(acceptingVerifier{}, tenantOperationsReaderRegister{tenant: "SYN-TENANT-01"}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	reads, err := buildOperatorRegistryIntakes(minter)
	if err != nil {
		t.Fatal(err)
	}
	query := shipmenthttp.NewQueryChannelSelectionDecisionsEndpoint(reads.shipmentOperationsRead, reader)
	endpoint := http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		request.Header.Set("Authorization", "Bearer "+presentedOperatorToken)
		query.ServeHTTP(response, request)
	})
	var list struct {
		Outcome   string `json:"outcome"`
		Decisions []struct {
			DecisionID         string `json:"decisionId"`
			UnselectedStanding string `json:"unselectedStanding"`
		} `json:"decisions"`
	}
	listed := serveChannelSelectionDecisions(t, endpoint, "/channel-selection-decisions?view=unselected")
	if err := json.Unmarshal(listed.Body.Bytes(), &list); err != nil || listed.Code != http.StatusOK {
		t.Fatalf("没选出清单 %d %s：%v", listed.Code, listed.Body, err)
	}
	if list.Outcome != "UNSELECTED_CHANNEL_SELECTION_DECISIONS_LISTED" || len(list.Decisions) != 1 ||
		list.Decisions[0].DecisionID != decisionID || list.Decisions[0].UnselectedStanding != "AWAITING" {
		t.Fatalf("没选出清单应列着答复里那条决定：%s", listed.Body)
	}
	tied := serveChannelSelectionDecisions(t, endpoint, "/channel-selection-decisions?view=tied")
	if tied.Code != http.StatusOK || json.Unmarshal(tied.Body.Bytes(), &list) != nil || len(list.Decisions) != 0 {
		t.Fatalf("没选出的决定不该进并列清单：%s", tied.Body)
	}
}
