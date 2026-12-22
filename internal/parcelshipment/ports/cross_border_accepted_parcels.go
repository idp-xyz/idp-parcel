package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// CrossBorderAcceptedParcel 是当前已接受委托里的一件声明包裹，那份委托当前提交版本上的寄件国与收件国都报了、且不是同一国。
// 国家码去空白、转大写交出；两端有一端没报的不在列——说不出跨不跨境，交给消费方也判不了。
type CrossBorderAcceptedParcel struct {
	ShipmentRequestID string
	// DocumentNumber 是委托的单据号（运单号）；上线前开立、或开立时没取到号的委托为空。
	DocumentNumber  string
	CustomerAccount string
	Parcel          string
	SenderCountry   string
	DeliveryCountry string
	SubmittedAt     time.Time
	// Cancelled 为真即这件有一份有效取消、又没有当前终局：不会再走了。既有终局又有取消的按终局算，不标取消。
	Cancelled bool
	// FinalOutcome 是这件当前终局的种类（domain.ResponsibilityOutcomeKind 的词形），FinalAt 是它发生的时间；还在途的两格皆空。
	// 面单渠道件由承运商首次有效收寄形成的终局也算在途：面单服务到此为止，货才刚交出去。
	FinalOutcome string
	FinalAt      time.Time
}

// CrossBorderAcceptedParcelCursor 是翻页键：按（建单时间，委托标识，包裹）递减，最近建单的在前；取上一页最后一件。
type CrossBorderAcceptedParcelCursor struct {
	SubmittedAt       time.Time
	ShipmentRequestID string
	Parcel            string
}

// CrossBorderAcceptedParcelListing 按租户列当前已接受委托里寄收两国不同的包裹：读委托的当前投影列与快照里当前提交版本的
// 地址要素，另带这一件走完了没有（当前终局、有效取消）。只列不判——这件货要不要清关、清到哪一步是 customs-compliance 的事。
//
// 最近建单的在前：消费方只扫得起最近的一段，而没立案就出境的正是新受理的那几件。olderThan 为 nil 从最近的读起，否则答比它
// 更早的；limit 必须为正。
type CrossBorderAcceptedParcelListing interface {
	ListCrossBorderAcceptedParcelsNewestFirst(
		ctx context.Context,
		tenant domain.TenantID,
		olderThan *CrossBorderAcceptedParcelCursor,
		limit int,
	) ([]CrossBorderAcceptedParcel, error)
}

// AcceptedParcelCountries 是一件包裹所在当前已接受委托的寄件国与收件国（去空白、转大写；没报的那一端为空）。
type AcceptedParcelCountries struct {
	SenderCountry   string
	DeliveryCountry string
}

// AcceptedParcelCountryView 按（租户，包裹）答它所在的当前已接受委托报的寄收两国。found=false 即这件包裹不在任何当前已接受委托里，
// 或同时在不止一份里——后者是本上下文自己的坏状态，说不出是哪一份的国家，答不出比替它挑一份诚实。只答不判。
type AcceptedParcelCountryView interface {
	FindAcceptedParcelCountries(ctx context.Context, tenant domain.TenantID, parcel string) (AcceptedParcelCountries, bool, error)
}
