package main

import (
	"context"

	crpostgres "go.idp.xyz/idp-parcel/internal/collectionremittance/adapters/postgres"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	sapricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	whpostgres "go.idp.xyz/idp-parcel/internal/warehousefulfillment/adapters/postgres"
)

// 各上下文读取自己的引用，只向管理台交数量及已明确绑定的汇率序列。
func currencyUsageReader(sources endpointSources, commercial *pcpostgres.ReferenceEnablements) commercialhttp.CurrencyUsageReader {
	return func(ctx context.Context, tenant commercialdomain.TenantID, scope commercialhttp.ReferenceVisibility) (commercialhttp.CurrencyUsage, error) {
		var result commercialhttp.CurrencyUsage
		at := systemClock{}.Now()
		id := tenant.String()
		profiles, err := commercial.CurrencyReferences(ctx, tenant)
		if err != nil {
			return result, err
		}
		accounts, err := sapostgres.NewSettlementAccounts(sources.db)
		if err != nil {
			return result, err
		}
		settlement, err := accounts.CurrencyUsage(ctx, id)
		if err != nil {
			return result, err
		}
		cards, err := pppostgres.NewPriceCards(sources.db)
		if err != nil {
			return result, err
		}
		pricing, err := cards.CurrencyUsage(ctx, id, at)
		if err != nil {
			return result, err
		}
		store, err := crpostgres.NewSubledgerStore(sources.db)
		if err != nil {
			return result, err
		}
		ledgers, err := store.CurrencyUsage(ctx, id, scope.AllCustomers, scope.Customers)
		if err != nil {
			return result, err
		}
		result.AllCustomers = scope.AllCustomers
		result.Counts = map[string]map[string]int{
			"companies": profiles.Companies, "parties": profiles.Parties, "capitals": profiles.Capitals, "policies": profiles.Policies,
			"accounts": settlement.Accounts, "payables": settlement.Payables, "ceilings": settlement.Ceilings,
			"cards": pricing.Cards, "amounts": pricing.AmountSeries, "ledgers": ledgers,
		}
		if sources.warehouseFulfillment {
			warehouses, err := whpostgres.NewWarehouses(sources.db)
			if err != nil {
				return result, err
			}
			goods, err := warehouses.CurrencyUsage(ctx, id, whpostgres.ReferenceVisibility(scope))
			if err != nil {
				return result, err
			}
			result.Counts["goods"] = goods
		}
		result.Rates = make(map[string][]commercialhttp.CurrencyRate)
		if len(pricing.ExchangeSeries) == 0 && len(settlement.Conversions) == 0 {
			return result, nil
		}
		versions, err := pppostgres.NewReferenceSeriesVersions(sources.db)
		if err != nil {
			return result, err
		}
		reviews, err := pppostgres.NewReferenceSeriesReviews(sources.db)
		if err != nil {
			return result, err
		}
		rates, err := sapricing.NewOperatingRateAdapter(reviews, versions)
		if err != nil {
			return result, err
		}
		owner, err := sadomain.NewTenantID(id)
		if err != nil {
			return result, err
		}
		checked := make(map[string]bool)
		add := func(from, to, series string) error {
			valid, ok := checked[series]
			if !ok {
				_, available, err := rates.RateAt(ctx, owner, series, at)
				if err != nil {
					return err
				}
				valid = available
				checked[series] = valid
			}
			link := commercialhttp.CurrencyRate{From: from, To: to, Series: series, Available: valid}
			result.Rates[from] = append(result.Rates[from], link)
			if to != "" && to != from {
				result.Rates[to] = append(result.Rates[to], link)
			}
			return nil
		}
		for _, conversion := range settlement.Conversions {
			if err := add(conversion.From, conversion.To, conversion.Series); err != nil {
				return result, err
			}
		}
		for from, series := range pricing.ExchangeSeries {
			for _, key := range series {
				if err := add(from, "", key); err != nil {
					return result, err
				}
			}
		}
		return result, nil
	}
}
