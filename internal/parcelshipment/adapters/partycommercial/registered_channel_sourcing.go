package partycommercial

import (
	"context"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件让客户渠道约束、账号使用授权的选法与供应商协议的选法三问都从渠道择优取数登记上答：租户按商业范围登过的就照登
// 的答，没登的范围、没登的候选答未配置。登记上只有引用；这里把引用译成提供方的键，供应商协议那一问另去提供方取回那一
// 版的版本壳——它此刻有不有效、对不对得上由翻译器接着核，这里不判。

// RegisteredChannelSourcing 实现 ChannelConstraintSource、ChannelAccountUseSource 与 SupplierAgreementSource。
type RegisteredChannelSourcing struct {
	sourcings psports.ChannelSelectionSourcingRegistry
	versions  pcports.SupplierAgreementVersionView
}

// NewRegisteredChannelSourcing 装配三问共用的这一只。两口都必装：缺登记册就没有可答的东西，缺协议版本读口则协议那一问
// 只能交一个立不住的版本壳。
func NewRegisteredChannelSourcing(sourcings psports.ChannelSelectionSourcingRegistry, versions pcports.SupplierAgreementVersionView) (*RegisteredChannelSourcing, error) {
	if sourcings == nil || versions == nil {
		return nil, fmt.Errorf("parcel shipment party commercial: channel selection sourcing registry and supplier agreement version view are required")
	}
	return &RegisteredChannelSourcing{sourcings: sourcings, versions: versions}, nil
}

var (
	_ ChannelConstraintSource = (*RegisteredChannelSourcing)(nil)
	_ ChannelAccountUseSource = (*RegisteredChannelSourcing)(nil)
	_ SupplierAgreementSource = (*RegisteredChannelSourcing)(nil)
)

// ChannelConstraintFor 交回这个范围登记的客户渠道约束；范围没登即零值（未配置）。
func (source *RegisteredChannelSourcing) ChannelConstraintFor(ctx context.Context, query psports.ChannelSelectionQuery) (ChannelConstraint, error) {
	record, found, err := source.sourcings.FindCurrent(ctx, query.Tenant, query.Scope)
	if err != nil {
		return ChannelConstraint{}, fmt.Errorf("load channel selection sourcing: %w", err)
	}
	if !found {
		return ChannelConstraint{}, nil
	}
	if record.Sourcing.Constraint() == psdomain.ChannelsUnconstrained {
		return UnconstrainedChannels(), nil
	}
	allowed := make([]pcdomain.ChannelProductReference, 0, len(record.Sourcing.AllowedChannels()))
	for _, channel := range record.Sourcing.AllowedChannels() {
		reference, err := pcdomain.NewChannelProductReference(channel.String())
		if err != nil {
			return ChannelConstraint{}, fmt.Errorf("%w: allowed channel %q: %v", ErrUntranslatableQuery, channel.String(), err)
		}
		allowed = append(allowed, reference)
	}
	return ConstrainedToChannels(allowed...)
}

// AuthorizationFor 交回这个候选登记的账号使用授权与被授权人；范围或候选没登即未配置。
func (source *RegisteredChannelSourcing) AuthorizationFor(ctx context.Context, query psports.ChannelSelectionQuery, candidate psdomain.ChannelCandidateID) (ChannelAccountUseSelection, bool, error) {
	sourcing, registered, found, err := source.candidate(ctx, query, candidate)
	if err != nil || !found {
		return ChannelAccountUseSelection{}, false, err
	}
	authorization, err := pcdomain.NewChannelAccountUseAuthorizationID(registered.Authorization)
	if err != nil {
		return ChannelAccountUseSelection{}, false, fmt.Errorf("%w: authorization %q: %v", ErrUntranslatableQuery, registered.Authorization, err)
	}
	grantee, err := pcdomain.NewPartyID(sourcing.Grantee())
	if err != nil {
		return ChannelAccountUseSelection{}, false, fmt.Errorf("%w: grantee %q: %v", ErrUntranslatableQuery, sourcing.Grantee(), err)
	}
	return ChannelAccountUseSelection{Authorization: authorization, Grantee: grantee}, true, nil
}

// AgreementFor 交回这个候选登记的那一版供应商协议的版本壳；范围或候选没登、或登的那一版在商业登记里不存在，都答未配置
// ——后一种是登记指着一个没有的东西，续办同样是去改登记。
func (source *RegisteredChannelSourcing) AgreementFor(ctx context.Context, query psports.ChannelSelectionQuery, candidate psdomain.ChannelCandidateID) (pcdomain.CommercialVersion, bool, error) {
	none := pcdomain.CommercialVersion{}
	_, registered, found, err := source.candidate(ctx, query, candidate)
	if err != nil || !found {
		return none, false, err
	}
	tenant, err := pcdomain.NewTenantID(query.Tenant.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableQuery, err)
	}
	agreement, err := pcdomain.NewCommercialObjectID(registered.Agreement)
	if err != nil {
		return none, false, fmt.Errorf("%w: agreement %q: %v", ErrUntranslatableQuery, registered.Agreement, err)
	}
	label, err := pcdomain.NewCommercialVersionLabel(registered.AgreementVersion)
	if err != nil {
		return none, false, fmt.Errorf("%w: agreement version %q: %v", ErrUntranslatableQuery, registered.AgreementVersion, err)
	}
	read, err := source.versions.LoadSupplierAgreementVersion(ctx, tenant, agreement, label)
	if err != nil {
		return none, false, fmt.Errorf("load supplier agreement version: %w", err)
	}
	if !read.HasVersion {
		return none, false, nil
	}
	return read.Version, true, nil
}

func (source *RegisteredChannelSourcing) candidate(ctx context.Context, query psports.ChannelSelectionQuery, candidate psdomain.ChannelCandidateID) (psdomain.ChannelSelectionSourcing, psdomain.ChannelCandidateSourcing, bool, error) {
	record, found, err := source.sourcings.FindCurrent(ctx, query.Tenant, query.Scope)
	if err != nil {
		return psdomain.ChannelSelectionSourcing{}, psdomain.ChannelCandidateSourcing{}, false, fmt.Errorf("load channel selection sourcing: %w", err)
	}
	if !found {
		return psdomain.ChannelSelectionSourcing{}, psdomain.ChannelCandidateSourcing{}, false, nil
	}
	registered, named := record.Sourcing.CandidateSourcing(candidate)
	return record.Sourcing, registered, named, nil
}
