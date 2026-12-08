package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// EnabledCountries 答某租户此刻启用了某个国家 / 地区没有。启用范围登记册归参与方与商业，本上下文只问、不存：
// 新登记的口岸所在国，登记那一刻得是租户启用着的，没登记过与已停用同样不收（判法与服务区域覆盖国同一道门）。
//
// 交回空串即启用着；非空是提供方给登记方看的一句理由。error 只留给读册的技术失败——一次该重试的故障不能答成「没启用」。
type EnabledCountries interface {
	CountryRefusal(ctx context.Context, tenant domain.TenantID, country string) (string, error)
}
