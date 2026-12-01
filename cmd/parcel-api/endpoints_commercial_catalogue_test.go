package main

import (
	"context"
	"errors"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

func init() {
	registerUnwired(commercialCatalogueWiring{
		serviceProducts:            unwiredCommercialCatalogue{},
		commercialPolicies:         unwiredCommercialCatalogue{},
		commercialRelations:        unwiredCommercialCatalogue{},
		partyIdentities:            unwiredCommercialCatalogue{},
		customerAccounts:           unwiredCommercialCatalogue{},
		productChannelMappings:     unwiredCommercialCatalogue{},
		registrationNumberTypes:    unwiredCommercialCatalogue{},
		publicationDrafts:          unwiredPublicationDraftRead{},
		legalEntityProfiles:        unwiredLegalEntityProfileRevisions{},
		legalEntityProfileResolver: unwiredLegalEntityProfileResolver{},
		businessPartyProfiles:      unwiredBusinessPartyProfileRevisions{},
		referenceEnablements:       unwiredReferenceEnablements{},
		signingEvidences:           unwiredSigningEvidenceRead{},
		labelNames:                 unwiredLabelNames{},
	})
}

// 不接库的叫法册：路由与准入的测试只看请求到没到它。读写都答错，端点据此答「没形成答案」。
type unwiredLabelNames struct{}

func (unwiredLabelNames) ListScopeNames(context.Context, pcdomain.TenantID) ([]pcports.CommercialScopeName, error) {
	return nil, errors.New("unwired")
}

func (unwiredLabelNames) SaveScopeName(context.Context, pcdomain.TenantID, string, string) (pcports.LabelSaveOutcome, error) {
	return "", errors.New("unwired")
}

func (unwiredLabelNames) SaveDisplayName(context.Context, pcdomain.TenantID, string, string, string) (pcports.LabelSaveOutcome, error) {
	return "", errors.New("unwired")
}
