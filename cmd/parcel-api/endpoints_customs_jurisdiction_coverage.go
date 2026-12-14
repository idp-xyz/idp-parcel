package main

import (
	"context"
	"fmt"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	ccpostgres "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 辖区覆盖册：登记一版（POST /customs-jurisdiction-coverage-registrations）与上列各版（GET /customs-jurisdiction-coverages）。
// 合规规则页「辖区覆盖」那一册用这两只口；待建清关单读同一本册收窄候选，接在 endpoints_customs_pending_cases.go。
type customsJurisdictionCoverageWiring struct {
	registration customshttp.JurisdictionCoverageRegistrar
	coverages    customshttp.JurisdictionCoverageReader
}

type transactionalJurisdictionCoverageRegistration struct {
	transactor bentoapp.Transactor
	inner      *customsapp.RegisterJurisdictionCoverageHandler
}

var _ customshttp.JurisdictionCoverageRegistrar = transactionalJurisdictionCoverageRegistration{}

func (registration transactionalJurisdictionCoverageRegistration) Handle(
	ctx context.Context,
	command customsapp.RegisterJurisdictionCoverageCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return caseConfigurationInTransaction(ctx, registration.transactor,
		func(txCtx context.Context) (customsapp.CaseConfigurationOutcome, error) {
			return registration.inner.Handle(txCtx, command)
		})
}

func init() {
	registerEndpoints(endpointFeature[customsJurisdictionCoverageWiring]{
		lines: map[string]endpointLine{
			"/customs-jurisdiction-coverage-registrations": {method: http.MethodPost, face: registryWriteFace()},
			"/customs-jurisdiction-coverages":              {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (customsJurisdictionCoverageWiring, error) {
			coverages, err := ccpostgres.NewJurisdictionCoverages(sources.db)
			if err != nil {
				return customsJurisdictionCoverageWiring{}, fmt.Errorf("parcel-api: customs jurisdiction coverages: %w", err)
			}
			handler, err := customsapp.NewRegisterJurisdictionCoverageHandler(customsapp.RegisterJurisdictionCoverageDeps{
				Coverages: coverages, Versions: coverages,
			})
			if err != nil {
				return customsJurisdictionCoverageWiring{}, err
			}
			return customsJurisdictionCoverageWiring{
				registration: transactionalJurisdictionCoverageRegistration{transactor: sources.db.Transactor(), inner: handler},
				coverages:    coverages,
			}, nil
		},
		mount: func(channels endpointChannels, wiring customsJurisdictionCoverageWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/customs-jurisdiction-coverage-registrations", Handler: customshttp.NewRegisterJurisdictionCoverageEndpoint(channels.operatorRegistries.customs, wiring.registration)},
				{Pattern: "/customs-jurisdiction-coverages", Handler: customshttp.NewQueryJurisdictionCoveragesEndpoint(channels.complianceRules(), wiring.coverages, systemClock{})},
			}
		},
	})
}
