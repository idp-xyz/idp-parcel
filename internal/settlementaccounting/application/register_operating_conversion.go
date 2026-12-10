package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// RegisterOperatingConversionHandler 登记一户的本位币与某一种外币的汇率序列。本位币与汇率来源都是租户取值，本口不预选。
// 新登一行之后同笔记下这一户的重算请求，由派发进程分批重算：先前因币种不同答待判断的包裹随之出数，不等下一件事实；
// 不同笔重算整户，存量大时登记不会超时。
type RegisterOperatingConversionHandler struct {
	conversions ports.OperatingConversionStore
	rederive    TenantOperatingRederiveRequester
	clock       ports.Clock
}

func NewRegisterOperatingConversionHandler(
	conversions ports.OperatingConversionStore,
	rederive TenantOperatingRederiveRequester,
	clock ports.Clock,
) (*RegisterOperatingConversionHandler, error) {
	if conversions == nil || rederive == nil || clock == nil {
		return nil, fmt.Errorf("%w: operating conversion", ErrNilDependency)
	}
	return &RegisterOperatingConversionHandler{conversions: conversions, rederive: rederive, clock: clock}, nil
}

func (handler *RegisterOperatingConversionHandler) Register(
	ctx context.Context,
	tenant domain.TenantID,
	conversion domain.OperatingConversion,
) (ports.CatalogueRegistrationEffect, error) {
	if tenant.String() == "" || conversion.Series() == "" {
		return 0, fmt.Errorf("%w: operating conversion", domain.ErrBlankValue)
	}
	at := handler.clock.Now()
	effect, err := handler.conversions.SaveOperatingConversion(ctx, tenant, conversion, at)
	if err != nil {
		return 0, fmt.Errorf("register operating conversion: %w", err)
	}
	if effect == ports.CatalogueRegistered {
		if err := handler.rederive.RequestDirectOperatingRederive(ctx, tenant, at); err != nil {
			return 0, fmt.Errorf("register operating conversion: rederive request: %w", err)
		}
	}
	return effect, nil
}
