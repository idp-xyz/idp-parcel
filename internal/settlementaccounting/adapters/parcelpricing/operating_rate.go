package parcelpricing

import (
	"context"
	"fmt"
	"time"

	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/refdata"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// OperatingRateAdapter 实现 saports.OperatingRateView 与 saports.VoucherRateView：经营核算换算与记账向计价要某条汇率序列的在用取值。
// 在用版本照计价自己的判据（复核通过、那一刻之前最近的一版），期次照 ResolveAt；本适配器只翻译，不另判在用。
// 最小单位位数取产品内置的币种目录，与页面按主单位写金额的是同一张表。
type OperatingRateAdapter struct {
	inForce  ppports.ReferenceSeriesInForceResolver
	versions ppports.ReferenceSeriesVersionLoader
}

var (
	_ saports.OperatingRateView = (*OperatingRateAdapter)(nil)
	_ saports.VoucherRateView   = (*OperatingRateAdapter)(nil)
)

func NewOperatingRateAdapter(
	inForce ppports.ReferenceSeriesInForceResolver,
	versions ppports.ReferenceSeriesVersionLoader,
) (*OperatingRateAdapter, error) {
	if inForce == nil || versions == nil {
		return nil, fmt.Errorf("settlement accounting parcelpricing adapter: reference series readers are nil")
	}
	return &OperatingRateAdapter{inForce: inForce, versions: versions}, nil
}

func (adapter *OperatingRateAdapter) RateAt(
	ctx context.Context,
	tenant sadomain.TenantID,
	series string,
	at time.Time,
) (saports.OperatingRate, bool, error) {
	return adapter.RateOn(ctx, tenant, series, at, at)
}

func (adapter *OperatingRateAdapter) RateOn(
	ctx context.Context,
	tenant sadomain.TenantID,
	series string,
	inForceAt, on time.Time,
) (saports.OperatingRate, bool, error) {
	ppTenant, err := ppdomain.NewTenantID(tenant.String())
	if err != nil {
		return saports.OperatingRate{}, false, fmt.Errorf("operating rate: tenant: %w", err)
	}
	reference, outcome, err := adapter.inForce.ResolveInForce(ctx, ppTenant, ppdomain.ReferenceSeriesExchangeRate, series, inForceAt)
	if err != nil {
		return saports.OperatingRate{}, false, fmt.Errorf("operating rate: in force: %w", err)
	}
	if outcome != ppports.SeriesVersionInForce {
		return saports.OperatingRate{}, false, nil
	}
	registration, found, err := adapter.versions.LoadVersion(ctx, ppTenant, reference.ID(), reference.Version())
	if err != nil {
		return saports.OperatingRate{}, false, fmt.Errorf("operating rate: load version: %w", err)
	}
	if !found {
		return saports.OperatingRate{}, false, nil
	}
	reading, ok := registration.ResolveAt(on)
	if !ok {
		return saports.OperatingRate{}, false, nil
	}
	rate := reading.Value().Value().String()
	if rate == "" || reading.Value().Value().IsZero() || reading.Value().Value().IsNegative() {
		return saports.OperatingRate{}, false, nil
	}
	return saports.OperatingRate{Series: reference.ID(), SeriesVersion: reference.Version(), Rate: rate}, true, nil
}

func (adapter *OperatingRateAdapter) MinorScale(currency string) (int, bool) {
	info, found := refdata.Currency(currency)
	if !found {
		return 0, false
	}
	return int(info.MinorUnitScale), true
}
