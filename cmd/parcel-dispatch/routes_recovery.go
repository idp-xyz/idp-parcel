package main

import (
	"fmt"

	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
)

// 追偿与结算之间的三条路：结算核定了应追偿金额、收到了多少，都记到追偿事项上，它才知道下一步轮到谁；对方认可多少或拒赔，由结算记成
// 要收的钱。三封信都带齐要记的格，没有要等的依赖，所以没有未决面。
func init() {
	registerRoutes(func(sources dispatchSources) ([]routeLeg, error) {
		matters, err := vepostgres.NewRecoveries(sources.db)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: recoveries: %w", err)
		}
		ledger, err := visibilityapp.NewRecoveryLedger(matters)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: recovery ledger: %w", err)
		}
		amounts, err := veinbox.NewRecoveryAmountConsumer(sources.db.Transactor(), sources.inbox, ledger)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: recovery amount consumer: %w", err)
		}
		collections, err := veinbox.NewRecoveryCollectionConsumer(sources.db.Transactor(), sources.inbox, ledger)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: recovery collection consumer: %w", err)
		}
		acknowledgements, err := sapostgres.NewRecoveryAmounts(sources.db)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: recovery acknowledgements: %w", err)
		}
		recorder, err := saapplication.NewRecordRecoveryAcknowledgementHandler(acknowledgements, sources.clock)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: recovery acknowledgement handler: %w", err)
		}
		responses, err := sainbox.NewRecoveryResponseRecordedConsumer(sources.db.Transactor(), sources.inbox, recorder)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: recovery response consumer: %w", err)
		}
		return []routeLeg{
			{event: veinbox.RecoveryAmountDecidedEventType, position: positionPrimary, consumer: amounts, untranslated: true, label: "recovery amount"},
			{event: veinbox.RecoveryCollectedEventType, position: positionPrimary, consumer: collections, untranslated: true, label: "recovery collection"},
			{event: sainbox.RecoveryResponseRecordedEventType, position: positionPrimary, consumer: responses, untranslated: true, label: "recovery acknowledgement"},
		}, nil
	})
}
