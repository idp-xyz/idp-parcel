package parcelpricing

import (
	"context"
	"errors"
	"fmt"
	"strconv"

	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件让择优的计价输入与各候选的采购价卡两问有处可答。计价范围与每个候选用哪张价卡取自渠道择优取数登记——价卡版本不登
// 即随价卡调价，认择优那一刻选得中的那一版；登了即锁定那一版，它收尾了就选不到，同协议上的锁价写法；这一件的
// 重量、尺寸与两端邮编取自委托上的申报——面单还没买，承运商的实测还不存在，申报是此刻唯一有的东西。

// ErrChannelPricingInputUnavailable 说这一件折不出计价输入：包裹不属任何已接受委托，或没申报重量，或单位不在计价认得的
// 单位表里，或没有收件邮编。它与「未配置」分开：续办是补委托资料，不是去登记取数。
var ErrChannelPricingInputUnavailable = errors.New("parcel shipment: the parcel declares too little to price a channel selection")

// RegisteredChannelPricing 实现 PricingInputSource 与 ChannelBuyPlanSource。
type RegisteredChannelPricing struct {
	sourcings psports.ChannelSelectionSourcingRegistry
	facts     psports.ChannelSelectionParcelFactsSource
	plans     ppports.PriceCardOfPlanResolver
}

func NewRegisteredChannelPricing(sourcings psports.ChannelSelectionSourcingRegistry, facts psports.ChannelSelectionParcelFactsSource, plans ppports.PriceCardOfPlanResolver) (*RegisteredChannelPricing, error) {
	if sourcings == nil || facts == nil || plans == nil {
		return nil, fmt.Errorf("parcel shipment parcel pricing: channel selection sourcing registry, parcel facts and price card resolver are required")
	}
	return &RegisteredChannelPricing{sourcings: sourcings, facts: facts, plans: plans}, nil
}

var (
	_ PricingInputSource   = (*RegisteredChannelPricing)(nil)
	_ ChannelBuyPlanSource = (*RegisteredChannelPricing)(nil)
)

// PricingInputFor 把这一件折成一份计价输入：范围取登记的采购计价范围，主体是这件已受理的包裹，分区不直接给、由价卡按
// 两端邮编解，业务时点取择优对准的时点。范围没登即未配置；申报不够即 ErrChannelPricingInputUnavailable。
func (source *RegisteredChannelPricing) PricingInputFor(ctx context.Context, query psports.ChannelSelectionQuery) (ppdomain.PricingInputSnapshot, bool, error) {
	none := ppdomain.PricingInputSnapshot{}
	record, found, err := source.sourcings.FindCurrent(ctx, query.Tenant, query.Scope)
	if err != nil {
		return none, false, fmt.Errorf("load channel selection sourcing: %w", err)
	}
	if !found {
		return none, false, nil
	}
	facts, found, err := source.facts.LoadChannelSelectionParcelFacts(ctx, query.Tenant, query.Parcel)
	if err != nil {
		return none, false, fmt.Errorf("load declared parcel facts: %w", err)
	}
	if !found {
		return none, false, fmt.Errorf("%w: parcel %s is not on an accepted shipment request", ErrChannelPricingInputUnavailable, query.Parcel.String())
	}
	weight, dimensions, err := declaredMeasurementOf(facts)
	if err != nil {
		return none, false, err
	}
	route, formed := ppdomain.PostalRouteFromDeclared(facts.OriginPostalCode, facts.DestinationPostalCode)
	if !formed {
		return none, false, fmt.Errorf("%w: no destination postal code", ErrChannelPricingInputUnavailable)
	}
	tenant, err := ppdomain.NewTenantID(query.Tenant.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableEvaluation, err)
	}
	scope, err := ppdomain.NewPricingScopeID(record.Sourcing.PricingScope())
	if err != nil {
		return none, false, fmt.Errorf("%w: pricing scope %q: %v", ErrUntranslatableEvaluation, record.Sourcing.PricingScope(), err)
	}
	parcel, err := ppdomain.NewPackageID(query.Parcel.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: parcel: %v", ErrUntranslatableEvaluation, err)
	}
	subject, err := ppdomain.NewAcceptedPackageSubject(parcel)
	if err != nil {
		return none, false, fmt.Errorf("%w: subject: %v", ErrUntranslatableEvaluation, err)
	}
	input, err := ppdomain.NewPostalPricingInputSnapshot(tenant, scope, subject, route, weight, dimensions, query.At)
	if err != nil {
		return none, false, fmt.Errorf("%w: %v", ErrChannelPricingInputUnavailable, err)
	}
	// 收件地址性质报了才带上；没报不带，住宅附加费那类规则在计价那头答待判断。
	if facts.DestinationAddressNature != "" {
		nature, err := ppdomain.NewAddressNature(facts.DestinationAddressNature)
		if err != nil {
			return none, false, fmt.Errorf("%w: address nature: %v", ErrChannelPricingInputUnavailable, err)
		}
		if input, err = input.WithAddressNature(nature); err != nil {
			return none, false, fmt.Errorf("%w: %v", ErrChannelPricingInputUnavailable, err)
		}
	}
	return input, true, nil
}

