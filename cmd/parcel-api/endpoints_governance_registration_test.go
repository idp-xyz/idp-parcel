package main

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	governancehttp "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/http"
)

func init() {
	registerUnwired(governanceRegistrationWiring{})
}

// 端点表上的字面量路径与 governancehttp 的路径常量是同一批；每一种写挂它自己那一种治理决定，提议列表挂查阅读，都由本特性自建
// Intake。
func TestGovernanceRegistrationPathsMatchTheEndpointTable(t *testing.T) {
	declared := declaredEndpointLines()
	lines := []struct {
		path     string
		constant string
		method   string
		decision accessidentity.DecisionKind
	}{
		{"/governance-admission-openings", governancehttp.AdmissionOpeningsPath, http.MethodPost, accessidentity.DecisionGovernanceAdmissionOpening},
		{"/governance-suspensions", governancehttp.SuspensionsPath, http.MethodPost, accessidentity.DecisionGovernanceSuspension},
		{"/governance-proposals", governancehttp.ProposalsPath, http.MethodGet, ""},
		{"/governance-proposals/submissions", governancehttp.ProposalSubmissionsPath, http.MethodPost, accessidentity.DecisionGovernanceProposal},
		{"/governance-proposals/confirmations", governancehttp.ProposalConfirmationsPath, http.MethodPost, accessidentity.DecisionGovernanceConfirmation},
		{"/governance-proposals/withdrawals", governancehttp.ProposalWithdrawalsPath, http.MethodPost, accessidentity.DecisionGovernanceProposalWithdrawal},
		{"/governance-scope-names", governancehttp.ScopeNamesPath, http.MethodGet, ""},
		{"/governance-scope-names/namings", governancehttp.ScopeNamingsPath, http.MethodPost, accessidentity.DecisionGovernanceAdmissionOpening},
	}
	for _, want := range lines {
		line, found := declared[want.path]
		family := faceOperationDecision
		if want.decision == "" {
			family = faceOperationsRead
		}
		if want.path != want.constant || !found || !line.ownIntake || line.method != want.method ||
			line.face.family != family || line.face.decision != want.decision {
			t.Errorf("%s = %+v", want.path, line)
		}
	}
}

// subjectIsTokenVerifier 把令牌原样当主体：一个测试里要两位操作者，才看得出提议人与确认人是不是同一个。
type subjectIsTokenVerifier struct{}

func (subjectIsTokenVerifier) VerifyOperatorCredential(_ context.Context, credential accessidentity.OperatorCredential) (accessidentity.OperatorSubject, error) {
	if credential.Token() == "" {
		return accessidentity.OperatorSubject{}, accessidentity.ErrCredentialRejected
	}
	return accessidentity.NewOperatorSubject("https://id.syn.example/dex", credential.Token())
}

