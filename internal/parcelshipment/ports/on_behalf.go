package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// OnBehalfRecord 是一次运单代录的留痕（dox/decisions.md「运单代录」）：谁代录的、凭客户的哪一份指令原件。命令本身的结果
// 不在这里——它在委托、撤回决定或取消决定各自的册上。Parcel 只在取消上有，提交与撤回为空。
type OnBehalfRecord struct {
	TenantID          domain.TenantID
	Kind              domain.OnBehalfCommandKind
	RequestKey        string
	Parcel            string
	ShipmentRequestID domain.ShipmentRequestID
	CustomerAccount   domain.CustomerAccountID
	RecordedBy        string
	Original          string
	RecordedAt        time.Time
}

// OnBehalfRecordStore 落代录留痕。同一把键（租户、命令种类、代录请求键、包裹）重放不写第二行：先落的那一行就是这次代录
// 的留痕。
type OnBehalfRecordStore interface {
	RecordOnBehalf(ctx context.Context, record OnBehalfRecord) error
}

// CustomerAccountStanding 答一个客户账户此刻能不能替它建新委托：在本租户的客户账户册上、已生效、没停用。
//
// 只有代录提交问它：首方客户渠道的账户取自客户端册上那一行的绑定，登记那一行时已经核过；代录的账户是代录人指名的，不核
// 就会建出一份挂在不存在的账户名下的委托——它没有合同可解析，接受链永远停在商业依据未定，谁也续办不了。读不动交回错误，
// 不折成不在册。
type CustomerAccountStanding interface {
	CustomerAccountInEffect(ctx context.Context, tenant domain.TenantID, account domain.CustomerAccountID, at time.Time) (bool, error)
}
