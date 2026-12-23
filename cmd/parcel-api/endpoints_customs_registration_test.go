package main

func init() {
	registerUnwired(customsRegistrationWiring{
		interpretationRuleRegistration:      unwiredInterpretationRuleRegistration{},
		gateCatalogRegistration:             unwiredGateCatalogRegistration{},
		dutyPaymentGateRuleRegistration:     unwiredDutyPaymentGateRuleRegistration{},
		weightGateRuleRegistration:          unwiredWeightDiscrepancyGateRuleRegistration{},
		payerRequirementRegistration:        unwiredPayerRequirementRegistration{},
		candidatePortRegistration:           unwiredCandidatePortRegistration{},
		declarationPathRegistration:         unwiredDeclarationPathRegistration{},
		caseRequirementRegistration:         unwiredCaseRequirementRegistration{},
		regulatoryCredentialRegistration:    unwiredRegulatoryCredentialRegistration{},
		dutyCollaborationRegistration:       unwiredDutyCollaborationRegistration{},
		dutyPaymentVerificationRegistration: unwiredDutyPaymentVerificationRegistration{},
	})
}
