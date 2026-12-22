package main

func init() {
	registerUnwired(commercialCatalogueWiring{
		serviceProducts:                  unwiredCommercialCatalogue{},
		commercialVersionLabels:          unwiredCommercialCatalogue{},
		commercialPolicies:               unwiredCommercialCatalogue{},
		commercialRelations:              unwiredCommercialCatalogue{},
		partyIdentities:                  unwiredCommercialCatalogue{},
		customerAccounts:                 unwiredCommercialCatalogue{},
		productChannelMappings:           unwiredCommercialCatalogue{},
		channelProducts:                  unwiredCommercialCatalogue{},
		channelAccountUses:               unwiredCommercialCatalogue{},
		registrationNumberTypes:          unwiredCommercialCatalogue{},
		registrationNumberTypeReferences: unwiredRegistrationNumberTypeReferences{},
		referenceConfigurations:          unwiredReferenceConfigurations{},
		productTemplates:                 unwiredProductTemplates{},
		publicationDrafts:                unwiredPublicationDraftRead{},
		legalEntityProfiles:              unwiredLegalEntityProfileRevisions{},
		legalEntityProfileResolver:       unwiredLegalEntityProfileResolver{},
		businessPartyProfiles:            unwiredBusinessPartyProfileRevisions{},
		businessPartyContacts:            unwiredBusinessPartyContactBook{},
		referenceEnablements:             unwiredReferenceEnablements{},
		signingEvidences:                 unwiredSigningEvidenceRead{},
		scopeNames:                       unwiredLabelNames{},
		labelNameRegistration:            unwiredLabelNames{},
	})
}
