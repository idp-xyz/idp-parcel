package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// AcceptedAtView 按（租户，声明包裹身份）答覆盖它的委托作出接受决定的时间。消费方是 visibility-exception：按接单起算的首次
// 索赔期限要这一刻，而它手里只有索赔项的目标包裹。
//
// 第二个返回值为假即「没有」：对象不属任何已接受委托的成员集合，含集运单元与不可见对象，不区分不存在、他租户与未授权。读面坏了、
// 一件包裹落在两份已接受委托里，都是 error。与 CommercialResolutionReferenceView 走同一条包裹 → 委托的路，仍各立一口、一口一问。
type AcceptedAtView interface {
	LoadAcceptedAt(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) (time.Time, bool, error)
}
