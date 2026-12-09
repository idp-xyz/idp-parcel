package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// TenantOperatingRederiver 是登记换算之后按新换算重算这一户直接成本毛利的那一口，由 DeriveDirectOperatingResultsHandler 满足。
type TenantOperatingRederiver interface {
	RederiveTenant(ctx context.Context, tenant domain.TenantID) (int, error)
}

// RegisterOperatingConversionHandler 登记一户的本位币与某一种外币的汇率序列。本位币与汇率来源都是租户取值，本口不预选。
// 新登一行之后同笔重算这一户：先前因币种不同答待判断的包裹此刻就出数，不等下一件事实。
type RegisterOperatingConversionHandler struct {
	conversions ports.OperatingConversionStore
	rederiver   TenantOperatingRederiver
	clock       ports.Clock
}

func NewRegisterOperatingConversionHandler(
	conversions ports.OperatingConversionStore,
	rederiver TenantOperatingRederiver,
	clock ports.Clock,
) (*RegisterOperatingConversionHandler, error) {
	if conversions == nil || rederiver == nil || clock == nil {
		return nil, fmt.Errorf("%w: operating conversion", ErrNilDependency)
	}
	return &RegisterOperatingConversionHandler{conversions: conversions, rederiver: rederiver, clock: clock}, nil
}

func (handler *RegisterOperatingConversionHandler) Register(
	ctx context.Context,
	tenant domain.TenantID,
	conversion domain.OperatingConversion,
) (ports.CatalogueRegistrationEffect, error) {
	if tenant.String() == "" || conversion.Series() == "" {
		return 0, fmt.Errorf("%w: operating conversion", domain.ErrBlankValue)
	}
	effect, err := handler.conversions.SaveOperatingConversion(ctx, tenant, conversion, handler.clock.Now())
	if err != nil {
		return 0, fmt.Errorf("register operating conversion: %w", err)
	}
	if effect == ports.CatalogueRegistered {
		if _, err := handler.rederiver.RederiveTenant(ctx, tenant); err != nil {
			return 0, fmt.Errorf("register operating conversion: rederive: %w", err)
		}
	}
	return effect, nil
}
