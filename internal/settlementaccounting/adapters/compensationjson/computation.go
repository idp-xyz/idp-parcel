// Package compensationjson 是赔付计算展开的 JSON 写法。存进核定册的与答给页面的是同一份：两处各写一遍，事后翻出来的那一份
// 就可能和当时页面上看到的对不上。
package compensationjson

import (
	"encoding/json"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Money 是一笔带币种的最小单位金额。金额一律写成整数串，与结算其余各口同一写法。
type Money struct {
	Currency    string `json:"currency"`
	AmountMinor int64  `json:"amountMinor,string"`
}

// Terms 是所用的赔付条款。没写的金额与币种不出现。
type Terms struct {
	RuleVersion              string `json:"ruleVersion"`
	Basis                    string `json:"basis"`
	RatioBasisPoints         int64  `json:"ratioBasisPoints"`
	Currency                 string `json:"currency,omitempty"`
	DeductibleMinor          int64  `json:"deductibleMinor,omitempty,string"`
	ParcelCapMinor           int64  `json:"parcelCapMinor,omitempty,string"`
	KilogramCapMinor         int64  `json:"kilogramCapMinor,omitempty,string"`
	FreightRefundBasisPoints int64  `json:"freightRefundBasisPoints"`
}

// Goods 是货值部分的逐步结果，规则币种（没写币种时是货损的币种）。
type Goods struct {
	Loss            Money `json:"loss"`
	AfterDeductible int64 `json:"afterDeductibleMinor,string"`
	AfterRatio      int64 `json:"afterRatioMinor,string"`
	CapMinor        int64 `json:"capMinor,omitempty,string"`
	CapByWeight     bool  `json:"capByWeight,omitempty"`
}

// Freight 是一笔运费。SharedWith 大于一是按整票计的费用，没分到件。
type Freight struct {
	Charge     string `json:"charge"`
	FeeItem    string `json:"feeItem"`
	Currency   string `json:"currency"`
	NetMinor   int64  `json:"netMinor,string"`
	Confirmed  bool   `json:"confirmed"`
	SharedWith int    `json:"sharedWith,omitempty"`
}

// Rate 是用到的一条汇率：1 单位 Currency 折 Rate 本位币。
type Rate struct {
	Currency      string `json:"currency"`
	Series        string `json:"series"`
	SeriesVersion string `json:"seriesVersion"`
	Rate          string `json:"rate"`
}

// Weight 是封顶用的重量。
type Weight struct {
	Kilograms string `json:"kilograms"`
	Source    string `json:"source"`
}

// Computation 是一次计算的展开。GoodsMinor 与 FreightMinor 为空就是那一部分算不出来，原因在 Blocks。
type Computation struct {
	Currency     string    `json:"currency"`
	Terms        *Terms    `json:"terms"`
	Loss         *Money    `json:"loss"`
	LossSource   string    `json:"lossSource,omitempty"`
	Weight       *Weight   `json:"weight"`
	Rates        []Rate    `json:"rates"`
	Goods        *Goods    `json:"goods"`
	Freight      []Freight `json:"freight"`
	GoodsMinor   *int64    `json:"goodsMinor,string"`
	FreightMinor *int64    `json:"freightMinor,string"`
	Blocks       []string  `json:"blocks"`
}

// From 把一次计算写成 JSON 的形状。
func From(computation domain.CompensationComputation) Computation {
	document := Computation{
		Currency: computation.Currency,
		Rates:    make([]Rate, 0, len(computation.Rates)),
		Freight:  make([]Freight, 0, len(computation.Freight)),
		Blocks:   make([]string, 0, len(computation.Blocks)),
	}
	if terms := computation.Terms; terms != nil {
		document.Terms = &Terms{
			RuleVersion: terms.RuleVersion, Basis: terms.Basis.String(), RatioBasisPoints: terms.RatioBasisPoints,
			Currency: terms.Currency, DeductibleMinor: terms.DeductibleMinor, ParcelCapMinor: terms.ParcelCapMinor,
			KilogramCapMinor: terms.KilogramCapMinor, FreightRefundBasisPoints: terms.FreightRefundBasisPoints,
		}
	}
	if computation.Loss.Currency != "" {
		document.Loss = &Money{Currency: computation.Loss.Currency, AmountMinor: computation.Loss.AmountMinor}
		document.LossSource = string(computation.LossSource)
	}
	if computation.Weight.Kilograms != "" {
		document.Weight = &Weight{Kilograms: computation.Weight.Kilograms, Source: string(computation.Weight.Source)}
	}
	if computation.LossInTermsCurrency.Currency != "" {
		document.Goods = &Goods{
			Loss: Money{
				Currency: computation.LossInTermsCurrency.Currency, AmountMinor: computation.LossInTermsCurrency.AmountMinor,
			},
			AfterDeductible: computation.AfterDeductible, AfterRatio: computation.AfterRatio,
			CapMinor: computation.CapMinor, CapByWeight: computation.CapByWeight,
		}
	}
	for _, rate := range computation.Rates {
		document.Rates = append(document.Rates, Rate(rate))
	}
	for _, charge := range computation.Freight {
		document.Freight = append(document.Freight, Freight{
			Charge: charge.Charge.String(), FeeItem: charge.FeeItem.String(), Currency: charge.Currency, NetMinor: charge.NetMinor,
			Confirmed: charge.Confirmed, SharedWith: charge.SharedCount,
		})
	}
	if computation.GoodsKnown {
		document.GoodsMinor = &computation.GoodsMinor
	}
	if computation.FreightKnown {
		document.FreightMinor = &computation.FreightMinor
	}
	for _, block := range computation.Blocks {
		document.Blocks = append(document.Blocks, string(block))
	}
	return document
}

// Marshal 写出入库的那一份。
func Marshal(computation domain.CompensationComputation) ([]byte, error) {
	return json.Marshal(From(computation))
}

// Unmarshal 读回入库的那一份。
func Unmarshal(raw []byte) (domain.CompensationComputation, error) {
	var document Computation
	if err := json.Unmarshal(raw, &document); err != nil {
		return domain.CompensationComputation{}, fmt.Errorf("claim compensation computation: %w", err)
	}
	computation := domain.CompensationComputation{Currency: document.Currency}
	if terms := document.Terms; terms != nil {
		basis, named := domain.CompensationBasisNamed(terms.Basis)
		if !named {
			return domain.CompensationComputation{}, fmt.Errorf("claim compensation computation: unknown basis %q", terms.Basis)
		}
		computation.Terms = &domain.CompensationTerms{
			RuleVersion: terms.RuleVersion, Basis: basis, RatioBasisPoints: terms.RatioBasisPoints,
			Currency: terms.Currency, DeductibleMinor: terms.DeductibleMinor, ParcelCapMinor: terms.ParcelCapMinor,
			KilogramCapMinor: terms.KilogramCapMinor, FreightRefundBasisPoints: terms.FreightRefundBasisPoints,
		}
	}
	if document.Loss != nil {
		computation.Loss = domain.CompensationMoney(*document.Loss)
		computation.LossSource = domain.CompensationLossSource(document.LossSource)
	}
	if document.Weight != nil {
		computation.Weight = domain.CompensationWeight{
			Kilograms: document.Weight.Kilograms, Source: domain.CompensationWeightSource(document.Weight.Source),
		}
	}
	if goods := document.Goods; goods != nil {
		computation.LossInTermsCurrency = domain.CompensationMoney(goods.Loss)
		computation.AfterDeductible, computation.AfterRatio = goods.AfterDeductible, goods.AfterRatio
		computation.CapMinor, computation.CapByWeight = goods.CapMinor, goods.CapByWeight
	}
	for _, rate := range document.Rates {
		computation.Rates = append(computation.Rates, domain.CompensationRate(rate))
	}
	for _, charge := range document.Freight {
		id, err := domain.NewCustomerChargeID(charge.Charge)
		if err != nil {
			return domain.CompensationComputation{}, fmt.Errorf("claim compensation computation: %w", err)
		}
		feeItem, err := domain.NewFeeItemReference(charge.FeeItem)
		if err != nil {
			return domain.CompensationComputation{}, fmt.Errorf("claim compensation computation: %w", err)
		}
		computation.Freight = append(computation.Freight, domain.FreightCharge{
			Charge: id, FeeItem: feeItem, Currency: charge.Currency, NetMinor: charge.NetMinor, Confirmed: charge.Confirmed, SharedCount: charge.SharedWith,
		})
	}
	if document.GoodsMinor != nil {
		computation.GoodsMinor, computation.GoodsKnown = *document.GoodsMinor, true
	}
	if document.FreightMinor != nil {
		computation.FreightMinor, computation.FreightKnown = *document.FreightMinor, true
	}
	for _, block := range document.Blocks {
		computation.Blocks = append(computation.Blocks, domain.CompensationBlock(block))
	}
	return computation, nil
}