// 在线口接在操作者渠道上，对真库走一遍：提议人不能确认自己的提议，另一位操作者确认才落册；只持确认授予的人提不了议；提议列表
// 只认查阅读；没带令牌答凭证被拒。
func TestGovernanceRegistrationEndpointsAnswerFromTheOperatorChannel(t *testing.T) {
	db := documentNumberingDB(t)
	wiring := func(registry accessidentity.OperatorRegistry) governancehttp.RegistrationEndpoints {
		minter, err := buildOperatorMinter(subjectIsTokenVerifier{}, registry, admissionScopeUnset())
		if err != nil {
			t.Fatal(err)
		}
		built, err := buildGovernanceRegistration(endpointSources{db: db, operatorMinter: minter, selfAuthority: "SYN-AUTHORITY-SELF"})
		if err != nil {
			t.Fatal(err)
		}
		return built.endpoints
	}
	governors := wiring(decisionRegister{kinds: []accessidentity.DecisionKind{
		accessidentity.DecisionGovernanceProposal, accessidentity.DecisionGovernanceConfirmation,
	}})
	confirmerOnly := wiring(decisionRegister{kinds: []accessidentity.DecisionKind{accessidentity.DecisionGovernanceConfirmation}})
	readers := wiring(operationsReaderRegister{})

	review := `{"command":"stage-review","payload":{
		"candidateSet":{"setId":"SYN-CANDIDATE-SET-1","scope":"pilot-scope/intake@v1","parameters":"params/intake-v1",
			"rules":"rules/intake-v1","formedAt":"2026-08-20T00:00:00Z"},
		"review":{"stage":"SHADOW_RUN","objective":"objective/intake-lp","evidencePack":"evidence-pack/shadow-run-intake",
			"verdict":"GO","decidedBy":"pilot-business-owner","decidedAt":"2026-08-22T00:00:00Z","effectiveAt":"2026-08-23T00:00:00Z"},
		"coverage":[]}}`
	proposed := documentNumberingBody(t, documentNumberingRequest(t, governors.ProposalSubmissions, http.MethodPost,
		governancehttp.ProposalSubmissionsPath, "SYN-OPERATOR-ALICE", review))
	proposal, _ := proposed["proposal"].(map[string]any)
	id, _ := proposal["proposalId"].(string)
	if proposed["outcome"] != "PROPOSED" || id == "" || !strings.HasSuffix(proposal["proposedBy"].(string), "#SYN-OPERATOR-ALICE") {
		t.Fatalf("提议 = %v", proposed)
	}
	confirmation := `{"proposalId":"` + id + `"}`

	refusals := []struct {
		name    string
		handler http.Handler
		method  string
		path    string
		token   string
		body    string
		status  int
		code    string
	}{
		{"self confirmation", governors.ProposalConfirmations, http.MethodPost, governancehttp.ProposalConfirmationsPath, "SYN-OPERATOR-ALICE", confirmation, http.StatusConflict, "SELF_CONFIRMATION_REFUSED"},
		{"proposal without the proposal grant", confirmerOnly.ProposalSubmissions, http.MethodPost, governancehttp.ProposalSubmissionsPath, "SYN-OPERATOR-BOB", review, http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{"list without a read grant", governors.Proposals, http.MethodGet, governancehttp.ProposalsPath, "SYN-OPERATOR-BOB", "", http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{"no bearer token", governors.ProposalConfirmations, http.MethodPost, governancehttp.ProposalConfirmationsPath, "", confirmation, http.StatusUnauthorized, "OPERATOR_CREDENTIAL_REJECTED"},
		{"missing proposal", confirmerOnly.ProposalConfirmations, http.MethodPost, governancehttp.ProposalConfirmationsPath, "SYN-OPERATOR-BOB", `{"proposalId":"SYN-MISSING"}`, http.StatusNotFound, "PROPOSAL_NOT_FOUND"},
		{"unknown field", governors.ProposalConfirmations, http.MethodPost, governancehttp.ProposalConfirmationsPath, "SYN-OPERATOR-BOB", `{"proposalId":"x","by":"y"}`, http.StatusBadRequest, "MALFORMED_REQUEST"},
	}
	for _, refusal := range refusals {
		response := documentNumberingRequest(t, refusal.handler, refusal.method, refusal.path, refusal.token, refusal.body)
		if response.Code != refusal.status || problemCode(t, response) != refusal.code {
			t.Errorf("%s: status %d body %s", refusal.name, response.Code, response.Body.String())
		}
	}

	confirmed := documentNumberingBody(t, documentNumberingRequest(t, confirmerOnly.ProposalConfirmations, http.MethodPost,
		governancehttp.ProposalConfirmationsPath, "SYN-OPERATOR-BOB", confirmation))
	registration, _ := confirmed["registration"].(map[string]any)
	if confirmed["outcome"] != "CONFIRMED" || registration["landed"] != true {
		t.Fatalf("确认 = %v", confirmed)
	}
	listed := documentNumberingBody(t, documentNumberingRequest(t, readers.Proposals, http.MethodGet, governancehttp.ProposalsPath, "SYN-OPERATOR-CAROL", ""))
	proposals, _ := listed["proposals"].([]any)
	if listed["outcome"] != "PROPOSALS_LISTED" || len(proposals) != 1 || proposals[0].(map[string]any)["state"] != "CONFIRMED" {
		t.Fatalf("提议列表 = %v", listed)
	}

	if _, err := buildGovernanceRegistration(endpointSources{db: db}); err == nil {
		t.Fatal("nil minter was accepted")
	}
}
