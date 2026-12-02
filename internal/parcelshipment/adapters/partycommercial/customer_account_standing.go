package partycommercial

import (
	"context"
	"errors"
	"fmt"
	"time"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// customerAccountRegister 是 party-commercial 货主客户账户册上「按租户读最新修订」那一格。接口留在消费方：这里只问这一格。
type customerAccountRegister interface {
	LoadLatestCustomerAccount(
		ctx context.Context,
		tenant pcdomain.TenantID,
		account pcdomain.CustomerAccountID,
	) (pcdomain.CustomerAccountRegistration, bool, error)
}

// CustomerAccountStanding 实现 psports.CustomerAccountStanding：按 party-commercial 的身份生命周期判账户在给定时点是不是
// 已生效——册上没有、生效时点没到、已停用都答否（停用只挡新决定，替它建新委托正是新决定）。
type CustomerAccountStanding struct {
	accounts customerAccountRegister
}

var _ psports.CustomerAccountStanding = (*CustomerAccountStanding)(nil)

func NewCustomerAccountStanding(accounts customerAccountRegister) (*CustomerAccountStanding, error) {
	if accounts == nil {
		return nil, errors.New("parcel shipment partycommercial: customer account standing needs the customer account register")
	}
	return &CustomerAccountStanding{accounts: accounts}, nil
}

func (standing *CustomerAccountStanding) CustomerAccountInEffect(
	ctx context.Context,
	tenant psdomain.TenantID,
	account psdomain.CustomerAccountID,
	at time.Time,
) (bool, error) {
	pcTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return false, fmt.Errorf("customer account standing: %w", err)
	}
	pcAccount, err := pcdomain.NewCustomerAccountID(account.String())
	if err != nil {
		return false, fmt.Errorf("customer account standing: %w", err)
	}
	registration, found, err := standing.accounts.LoadLatestCustomerAccount(ctx, pcTenant, pcAccount)
	if err != nil {
		return false, fmt.Errorf("customer account standing: %w", err)
	}
	if !found {
		return false, nil
	}
	return registration.Lifecycle().StatusAt(at) == pcdomain.IdentityEffective, nil
}
