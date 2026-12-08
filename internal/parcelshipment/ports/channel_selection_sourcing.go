package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件是渠道择优取数那一侧的口：取数登记册、并列裁决册，以及择优计价要的那几样委托申报。

// ChannelSelectionSourcingRecord 是登记册上的一条：登记本体加修订号、登记时刻与登记人。只增修订：同一范围再登一条即新
// 修订，旧的留着。
type ChannelSelectionSourcingRecord struct {
	Sourcing     domain.ChannelSelectionSourcing
	Revision     int64
	RegisteredAt time.Time
	RegisteredBy string
}

// ChannelSelectionSourcingRegistry 存取渠道择优取数登记。
//
// Register 只在事务里写，交回这一笔落成的修订号。FindCurrent 按（租户，商业范围）取最新修订；没登过即 found 为假，不是
// 错误——那正是「未配置」。ListCurrent 列本租户每个范围的最新修订。
type ChannelSelectionSourcingRegistry interface {
	Register(ctx context.Context, sourcing domain.ChannelSelectionSourcing, registeredAt time.Time, registeredBy string) (int64, error)
	FindCurrent(ctx context.Context, tenant domain.TenantID, scope domain.CommercialScopeReference) (ChannelSelectionSourcingRecord, bool, error)
	ListCurrent(ctx context.Context, tenant domain.TenantID) ([]ChannelSelectionSourcingRecord, error)
}

// ChannelTieRulingRegistry 追加并列裁决。一条择优决定至多一条裁决；只在事务里写，与它所裁的那条决定同笔。
type ChannelTieRulingRegistry interface {
	Append(ctx context.Context, ruling domain.ChannelTieRuling) error
}

// ChannelSelectionParcelFacts 是择优计价要从委托资料上读的那几样：寄件与收件的邮编，这一件申报的重量与尺寸。取字面值
// 与单位，不换算；没申报的格留空，由用它的一侧判够不够。
type ChannelSelectionParcelFacts struct {
	OriginPostalCode      string
	DestinationPostalCode string
	// DestinationAddressNature 是收件地址性质原词，没报为空：卡上读它的规则按待判断出局，不套默认。
	DestinationAddressNature string
	WeightValue              string
	WeightUnit               string
	Length                   string
	Width                    string
	Height                   string
	DimensionUnit            string
}

// ChannelSelectionParcelFactsSource 按（租户，包裹）从它所属的已接受委托上读择优计价要的申报。包裹不属任何已接受委托
// 即 found 为假。
type ChannelSelectionParcelFactsSource interface {
	LoadChannelSelectionParcelFacts(ctx context.Context, tenant domain.TenantID, parcel domain.DeclaredParcelID) (ChannelSelectionParcelFacts, bool, error)
}
