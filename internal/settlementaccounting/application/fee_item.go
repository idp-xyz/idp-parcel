package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// FeeItemNotCataloguedError 是一笔登记指着的费用项目不在本租户的费用项目目录里。Error() 就是给登记方看的那一句。
//
// 各本参数册只记编码，打错一个字母就成了一个谁也不认的新项目：费用照样形成，却对不上确认条件、归属日与分摊规则，到经营核算
// 才露出来。所以登记时就拦，归「先去目录登记再来」那一格。
type FeeItemNotCataloguedError struct {
	feeItem string
}

func (err *FeeItemNotCataloguedError) Error() string {
	return fmt.Sprintf("费用项目 %s 不在费用项目目录里，先在目录登记它", err.feeItem)
}

// FeeItem 是那个目录里没有的编码。
func (err *FeeItemNotCataloguedError) FeeItem() string { return err.feeItem }

// PricingChargeCodeNotCataloguedError 是一行映射指着的计价费用代码不在计价费用代码目录里。Error() 就是给登记方看的那一句。
type PricingChargeCodeNotCataloguedError struct {
	code string
}

func (err *PricingChargeCodeNotCataloguedError) Error() string {
	return fmt.Sprintf("计价费用代码 %s 不在计价费用代码目录里，先到「账务 › 费用代码」登记它", err.code)
}

// ChargeCode 是那个目录里没有的码。
func (err *PricingChargeCodeNotCataloguedError) ChargeCode() string { return err.code }

// requireCatalogued 问目录这个编码在不在；不在交回 FeeItemNotCataloguedError。
func requireCatalogued(ctx context.Context, catalogue ports.FeeItemCatalogue, tenant domain.TenantID, feeItem domain.FeeItemReference) error {
	found, err := catalogue.FeeItemCatalogued(ctx, tenant, feeItem)
	if err != nil {
		return fmt.Errorf("look up fee item catalogue: %w", err)
	}
	if !found {
		return &FeeItemNotCataloguedError{feeItem: feeItem.String()}
	}
	return nil
}

// RegisterFeeItemHandler 给费用项目目录登一版：新编码落第一版，同名重放，换名追加一版；登记的人照着的已不是最新一版的不收。落库时刻不是载荷的一格。
type RegisterFeeItemHandler struct {
	items ports.FeeItemRegister
	clock ports.Clock
}

func NewRegisterFeeItemHandler(items ports.FeeItemRegister, clock ports.Clock) (*RegisterFeeItemHandler, error) {
	if items == nil || clock == nil {
		return nil, fmt.Errorf("%w: fee item register", ErrNilDependency)
	}
	return &RegisterFeeItemHandler{items: items, clock: clock}, nil
}

func (handler *RegisterFeeItemHandler) RegisterFeeItem(
	ctx context.Context,
	tenant domain.TenantID,
	registration domain.FeeItemRegistration,
) (ports.CatalogueRegistrationEffect, error) {
	if tenant.String() == "" || registration.FeeItem().String() == "" {
		return 0, fmt.Errorf("%w: fee item", domain.ErrBlankValue)
	}
	effect, err := handler.items.SaveFeeItem(ctx, tenant, registration, handler.clock.Now())
	if err != nil || effect != ports.CatalogueConflict {
		return effect, err
	}
	if registration.Seen().Unregistered() {
		return 0, &StaleRegistrationError{cause: fmt.Sprintf("%s 刚有人登了；没有动它", registration.FeeItem())}
	}
	return 0, &StaleRegistrationError{cause: fmt.Sprintf("%s 的名称刚有人改过；没有动它，关上再打开，照现在的改", registration.FeeItem())}
}
