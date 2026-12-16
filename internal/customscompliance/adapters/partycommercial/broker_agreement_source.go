package partycommercial

import (
	"context"
	"errors"
	"fmt"
	"time"

	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	ccports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// BrokerAgreementSource 把供应商协议的「此刻用哪一版」读口译成 ccports.BrokerAgreementSource。哪一版在用由提供方判；这里只把
// 那一版声明的报关收费条件按字面译过来，别的原因（运输的那几条）不看。
type BrokerAgreementSource struct {
	agreements pcports.SupplierAgreementInForceView
}

var _ ccports.BrokerAgreementSource = (*BrokerAgreementSource)(nil)

func NewBrokerAgreementSource(agreements pcports.SupplierAgreementInForceView) (*BrokerAgreementSource, error) {
	if agreements == nil {
		return nil, errors.New("customs compliance partycommercial adapter: supplier agreement in-force view is required")
	}
	return &BrokerAgreementSource{agreements: agreements}, nil
}

func (source *BrokerAgreementSource) LoadBrokerAgreementAt(
	ctx context.Context, tenant ccdomain.TenantID, agreement ccdomain.BrokerAgreementReference, at time.Time,
) (ccports.BrokerAgreementTerms, error) {
	none := ccports.BrokerAgreementTerms{}
	fail := func(step string, err error) (ccports.BrokerAgreementTerms, error) {
		return none, fmt.Errorf("customs compliance partycommercial adapter: %s: %w", step, err)
	}
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return fail("tenant", err)
	}
	object, err := pcdomain.NewCommercialObjectID(agreement.String())
	if err != nil {
		return fail("agreement", err)
	}
	answer, err := source.agreements.LoadSupplierAgreementInForce(ctx, commercialTenant, object, at)
	if err != nil {
		return fail("supplier agreement in force", err)
	}
	switch answer.Outcome {
	case pcports.SupplierAgreementNoneInForce:
		return ccports.BrokerAgreementTerms{Standing: ccports.BrokerAgreementNoneInForce}, nil
	case pcports.SupplierAgreementInForceConflict:
		return ccports.BrokerAgreementTerms{Standing: ccports.BrokerAgreementConflicting}, nil
	case pcports.SupplierAgreementVersionInForce:
	default:
		return fail("supplier agreement in force", fmt.Errorf("answered outside its closed set: %d", answer.Outcome))
	}
	content := answer.Read.Agreement
	terms := ccports.BrokerAgreementTerms{
		Standing: ccports.BrokerAgreementInForce,
		// 快照指称取提供方一处拼出的「对象/版本」，本包不自己拼。
		Snapshot:    answer.Read.Version.QualifiedLabel().String(),
		Supplier:    content.Supplier().String(),
		LegalEntity: content.LegalEntity().String(),
	}
	conditions, present := content.ChargeConditions()
	if !present {
		return terms, nil
	}
	condition, declared := conditions.For(pcdomain.CustomsClearanceChargeReason)
	terms.Declared = declared
	if form, charged := condition.QuantityForm(); declared && charged {
		named, known := ccdomain.CustomsChargeFormNamed(form.String())
		if !known {
			return fail("charge quantity form", fmt.Errorf("%q is not a customs charge form", form))
		}
		terms.Form = named
	}
	return terms, nil
}
