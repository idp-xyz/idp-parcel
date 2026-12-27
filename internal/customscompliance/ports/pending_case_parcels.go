package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// CrossBorderParcel 是一件在 parcel-shipment 当前已接受委托里、寄件国与收件国不同的包裹。国家码已去空白转大写；单据号是那份
// 委托的运单号，没有号的委托为空。
type CrossBorderParcel struct {
	ShipmentRequest string
	DocumentNumber  string
	Customer        string
	Parcel          string
	SenderCountry   string
	DeliveryCountry string
	SubmittedAt     time.Time
	// Cancelled 为真即这件已取消、不会再走。
	Cancelled bool
	// FinalOutcome 是这件走完时的结果（提供方的终局词形），FinalAt 是它发生的时间；还在途的两格皆空。
	FinalOutcome string
	FinalAt      time.Time
}

// CrossBorderParcelCursor 是跨境包裹翻页键，按（建单时间，委托，包裹）递减；取上一页最后一件。
type CrossBorderParcelCursor struct {
	SubmittedAt     time.Time
	ShipmentRequest string
	Parcel          string
}

// CrossBorderParcelSource 列租户当前已接受委托里的跨境包裹（提供方是 parcel-shipment），最近建单的在前。olderThan 为 nil
// 从最近的读起，否则答比它更早的；limit 必须为正。
type CrossBorderParcelSource interface {
	ListCrossBorderAcceptedParcelsNewestFirst(
		ctx context.Context,
		tenant domain.TenantID,
		olderThan *CrossBorderParcelCursor,
		limit int,
	) ([]CrossBorderParcel, error)
}

// RequiredCaseRuleView 列租户在建案要求规则册上答「要建案」的全部规则。答「不要求」的不列：待建清关单只收要建案的方向。
type RequiredCaseRuleView interface {
	ListRequiredCaseRules(ctx context.Context, tenant domain.TenantID) ([]CaseRequirementRuleEntry, error)
}

// CaseRequirementRuleView 列租户建案要求规则册上的全部规则，答要建案的与答不要求的都在：准入判断要分得开「声明了不用立清关单」
// 与「还没登」。
type CaseRequirementRuleView interface {
	ListCaseRequirementRules(ctx context.Context, tenant domain.TenantID) ([]CaseRequirementRuleEntry, error)
}

// ParcelCaseDirectionView 答一批包裹各在哪些方向上已经在某张关务案件里。不在任何案件里的包裹不出现在答案里。
type ParcelCaseDirectionView interface {
	CaseDirectionsOfParcels(
		ctx context.Context,
		tenant domain.TenantID,
		parcels []string,
	) (map[string][]domain.ManifestDirection, error)
}
