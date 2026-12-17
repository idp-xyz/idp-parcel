package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// LossRefusal 是填的货损金额不成立。
type LossRefusal string

const (
	LossAccepted LossRefusal = ""
	// LossCurrencyUnknown：认不出的币种。
	LossCurrencyUnknown LossRefusal = "CURRENCY_UNKNOWN"
	// LossOverDeclared：条款以申报货值为限，填的货损超过了申报货值或换了币种。
	LossOverDeclared LossRefusal = "OVER_DECLARED"
	// LossNotUsed：条款不赔货值，填货损没有用处。
	LossNotUsed LossRefusal = "NOT_USED"
)

// compensationComputer 照条款算赔付：赔给客户的与向供应商追的用同一套条款写法、同一种算法，差别只在条款、费用与币种从哪来。
type compensationComputer struct {
	declaredValues ports.ParcelDeclaredValueView
	weights        ports.CompensationWeightView
	conversions    ports.OperatingConversionStore
	rates          ports.OperatingRateView
	clock          ports.Clock
}

// compensationCase 是要算的那一件。Terms 为空就是没有条款；Entered 是核定的人填的货损，没填为空。
type compensationCase struct {
	Parcel   domain.ParcelReference
	Terms    *domain.CompensationTerms
	Freight  []domain.FreightCharge
	Currency string
	Entered  *domain.CompensationMoney
}

// computedCompensation 是算出来的全部。Loss 说填的货损哪里不成立，此时算的仍是按条款默认的那一份。
type computedCompensation struct {
	DeclaredValue        domain.CompensationMoney
	DeclaredValueAbsence ports.DeclaredValueAbsence
	Computation          domain.CompensationComputation
	Loss                 LossRefusal
}

func (computer compensationComputer) compute(
	ctx context.Context,
	tenant domain.TenantID,
	subject compensationCase,
) (computedCompensation, error) {
	var computed computedCompensation
	var err error
	terms := subject.Terms
	// 没有条款时也读申报货值：金额由人填，得有个依据摆在眼前，计算不用它。
	if terms == nil || terms.Basis == domain.CompensateDeclaredValue {
		computed.DeclaredValue, computed.DeclaredValueAbsence, err = computer.declaredValues.LoadParcelDeclaredValue(ctx, tenant, subject.Parcel)
		if err != nil {
			return computedCompensation{}, fmt.Errorf("declared value: %w", err)
		}
	}
	input := domain.CompensationInput{Terms: terms, AccountCurrency: subject.Currency, Freight: subject.Freight}
	if terms != nil {
		input.Loss, input.LossSource, computed.Loss = computer.lossOf(*terms, computed, subject.Entered)
		if terms.KilogramCapMinor > 0 {
			if input.Weight, err = computer.weights.LoadCompensationWeight(ctx, tenant, subject.Parcel); err != nil {
				return computedCompensation{}, fmt.Errorf("weight: %w", err)
			}
		}
		currencies := []string{input.Loss.Currency, terms.Currency, subject.Currency}
		if terms.FreightRefundBasisPoints > 0 {
			for _, charge := range subject.Freight {
				currencies = append(currencies, charge.Currency)
			}
		}
		if input.Exchange, err = computer.exchangeFor(ctx, tenant, currencies...); err != nil {
			return computedCompensation{}, err
		}
	}
	if computed.Computation, err = domain.ComputeClaimCompensation(input); err != nil {
		return computedCompensation{}, err
	}
	return computed, nil
}

// lossOf 定货损金额。以申报货值为限的，默认就是申报货值，往下改是部分受损；申报货值读不出来时才收核定的人填的数，它要写明依据。
func (computer compensationComputer) lossOf(
	terms domain.CompensationTerms,
	computed computedCompensation,
	entered *domain.CompensationMoney,
) (domain.CompensationMoney, domain.CompensationLossSource, LossRefusal) {
	declared, known := computed.DeclaredValue, computed.DeclaredValueAbsence == ports.DeclaredValueKnown
	fallback, source := domain.CompensationMoney{}, domain.CompensationLossSource("")
	if terms.Basis == domain.CompensateDeclaredValue && known {
		fallback, source = declared, domain.CompensationLossDeclared
	}
	if entered == nil {
		return fallback, source, LossAccepted
	}
	if terms.Basis == domain.CompensateNoGoods {
		return fallback, source, LossNotUsed
	}
	if _, recognised := computer.rates.MinorScale(entered.Currency); !recognised || entered.AmountMinor < 0 {
		return fallback, source, LossCurrencyUnknown
	}
	if source == domain.CompensationLossDeclared {
		if entered.Currency != declared.Currency || entered.AmountMinor > declared.AmountMinor {
			return fallback, source, LossOverDeclared
		}
		if entered.AmountMinor == declared.AmountMinor {
			return fallback, source, LossAccepted
		}
	}
	return *entered, domain.CompensationLossEntered, LossAccepted
}

// exchangeFor 取这次折算要的汇率，取的是此刻的：赔付按核定那天的汇率折，与费用、成本各按自己发生那天折是同一条道理。
// 只有一种币就不取；取不到的那一种不补，计算停在缺汇率上。
func (computer compensationComputer) exchangeFor(
	ctx context.Context,
	tenant domain.TenantID,
	currencies ...string,
) (domain.CompensationExchange, error) {
	exchange := domain.CompensationExchange{Scales: map[string]int{}}
	for _, currency := range currencies {
		if currency == "" {
			continue
		}
		if scale, known := computer.rates.MinorScale(currency); known {
			exchange.Scales[currency] = scale
		}
	}
	if len(exchange.Scales) < 2 {
		return exchange, nil
	}
	conversions, err := computer.conversions.ListOperatingConversions(ctx, tenant)
	if err != nil {
		return domain.CompensationExchange{}, fmt.Errorf("conversions: %w", err)
	}
	for _, conversion := range conversions {
		exchange.Reporting = conversion.Reporting()
		if _, needed := exchange.Scales[conversion.From()]; !needed {
			continue
		}
		rate, found, err := computer.rates.RateAt(ctx, tenant, conversion.Series(), computer.clock.Now())
		if err != nil {
			return domain.CompensationExchange{}, fmt.Errorf("rate %s: %w", conversion.Series(), err)
		}
		if found {
			exchange.Rates = append(exchange.Rates, domain.CompensationRate{
				Currency: conversion.From(), Series: rate.Series, SeriesVersion: rate.SeriesVersion, Rate: rate.Rate,
			})
		}
	}
	return exchange, nil
}
