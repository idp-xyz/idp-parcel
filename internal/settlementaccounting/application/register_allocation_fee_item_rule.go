package application

import (
	"context"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// RegisterAllocationFeeItemRuleHandler 登记一个本公司费用项目上的共享金额用哪一版分摊规则。哪项费用怎么摊是租户取值，
// 本口不预选；那一版选用哪套分法另在分法册。新登一行同笔记下这一户的重算请求，先前因没登规则答成本不全的包裹由派发进程
// 分批重算出数。
type RegisterAllocationFeeItemRuleHandler struct {
	rules     ports.AllocationFeeItemRuleStore
	catalogue ports.FeeItemCatalogue
	rederive  TenantOperatingRederiveRequester
	clock     ports.Clock
}

func NewRegisterAllocationFeeItemRuleHandler(
	rules ports.AllocationFeeItemRuleStore,
	catalogue ports.FeeItemCatalogue,
	rederive TenantOperatingRederiveRequester,
	clock ports.Clock,
) (*RegisterAllocationFeeItemRuleHandler, error) {
	if rules == nil || catalogue == nil || rederive == nil || clock == nil {
		return nil, fmt.Errorf("%w: allocation fee item rule", ErrNilDependency)
	}
	return &RegisterAllocationFeeItemRuleHandler{rules: rules, catalogue: catalogue, rederive: rederive, clock: clock}, nil
}

func (handler *RegisterAllocationFeeItemRuleHandler) Register(
	ctx context.Context,
	tenant domain.TenantID,
	feeItem string,
	rule domain.AllocationRuleVersionReference,
) (ports.CatalogueRegistrationEffect, error) {
	feeItem = strings.TrimSpace(feeItem)
	if tenant.String() == "" || feeItem == "" || rule.String() == "" {
		return 0, fmt.Errorf("%w: allocation fee item rule", domain.ErrBlankValue)
	}
	reference, err := domain.NewFeeItemReference(feeItem)
	if err != nil {
		return 0, err
	}
	if err := requireCatalogued(ctx, handler.catalogue, tenant, reference); err != nil {
		return 0, err
	}
	at := handler.clock.Now()
	effect, err := handler.rules.SaveAllocationFeeItemRule(ctx, tenant, feeItem, rule, at)
	if err != nil {
		return 0, fmt.Errorf("register allocation fee item rule: %w", err)
	}
	if effect == ports.CatalogueRegistered {
		if err := handler.rederive.RequestDirectOperatingRederive(ctx, tenant, at); err != nil {
			return 0, fmt.Errorf("register allocation fee item rule: rederive request: %w", err)
		}
	}
	return effect, nil
}
