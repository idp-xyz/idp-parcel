package main

func init() {
	registerUnwired(labelTransactionOperationsWiring{
		labelTransactions:     unwiredLabelTransactionOperations{},
		labelDocuments:        unwiredLabelDocuments{},
		labelChannel:          unwiredLabelChannelOperations{},
		labelChannelEndpoints: unwiredLabelChannelEndpoints{},
	})
}
