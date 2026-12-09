package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type customsCaseFactWiring struct {
	readiness           customshttp.CaseFactRegistrar[customsapp.RegisterReadinessCommand]
	readinessRevocation customshttp.CaseFactRegistrar[customsapp.RevokeReadinessCommand]
	obligationCatalog   customshttp.CaseFactRegistrar[customsapp.RegisterObligationCatalogCommand]
	obligationItem      customshttp.CaseFactRegistrar[customsapp.RegisterObligationItemCommand]
}

func init() {
	readiness := decisionFace(accessidentity.DecisionCustomsDeclarationSubmission)
	closure := decisionFace(accessidentity.DecisionCustomsCaseClosure)
	registerEndpoints(endpointFeature[customsCaseFactWiring]{
		lines: map[string]endpointLine{
			"/customs-readiness-registrations":                  {method: http.MethodPost, face: readiness},
			"/customs-readiness-revocations":                    {method: http.MethodPost, face: readiness},
			"/customs-closure-obligation-catalog-registrations": {method: http.MethodPost, face: closure},
			"/customs-closure-obligation-registrations":         {method: http.MethodPost, face: closure},
		},
		build: func(sources endpointSources) (customsCaseFactWiring, error) {
			registration, err := buildCustomsRegistrationOrchestration(sources.db)
			return customsCaseFactWiring{
				readiness:           registration.readiness,
				readinessRevocation: registration.readinessRevocation,
				obligationCatalog:   registration.obligationCatalog,
				obligationItem:      registration.obligationItem,
			}, err
		},
		mount: func(channels endpointChannels, wiring customsCaseFactWiring) []httpapi.BusinessEndpoint {
			intake := channels.operatorDecisions.customs
			return []httpapi.BusinessEndpoint{
				// 案上此刻的事实（每个报关批次、每张清关单一次），关务人员在页面上登，挂「运营决定」能力面：就绪由提交申报的人判，
				// 关闭核对由关闭清关单的人列，不另立决定种类。同一份载荷受控 CLI 也收。
				{Pattern: "/customs-readiness-registrations", Handler: customshttp.NewRegisterReadinessEndpoint(intake, wiring.readiness)},
				{Pattern: "/customs-readiness-revocations", Handler: customshttp.NewRevokeReadinessEndpoint(intake, wiring.readinessRevocation)},
				{Pattern: "/customs-closure-obligation-catalog-registrations", Handler: customshttp.NewRegisterObligationCatalogEndpoint(intake, wiring.obligationCatalog)},
				{Pattern: "/customs-closure-obligation-registrations", Handler: customshttp.NewRegisterObligationItemEndpoint(intake, wiring.obligationItem)},
			}
		},
	})
}
