// Package operatingconversion 是经营核算按本位币换算在组合根一侧的共享装配：换算册与向计价取汇率的那只读口。
//
// 直接成本毛利的派生编排在 parcel-dispatch（事实到来时）、parcel-api（登记之后）与受控批量口（重算命令）三处各装一只，
// 换算要三处一样装；各写一遍，就是三份会各自漏装的装配，漏装的那一处会把外币包裹照旧答成币种不同。
package operatingconversion

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	saparcelpricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// Wire 给派生编排装上换算册与汇率读口。
func Wire(db *bentopg.DB, handler *saapplication.DeriveDirectOperatingResultsHandler) error {
	conversions, err := sapostgres.NewOperatingConversions(db)
	if err != nil {
		return fmt.Errorf("operating conversions: %w", err)
	}
	reviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return fmt.Errorf("reference series reviews: %w", err)
	}
	versions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return fmt.Errorf("reference series versions: %w", err)
	}
	rates, err := saparcelpricing.NewOperatingRateAdapter(reviews, versions)
	if err != nil {
		return fmt.Errorf("operating rates: %w", err)
	}
	handler.WithConversion(conversions, rates)
	return nil
}
