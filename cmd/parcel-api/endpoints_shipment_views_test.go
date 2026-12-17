package main

func init() {
	registerUnwired(shipmentViewsWiring{
		requestViews:     unwiredRequestViews{},
		parcelNumbers:    unwiredRequestViews{},
		reviewQueue:      unwiredReviewQueue{},
		reviewJudgments:  unwiredReviewJudgments{},
		dispositionQueue: unwiredDispositionQueue{},
	})
}
