package parcelshipment

import (
	"context"
	"fmt"
	"math/big"
	"strings"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/refdata"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ParcelGoodsValueSource 是向小包托运取一件包裹申报货值的窄口；真实装配交给它的 adapters/postgres.ShipmentRequests。
type ParcelGoodsValueSource interface {
	LoadParcelGoodsValue(
		ctx context.Context,
		tenant psdomain.TenantID,
		parcel psdomain.DeclaredParcelID,
	) (psdomain.ParcelGoodsValue, bool, error)
}

// DeclaredMeasurementSource 是向小包托运取一件包裹声明测量的窄口。
type DeclaredMeasurementSource interface {
	LoadDeclaredMeasurement(
		ctx context.Context,
		tenant psdomain.TenantID,
		parcel psdomain.DeclaredParcelID,
	) (psdomain.DeclaredMeasurementResolution, error)
}

// MinorScaleSource 答一种币最小单位的小数位数。
type MinorScaleSource interface {
	MinorScale(currency string) (int, bool)
}

// ParcelDeclaredValues 实现 saports.ParcelDeclaredValueView：把小包托运按主单位交的精确值折成最小单位，四舍五入一次。
type ParcelDeclaredValues struct {
	values ParcelGoodsValueSource
	scales MinorScaleSource
}

func NewParcelDeclaredValues(values ParcelGoodsValueSource, scales MinorScaleSource) (*ParcelDeclaredValues, error) {
	if values == nil || scales == nil {
		return nil, fmt.Errorf("settlement accounting parcelshipment adapter: declared value source is nil")
	}
	return &ParcelDeclaredValues{values: values, scales: scales}, nil
}

var _ saports.ParcelDeclaredValueView = (*ParcelDeclaredValues)(nil)

func (view *ParcelDeclaredValues) LoadParcelDeclaredValue(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcel sadomain.ParcelReference,
) (sadomain.CompensationMoney, saports.DeclaredValueAbsence, error) {
	none := sadomain.CompensationMoney{}
	psTenant, psParcel, err := shipmentIdentity(tenant, parcel)
	if err != nil {
		return none, "", err
	}
	value, found, err := view.values.LoadParcelGoodsValue(ctx, psTenant, psParcel)
	if err != nil {
		return none, "", fmt.Errorf("load parcel declared value: %w", err)
	}
	if !found {
		return none, saports.DeclaredValueNotDeclared, nil
	}
	switch value.Outcome() {
	case psdomain.ParcelGoodsValueNotDeclared:
		return none, saports.DeclaredValueNotDeclared, nil
	case psdomain.ParcelGoodsValueNotAllocated:
		return none, saports.DeclaredValueNotAllocated, nil
	case psdomain.ParcelGoodsValueMixedCurrencies:
		return none, saports.DeclaredValueMixedCurrencies, nil
	case psdomain.ParcelGoodsValueKnown:
	default:
		return none, "", fmt.Errorf("%w: parcel goods value outcome %d", ErrUntranslatableAnswer, value.Outcome())
	}
	currency, amount, _ := value.Amount()
	scale, known := view.scales.MinorScale(currency)
	if !known {
		// 客户报了一个认不出的币种：当作没报，不猜它有几位小数。
		return none, saports.DeclaredValueNotDeclared, nil
	}
	amount.Mul(amount, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(scale)), nil)))
	minor, fits := new(big.Int).SetString(amount.FloatString(0), 10)
	if !fits || !minor.IsInt64() {
		return none, saports.DeclaredValueNotDeclared, nil
	}
	return sadomain.CompensationMoney{Currency: currency, AmountMinor: minor.Int64()}, saports.DeclaredValueKnown, nil
}

func shipmentIdentity(tenant sadomain.TenantID, parcel sadomain.ParcelReference) (psdomain.TenantID, psdomain.DeclaredParcelID, error) {
	psTenant, err := psdomain.NewTenantID(tenant.String())
	if err != nil {
		return psdomain.TenantID{}, psdomain.DeclaredParcelID{}, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	psParcel, err := psdomain.NewDeclaredParcelID(parcel.String())
	if err != nil {
		return psdomain.TenantID{}, psdomain.DeclaredParcelID{}, fmt.Errorf("%w: parcel: %v", ErrUntranslatableAnswer, err)
	}
	return psTenant, psParcel, nil
}

// MeasuredWeightSource 取一件包裹此刻有效的实测重量与它的单位；没有或说不准答 false。
type MeasuredWeightSource interface {
	MeasuredWeight(ctx context.Context, tenant sadomain.TenantID, parcel sadomain.ParcelReference) (value, unit string, found bool, err error)
}

// CompensationWeights 实现 saports.CompensationWeightView：有实测用实测，没有用客户申报的。
type CompensationWeights struct {
	measured MeasuredWeightSource
	declared DeclaredMeasurementSource
}

func NewCompensationWeights(measured MeasuredWeightSource, declared DeclaredMeasurementSource) (*CompensationWeights, error) {
	if measured == nil || declared == nil {
		return nil, fmt.Errorf("settlement accounting parcelshipment adapter: compensation weight source is nil")
	}
	return &CompensationWeights{measured: measured, declared: declared}, nil
}

var _ saports.CompensationWeightView = (*CompensationWeights)(nil)

func (view *CompensationWeights) LoadCompensationWeight(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcel sadomain.ParcelReference,
) (sadomain.CompensationWeight, error) {
	value, unit, measured, err := view.measured.MeasuredWeight(ctx, tenant, parcel)
	if err != nil {
		return sadomain.CompensationWeight{}, fmt.Errorf("load compensation weight: measured: %w", err)
	}
	if kilograms, ok := kilogramsOf(value, unit); measured && ok {
		return sadomain.CompensationWeight{Kilograms: kilograms, Source: sadomain.CompensationWeightMeasured}, nil
	}
	psTenant, psParcel, err := shipmentIdentity(tenant, parcel)
	if err != nil {
		return sadomain.CompensationWeight{}, err
	}
	resolution, err := view.declared.LoadDeclaredMeasurement(ctx, psTenant, psParcel)
	if err != nil {
		return sadomain.CompensationWeight{}, fmt.Errorf("load compensation weight: declared: %w", err)
	}
	measurement, present := resolution.Measurement()
	if !present {
		return sadomain.CompensationWeight{}, nil
	}
	kilograms, ok := kilogramsOf(measurement.Weight().Value().String(), measurement.Weight().Unit().String())
	if !ok {
		return sadomain.CompensationWeight{}, nil
	}
	return sadomain.CompensationWeight{Kilograms: kilograms, Source: sadomain.CompensationWeightDeclared}, nil
}

// kilogramDigits 是换算成公斤后保留的小数位：到毫克，封顶金额的舍入不会受它影响。
const kilogramDigits = 6

// kilogramsOf 把一个重量折成公斤的十进制文本。认不出的数或单位答 false。
func kilogramsOf(value, unit string) (string, bool) {
	amount, ok := new(big.Rat).SetString(value)
	if !ok || amount.Sign() <= 0 {
		return "", false
	}
	converted, err := refdata.Convert(amount, unit, "KG")
	if err != nil {
		return "", false
	}
	return strings.TrimSuffix(strings.TrimRight(converted.FloatString(kilogramDigits), "0"), "."), true
}
