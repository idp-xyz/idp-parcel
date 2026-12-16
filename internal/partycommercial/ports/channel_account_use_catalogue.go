package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// ChannelAccountUseRow 是渠道账号使用授权目录上的一行：一笔授权的最新修订。Status 是册上存的`已发布`或`已撤销`；自然到期
// 不是状态（ADR-0093 决定三），由消费方对有效区间判断。撤销三格只在 HasRevocation 时有意义。
type ChannelAccountUseRow struct {
	TenantID          string
	AuthorizationID   string
	Revision          int
	ChannelAccountID  string
	GrantorPartyID    string
	GranteePartyID    string
	ChannelProductID  string
	Scope             string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	Status            string
	PublishedAt       time.Time
	HasRevocation     bool
	RevokedAt         time.Time
	RevocationBasis   string
	RegisteredAt      time.Time
}

// ChannelAccountUseCatalogueRead 是渠道账号使用授权目录的列表读口与单笔授权的修订链：列表的行是各笔授权的最新修订，修订链按
// 登记标识展开（首次登记、改有效期、撤销各是一笔）。租户在签名上、Limit 非正拒，判据同 ChannelProductCatalogueRead。
type ChannelAccountUseCatalogueRead interface {
	ListChannelAccountUses(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ChannelAccountUseRow], error)
	ListChannelAccountUseRevisions(
		ctx context.Context,
		tenant domain.TenantID,
		authorization domain.ChannelAccountUseAuthorizationID,
	) ([]ChannelAccountUseRow, error)
}

// ChannelAccountUsePages 是 /commercial-channel-account-uses 的查询声明。channelProductId、accountId 与 granteeId 是按一个
// 渠道、一个账号或一个被授权人读它名下授权用的三维：开放标识、整串相等比，判据同 ChannelProductPages 的 providerId。
var ChannelAccountUsePages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "commercial-channel-account-uses",
	Sorts: []cataloguepage.SortDimension{
		{Name: "registeredAt", Kind: cataloguepage.Instant},
		{Name: "authorizationId", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "registeredAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "channelProductId"},
		{Name: "accountId"},
		{Name: "granteeId"},
	},
})
