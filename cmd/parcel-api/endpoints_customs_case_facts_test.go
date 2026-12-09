package main

import (
	"context"

	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
)

type unwiredCaseFact[Command any] struct{}

func (unwiredCaseFact[Command]) Handle(context.Context, Command) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

func init() {
	registerUnwired(customsCaseFactWiring{
		readiness:           unwiredCaseFact[customsapp.RegisterReadinessCommand]{},
		readinessRevocation: unwiredCaseFact[customsapp.RevokeReadinessCommand]{},
		obligationCatalog:   unwiredCaseFact[customsapp.RegisterObligationCatalogCommand]{},
		obligationItem:      unwiredCaseFact[customsapp.RegisterObligationItemCommand]{},
	})
}
