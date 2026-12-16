package partycommercial

import (
	"context"
	"errors"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件答「这批候选里哪几个此刻本就不能用」，在比价之前问。它长在翻译器上而不是另立一只：能不能用的判据与译依据时核的是
// 同三条——渠道产品在不在供、账号使用授权允不允许新的使用、供应商协议支不支持新的采购，都问 party-commercial 自己的谓词；
// 两处各配一套读口，迟早一处放行而另一处停下。

var _ psports.ChannelCandidateUsability = (*ChannelSelectionBasisTranslator)(nil)

// UnusableChannelCandidates 交回此刻不能用的候选各因哪一条出局；能用的与判不出的都不在其中。判不出的（没登取数、登记指着不在册
// 的东西、授权盖的是别的渠道、协议两版同时在用）留给后面的步骤如实停下或带着待判断参选。
func (translator *ChannelSelectionBasisTranslator) UnusableChannelCandidates(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	candidates []psdomain.ChannelCandidateID,
) (map[psdomain.ChannelCandidateID]psdomain.ChannelCostUnavailability, error) {
	keys, err := providerKeysOf(query)
	if err != nil {
		return nil, err
	}
	unusable := make(map[psdomain.ChannelCandidateID]psdomain.ChannelCostUnavailability)
	for _, candidate := range candidates {
		channel, err := pcdomain.NewChannelProductReference(candidate.String())
		if err != nil {
			return nil, fmt.Errorf("%w: channel candidate: %v", ErrUntranslatableQuery, err)
		}
		grade, err := translator.notInForce(ctx, query, keys, candidate, channel)
		if err != nil {
			return nil, err
		}
		if grade != psdomain.ChannelCostUnavailabilityInvalid {
			unusable[candidate] = grade
		}
	}
	return unusable, nil
}

// notInForce 按渠道、授权、协议的次序答第一条不在用的；都在用或判不出即零值。渠道停用排在前面：停了的渠道上，授权与协议通常
// 也一起收了，说「渠道已停用」才指得到人该看的那一处。
func (translator *ChannelSelectionBasisTranslator) notInForce(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	keys providerKeys,
	candidate psdomain.ChannelCandidateID,
	channel pcdomain.ChannelProductReference,
) (psdomain.ChannelCostUnavailability, error) {
	const inForce = psdomain.ChannelCostUnavailabilityInvalid
	product, found, err := translator.deps.Channels.LoadLatestChannelProduct(ctx, keys.tenant, channel)
	if err != nil {
		return inForce, fmt.Errorf("load channel product: %w", err)
	}
	if found && !product.OfferedAt(query.At) {
		return psdomain.ChannelNotOffered, nil
	}

	selection, err := translator.accountUseFor(ctx, query, candidate)
	switch {
	case errors.Is(err, ErrChannelAccountUseNotConfigured):
	case err != nil:
		return inForce, err
	default:
		registration, registered, err := translator.deps.Authorizations.LoadLatest(ctx, keys.tenant, selection.Authorization)
		if err != nil {
			return inForce, fmt.Errorf("load channel account use authorization: %w", err)
		}
		if registered && registration.Authorization().Channel() == channel && !registration.Authorization().AllowsUseAt(query.At) {
			return psdomain.ChannelAccountUseNotInForce, nil
		}
	}

	version, err := translator.agreementVersionFor(ctx, query, candidate)
	switch {
	case errors.Is(err, ErrSupplierAgreementNoVersionInForce):
		return psdomain.ChannelAgreementNotInForce, nil
	case errors.Is(err, ErrSupplierAgreementNotConfigured), errors.Is(err, ErrSupplierAgreementVersionsOverlap):
		return inForce, nil
	case err != nil:
		return inForce, err
	}
	_, err = translator.agreementOf(ctx, query, keys, version)
	switch {
	case errors.Is(err, ErrSupplierAgreementNotEffective), errors.Is(err, ErrSupplierAgreementTerminated):
		return psdomain.ChannelAgreementNotInForce, nil
	case errors.Is(err, ErrSupplierAgreementNotRegistered):
		return inForce, nil
	case err != nil:
		return inForce, err
	}
	return inForce, nil
}
