package main

import (
	"context"
	"time"

	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	customsdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	customsports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

func init() {
	registerUnwired(customsJurisdictionCoverageWiring{
		registration: unwiredJurisdictionCoverageRegistration{},
		coverages:    unwiredJurisdictionCoverages{},
	})
}

type unwiredJurisdictionCoverageRegistration struct{}

func (unwiredJurisdictionCoverageRegistration) Handle(
	context.Context, customsapp.RegisterJurisdictionCoverageCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredJurisdictionCoverages struct{}

func (unwiredJurisdictionCoverages) ListJurisdictionCoverages(
	context.Context, customsdomain.TenantID, time.Time, int,
) ([]customsports.JurisdictionCoverageEntry, error) {
	return nil, errOrchestrationNotWired
}
