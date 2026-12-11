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

// PublishedSettlementPolicies 把参与方与商业的结算政策各版本读口接成本上下文的 PublishedSettlementPolicies 端口。只换类型，
// 不换值：政策上的法人、相对方与币种就是账户键上同名的那三格，换了值，登记口比对的就不是同一个东西。
type PublishedSettlementPolicies struct {
	versions pcports.SettlementPolicyVersionsView
}

var _ saports.PublishedSettlementPolicies = (*PublishedSettlementPolicies)(nil)

// NewPublishedSettlementPolicies 装配读口。不许为 nil：缺读口而静默答「没有这份政策」会把一次装配疏漏报成租户填错。
func NewPublishedSettlementPolicies(versions pcports.SettlementPolicyVersionsView) (*PublishedSettlementPolicies, error) {
	if versions == nil {
		return nil, errors.New("settlement accounting partycommercial adapter: settlement policy versions view is required")
	}
	return &PublishedSettlementPolicies{versions: versions}, nil
}

func (adapter *PublishedSettlementPolicies) LoadPublishedSettlementPolicyVersions(
	ctx context.Context,
	tenant sadomain.TenantID,
	policy sadomain.SettlementPolicyReference,
) ([]saports.PublishedSettlementPolicyVersion, error) {
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	object, err := pcdomain.NewCommercialObjectID(policy.String())
	if err != nil {
		// 立不成商业对象标识的值不可能是一份已发布的政策：答「没有」，由登记口说清是哪一格。
		return nil, nil
	}
	rows, err := adapter.versions.LoadSettlementPolicyVersions(ctx, commercialTenant, object)
	if err != nil {
		return nil, fmt.Errorf("load published settlement policy versions: %w", err)
	}
	versions := make([]saports.PublishedSettlementPolicyVersion, 0, len(rows))
	for _, row := range rows {
		version, err := publishedVersionOf(row)
		if err != nil {
			return nil, fmt.Errorf("%w: settlement policy %s/%s: %v", ErrUntranslatableAnswer, row.ObjectID, row.VersionLabel, err)
		}
		versions = append(versions, version)
	}
	return versions, nil
}

func publishedVersionOf(row pcports.SettlementPolicyRow) (saports.PublishedSettlementPolicyVersion, error) {
	none := saports.PublishedSettlementPolicyVersion{}
	legalEntity, err := sadomain.NewLegalEntityReference(row.LegalEntity)
	if err != nil {
		return none, err
	}
	counterparty, err := sadomain.NewSettlementCounterpartyReference(row.Counterparty)
	if err != nil {
		return none, err
	}
	currency, err := sadomain.NewCurrencyCode(row.Currency)
	if err != nil {
		return none, err
	}
	return saports.PublishedSettlementPolicyVersion{
		Version: row.VersionLabel, LegalEntity: legalEntity, Counterparty: counterparty, Currency: currency,
	}, nil
}
