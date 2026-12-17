package main

import (
	"fmt"

	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
)

// 结算核定了索赔赔付 → 记到索赔项名下，那一项就从「待核定赔付」里出来。信里带齐要记的格，没有要等的依赖，所以没有未决面。
func init() {
	registerRoutes(func(sources dispatchSources) ([]routeLeg, error) {
		register, err := vepostgres.NewClaimCompensations(sources.db)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: claim compensations: %w", err)
		}
		consumer, err := veinbox.NewClaimCompensationConsumer(sources.db.Transactor(), sources.inbox, register)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: claim compensation consumer: %w", err)
		}
		return []routeLeg{{
			event: veinbox.ClaimCompensationDecidedEventType, position: positionPrimary, consumer: consumer,
			untranslated: true, label: "claim compensation",
		}}, nil
	})
}
