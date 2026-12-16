package postgres

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

var _ ports.AcceptedAtView = (*ShipmentRequests)(nil)

// LoadAcceptedAt 与其余按包裹答问的读口共用 findAcceptedRequestCoveringParcel 取行，答由读回的聚合给。
func (repository *ShipmentRequests) LoadAcceptedAt(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.DeclaredParcelID,
) (time.Time, bool, error) {
	request, found, err := repository.findAcceptedRequestCoveringParcel(ctx, tenant, parcel)
	if err != nil {
		return time.Time{}, false, fmt.Errorf("load accepted at: %w", err)
	}
	if !found {
		return time.Time{}, false, nil
	}
	acceptedAt, accepted := request.AcceptedAtFor(parcel)
	return acceptedAt, accepted, nil
}
