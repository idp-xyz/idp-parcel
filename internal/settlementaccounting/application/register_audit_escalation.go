package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// RegisterAuditEscalationCeilingHandler 登记越权升级的金额上限。落库时刻不是载荷的一格。
type RegisterAuditEscalationCeilingHandler struct {
	ceilings ports.AuditEscalationCeilingRegister
	clock    ports.Clock
	// enabled 接上之后，新登记的上限的币种才过启用范围这道门（见 ports.EnabledCurrencies）。
	enabled ports.EnabledCurrencies
}

// WithEnabledCurrencies 给登记编排接上启用范围的门。
func (handler *RegisterAuditEscalationCeilingHandler) WithEnabledCurrencies(enabled ports.EnabledCurrencies) *RegisterAuditEscalationCeilingHandler {
	handler.enabled = enabled
	return handler
}

func NewRegisterAuditEscalationCeilingHandler(
	ceilings ports.AuditEscalationCeilingRegister,
	clock ports.Clock,
) (*RegisterAuditEscalationCeilingHandler, error) {
	if ceilings == nil || clock == nil {
		return nil, fmt.Errorf("%w: audit escalation ceiling", ErrNilDependency)
	}
	return &RegisterAuditEscalationCeilingHandler{ceilings: ceilings, clock: clock}, nil
}

func (handler *RegisterAuditEscalationCeilingHandler) RegisterAuditEscalationCeiling(
	ctx context.Context,
	tenant domain.TenantID,
	registration domain.AuditEscalationCeilingRegistration,
) (ports.CatalogueRegistrationEffect, error) {
	if tenant.String() == "" {
		return 0, fmt.Errorf("%w: tenant", domain.ErrBlankValue)
	}
	effect, err := handler.ceilings.SaveAuditEscalationCeiling(ctx, tenant, registration, handler.clock.Now())
	if err != nil {
		return 0, err
	}
	if effect == ports.CatalogueConflict {
		return 0, staleAuditParameter(fmt.Sprintf("%s 超过多少要升级", registration.Currency()), registration.Seen())
	}
	// 头一回登才过启用范围的门：重放不问，改已有的上限也不问——币种停用以后，在途的账单照样要审。被拒时交回 *CurrencyNotEnabledError，环境事务回滚。
	if effect == ports.CatalogueRegistered && !registration.Seen().Changes() {
		if err := refuseNewRegistrationInCurrency(ctx, handler.enabled, tenant, registration.Currency()); err != nil {
			return 0, err
		}
	}
	return effect, nil
}
