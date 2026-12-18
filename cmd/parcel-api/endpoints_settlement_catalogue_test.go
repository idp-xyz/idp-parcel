package main

func init() {
	registerUnwired(settlementCatalogueWiring{
		settlementCharges:           unwiredSettlementCharges{},
		settlementStatements:        unwiredSettlementStatements{},
		settlementDisputed:          unwiredSettlementStatements{},
		settlementStatementLines:    unwiredSettlementStatements{},
		preAcceptanceEstimates:      unwiredPreAcceptanceEstimates{},
		supplierBillLines:           unwiredSettlementStatements{},
		supplierBillVersions:        unwiredSettlementStatements{},
		auditedPayables:             unwiredSettlementStatements{},
		settlementFundsApplications: unwiredSettlementFundsApplications{},
		settlementOperatingResults:  unwiredSettlementOperatingResults{},
		settlementParameters:        unwiredSettlementParameters{},
		feeItems:                    unwiredSettlementParameters{},
		parameterRegistration:       unwiredSettlementParameters{},
	})
}
