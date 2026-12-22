package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// ParcelCountryView 按（租户，包裹）答这件包裹的寄件国与收件国（提供方是 parcel-shipment 的当前已接受委托）。found=false 即说
// 不出——包裹不在任何当前已接受委托里，或提供方答不出唯一一份；读不动走 error。动作准入拿它补全一张清关单的辖区：覆盖名单
// 说不全的海外属地，以这件包裹自己的那一国为准（domain.ObjectCustomsScope.LocalizeTo）。
type ParcelCountryView interface {
	LoadParcelCountries(ctx context.Context, tenant domain.TenantID, object domain.DeclaredParcelReference) (domain.ParcelCountries, bool, error)
}
