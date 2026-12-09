package main

func init() {
	registerUnwired(fundsDecisionsWiring{
		mapping:   unwiredFundsDecisions{},
		applies:   unwiredFundsDecisions{},
		reversals: unwiredFundsDecisions{},
	})
}
