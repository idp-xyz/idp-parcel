package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// ChannelProductSaveOutcome 是一笔渠道产品登记修订在持久化面的落点（ADR-0031 同款）。不与 MappingSaveOutcome 共用：
// 判据虽同，两册各自演进。
type ChannelProductSaveOutcome uint8

const (
	ChannelProductSaveOutcomeInvalid ChannelProductSaveOutcome = iota
	ChannelProductSaved
	ChannelProductAlreadyRegistered
	ChannelProductContentConflict
)

func (outcome ChannelProductSaveOutcome) String() string {
	switch outcome {
	case ChannelProductSaved:
		return "SAVED"
	case ChannelProductAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case ChannelProductContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// ChannelProductLookup 是渠道产品登记册的只读半边：映射、账号使用授权的登记门与择优译依据都只读最新一笔修订。
// found=false = 从未登记；读取失败走 error，不得折成 found=false。
type ChannelProductLookup interface {
	LoadLatestChannelProduct(
		ctx context.Context,
		tenant domain.TenantID,
		channel domain.ChannelProductReference,
	) (domain.ChannelProductRegistration, bool, error)
}

// ChannelProductRegistry 是渠道产品登记册的持久化面：键=租户+渠道产品标识+修订，修订不可覆盖。
type ChannelProductRegistry interface {
	ChannelProductLookup
	SaveChannelProduct(
		ctx context.Context,
		registration domain.ChannelProductRegistration,
	) (ChannelProductSaveOutcome, error)
}

// ChannelProductRow 是渠道产品目录上的一行：一个渠道产品的一笔登记修订。CarrierPartyID 为空即没声明标称承运商。
// 行上不带状态：停用是带结束时刻的修订，是否还收新的引用由消费方对区间判断，判据同 ProductChannelMappingRow。
type ChannelProductRow struct {
	TenantID          string
	ChannelProductID  string
	Revision          int
	Name              string
	ProviderPartyID   string
	CarrierPartyID    string
	Basis             string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	RegisteredAt      time.Time
}

// ChannelProductCatalogueRead 是渠道产品目录的列表读口：目录行是各渠道产品的最新修订，修订链按单个渠道产品展开。
// 租户在签名上、Limit 非正拒，判据同 ProductChannelMappingCatalogueRead；不在册的渠道产品修订链答空列表。
type ChannelProductCatalogueRead interface {
	ListChannelProducts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ChannelProductRow], error)
	ListChannelProductRevisions(
		ctx context.Context,
		tenant domain.TenantID,
		channel domain.ChannelProductReference,
	) ([]ChannelProductRow, error)
}

// ChannelProductPages 是 /commercial-channel-products 的查询声明。providerId 与 carrierId 是按一家单位读它名下渠道用的
// 两维：开放标识、整串相等比，判据同 PartyRelationshipPages 的 holderId。
var ChannelProductPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "commercial-channel-products",
	Sorts: []cataloguepage.SortDimension{
		{Name: "registeredAt", Kind: cataloguepage.Instant},
		{Name: "channelProductId", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "registeredAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "providerId"},
		{Name: "carrierId"},
	},
})