// declaredMeasurementOf 把申报的字面值与单位译成计价的重量与外廓。单位按原词进计价的封闭单位表，表外的不猜。尺寸没报
// 即没有外廓，重量照用——体积重由价卡自己判要不要；尺寸报了却译不成则停下：只按重量比，会让一件按体积计费的包裹
// 在每个候选上都算便宜了。
func declaredMeasurementOf(facts psports.ChannelSelectionParcelFacts) (ppdomain.Weight, *ppdomain.Dimensions, error) {
	if facts.WeightValue == "" {
		return ppdomain.Weight{}, nil, fmt.Errorf("%w: no declared weight", ErrChannelPricingInputUnavailable)
	}
	unit, err := ppdomain.NewWeightUnit(facts.WeightUnit)
	if err != nil {
		return ppdomain.Weight{}, nil, fmt.Errorf("%w: weight unit %q", ErrChannelPricingInputUnavailable, facts.WeightUnit)
	}
	weight, err := ppdomain.NewWeightFromString(facts.WeightValue, unit)
	if err != nil {
		return ppdomain.Weight{}, nil, fmt.Errorf("%w: weight %q", ErrChannelPricingInputUnavailable, facts.WeightValue)
	}
	if facts.Length == "" && facts.Width == "" && facts.Height == "" {
		return weight, nil, nil
	}
	lengthUnit, err := ppdomain.NewLengthUnit(facts.DimensionUnit)
	if err != nil {
		return ppdomain.Weight{}, nil, fmt.Errorf("%w: dimension unit %q", ErrChannelPricingInputUnavailable, facts.DimensionUnit)
	}
	dimensions, err := ppdomain.NewDimensionsFromStrings(facts.Length, facts.Width, facts.Height, lengthUnit)
	if err != nil {
		return ppdomain.Weight{}, nil, fmt.Errorf("%w: dimensions %s x %s x %s", ErrChannelPricingInputUnavailable, facts.Length, facts.Width, facts.Height)
	}
	return weight, &dimensions, nil
}

// BuyPlanFor 交回这个候选择优那一刻按哪一版采购价卡出价，连同这一次对它评价的标识。范围或候选没登、那一刻一版都选不中
// （没登、锁定的那一版已收尾）答没有登记报价表——那个候选带着`待判断`参选，补登取数或补卡就能出价；同一方案两版同时
// 选得中答适用冲突——那个候选带着`冲突`参选，要人到价卡页把旧版收尾，这里不挑新的那一版。
func (source *RegisteredChannelPricing) BuyPlanFor(ctx context.Context, query psports.ChannelSelectionQuery, candidate psdomain.ChannelCandidateID) (BuyPlanAnswer, error) {
	unsourced := BuyPlanAnswer{Standing: BuyPlanUnsourced}
	record, found, err := source.sourcings.FindCurrent(ctx, query.Tenant, query.Scope)
	if err != nil {
		return BuyPlanAnswer{}, fmt.Errorf("load channel selection sourcing: %w", err)
	}
	if !found {
		return unsourced, nil
	}
	registered, named := record.Sourcing.CandidateSourcing(candidate)
	if !named {
		return unsourced, nil
	}
	tenant, err := ppdomain.NewTenantID(query.Tenant.String())
	if err != nil {
		return BuyPlanAnswer{}, fmt.Errorf("%w: tenant: %v", ErrUntranslatableEvaluation, err)
	}
	resolution, err := source.plans.ResolvePlanAt(ctx, tenant, registered.BuyPlan, registered.BuyPlanVersion, query.At)
	if err != nil {
		return BuyPlanAnswer{}, fmt.Errorf("resolve buy plan %s@%s: %w", registered.BuyPlan, registered.BuyPlanVersion, err)
	}
	switch resolution.Outcome {
	case ppports.PriceCardVersionInForce:
	case ppports.PriceCardApplicabilityConflict:
		return BuyPlanAnswer{Standing: BuyPlanApplicabilityConflict}, nil
	default:
		return unsourced, nil
	}
	plan := resolution.Plan
	// 评价标识由（包裹，候选，择优时点）定：同一次择优重放得到同一个标识，两次择优各有各的。
	id, err := ppdomain.NewEvaluationID("CHSEL/" + query.Parcel.String() + "/" + candidate.String() + "/" + strconv.FormatInt(query.At.UTC().UnixNano(), 10))
	if err != nil {
		return BuyPlanAnswer{}, fmt.Errorf("%w: evaluation id: %v", ErrUntranslatableEvaluation, err)
	}
	target, err := ppdomain.NewPlanEvaluationTarget(id, plan)
	if err != nil {
		return BuyPlanAnswer{}, fmt.Errorf("%w: evaluation target: %v", ErrUntranslatableEvaluation, err)
	}
	return BuyPlanAnswer{Standing: BuyPlanFound, Target: target}, nil
}
