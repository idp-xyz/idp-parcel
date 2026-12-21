package partycommercial

import (
	"context"
	"errors"
	"fmt"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// VoucherParties 实现 saports.VoucherPartyView：往来单位的名称与它在财务系统里的编码，取参与方登记上的外部编码，结算不另存一份。
type VoucherParties struct {
	references pcports.PartyAccountingReferences
}

var _ saports.VoucherPartyView = (*VoucherParties)(nil)

func NewVoucherParties(references pcports.PartyAccountingReferences) (*VoucherParties, error) {
	if references == nil {
		return nil, errors.New("settlement accounting partycommercial adapter: party accounting references reader is nil")
	}
	return &VoucherParties{references: references}, nil
}

func (adapter *VoucherParties) VoucherParties(
	ctx context.Context, tenant sadomain.TenantID, system string, parties []string,
) (map[string]sadomain.VoucherParty, error) {
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	found, err := adapter.references.PartyAccountingReferences(ctx, commercialTenant, system, parties)
	if err != nil {
		return nil, fmt.Errorf("voucher parties: %w", err)
	}
	named := make(map[string]sadomain.VoucherParty, len(found))
	for party, reference := range found {
		named[party] = sadomain.VoucherParty(reference)
	}
	return named, nil
}
