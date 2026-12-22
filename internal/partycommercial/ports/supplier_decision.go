package ports

import (
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

type SupplierTermination struct {
	Tenant                           domain.TenantID
	ObjectID, Version, Actor, Reason string
}

type SupplierDecision struct {
	Action string    `json:"action"`
	Actor  string    `json:"actor"`
	At     time.Time `json:"at"`
	Reason string    `json:"reason,omitempty"`
}
