package main

import (
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/cmd/internal/governanceregistration"
	"go.idp.xyz/idp-parcel/internal/accessidentity"
	govaccess "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/accessidentity"
	governancehttp "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 治理登记的在线口：「试点治理」页上的开通准入、暂停、两人确认的提议与范围版本的名称，和受控命令行跑同一条执行链。每一种写是一种运营决定，
// 不进任何角色组、逐人授予；提议列表挂查阅读。认证件由本特性从生产共享的操作者铸造器自建（ownIntake），装配测试里恒为未配置即拒。

type governanceRegistrationWiring struct {
	endpoints governancehttp.RegistrationEndpoints
}

func init() {
	registerEndpoints(endpointFeature[governanceRegistrationWiring]{
		lines: map[string]endpointLine{
			"/governance-admission-openings":      {method: http.MethodPost, face: decisionFace(accessidentity.DecisionGovernanceAdmissionOpening), ownIntake: true},
			"/governance-suspensions":             {method: http.MethodPost, face: decisionFace(accessidentity.DecisionGovernanceSuspension), ownIntake: true},
			"/governance-proposals":               {method: http.MethodGet, face: operationsReadFace(), ownIntake: true},
			"/governance-proposals/submissions":   {method: http.MethodPost, face: decisionFace(accessidentity.DecisionGovernanceProposal), ownIntake: true},
			"/governance-proposals/confirmations": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionGovernanceConfirmation), ownIntake: true},
			"/governance-proposals/withdrawals":   {method: http.MethodPost, face: decisionFace(accessidentity.DecisionGovernanceProposalWithdrawal), ownIntake: true},
			"/governance-scope-names":             {method: http.MethodGet, face: operationsReadFace(), ownIntake: true},
			"/governance-scope-names/namings":     {method: http.MethodPost, face: decisionFace(accessidentity.DecisionGovernanceAdmissionOpening), ownIntake: true},
		},
		build: func(sources endpointSources) (governanceRegistrationWiring, error) {
			return buildGovernanceRegistration(sources)
		},
		mount: func(_ endpointChannels, wiring governanceRegistrationWiring) []httpapi.BusinessEndpoint {
			endpoints := wiring.endpoints
			// 路径写成字面量：管理台路径门禁只认端点表上的字符串，不认常量引用；与 governancehttp 的路径常量同一批，由
			// endpoints_governance_registration_test.go 钉住两边一致。
			return []httpapi.BusinessEndpoint{
				{Pattern: "/governance-admission-openings", Handler: governancehttp.RegistrationHandlerOrUnconfigured(endpoints.AdmissionOpenings, http.MethodPost)},
				{Pattern: "/governance-suspensions", Handler: governancehttp.RegistrationHandlerOrUnconfigured(endpoints.Suspensions, http.MethodPost)},
				{Pattern: "/governance-proposals", Handler: governancehttp.RegistrationHandlerOrUnconfigured(endpoints.Proposals, http.MethodGet)},
				{Pattern: "/governance-proposals/submissions", Handler: governancehttp.RegistrationHandlerOrUnconfigured(endpoints.ProposalSubmissions, http.MethodPost)},
				{Pattern: "/governance-proposals/confirmations", Handler: governancehttp.RegistrationHandlerOrUnconfigured(endpoints.ProposalConfirmations, http.MethodPost)},
				{Pattern: "/governance-proposals/withdrawals", Handler: governancehttp.RegistrationHandlerOrUnconfigured(endpoints.ProposalWithdrawals, http.MethodPost)},
				{Pattern: "/governance-scope-names", Handler: governancehttp.RegistrationHandlerOrUnconfigured(endpoints.ScopeNames, http.MethodGet)},
				{Pattern: "/governance-scope-names/namings", Handler: governancehttp.RegistrationHandlerOrUnconfigured(endpoints.ScopeNamings, http.MethodPost)},
			}
		},
	})
}

// buildGovernanceRegistration 装在线口：登记台走受控命令行同一条执行链，权威串与准入范围桥同读 sources.selfAuthority。
func buildGovernanceRegistration(sources endpointSources) (governanceRegistrationWiring, error) {
	if sources.db == nil || sources.operatorMinter == nil {
		return governanceRegistrationWiring{}, errors.New("governance registration needs a db and an operator minter")
	}
	desk, err := governanceregistration.BuildDesk(sources.db, sources.selfAuthority)
	if err != nil {
		return governanceRegistrationWiring{}, err
	}
	reader, err := govaccess.NewOperatorOperationsReadAuthenticator(sources.operatorMinter)
	if err != nil {
		return governanceRegistrationWiring{}, err
	}
	writer, err := govaccess.NewOperatorRegistrationAuthenticator(sources.operatorMinter)
	if err != nil {
		return governanceRegistrationWiring{}, err
	}
	endpoints, err := governancehttp.NewRegistrationEndpoints(reader, writer, desk)
	if err != nil {
		return governanceRegistrationWiring{}, err
	}
	return governanceRegistrationWiring{endpoints: endpoints}, nil
}
