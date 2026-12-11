package main

import (
	"context"

	ccapplication "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	customsdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

func init() {
	registerUnwired(customsPendingCasesWiring{pending: unwiredPendingCaseParcels{}})
}

type unwiredPendingCaseParcels struct{}

func (unwiredPendingCaseParcels) ListPendingCaseParcels(
	context.Context, customsdomain.TenantID, int,
) (ccapplication.PendingCaseParcels, error) {
	return ccapplication.PendingCaseParcels{}, errOrchestrationNotWired
}
