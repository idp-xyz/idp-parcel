package main

func init() {
	registerUnwired(operationsRecordsWiring{
		nodeOperationsRecords:       unwiredNodeOperationsRecords{},
		handlingUnits:               unwiredNodeOperationsRecords{},
		transportFulfillmentRecords: unwiredTransportFulfillmentRecords{},
		handoverScopeSummary:        unwiredHandoverScopeSummary{},
		commissionWorkbench:         unwiredCommissionWorkbench{},
	})
}
