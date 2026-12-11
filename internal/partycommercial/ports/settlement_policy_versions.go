package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// SettlementPolicyVersionsView 按对象答一份结算政策在本租户已发布的各版本，新登的在前；一版都没有交回空、不是错误。
//
// 问话的一方（结算账户登记）手里只有账户键上的政策对象，要核的是账户的法人、相对方与币种对不对得上这份政策：计费按采用的那一版
// 拼账户键找账户，对不上的账户登进去只会让计费停在「结算账户还没登记」。行就是册上列的那一行（SettlementPolicyRow），
// 不另立一套转写；结算政策册只收已发布的版本（行外键到已发布版本册），所以在册即已发布。
type SettlementPolicyVersionsView interface {
	LoadSettlementPolicyVersions(ctx context.Context, tenant domain.TenantID, object domain.CommercialObjectID) ([]SettlementPolicyRow, error)
}
