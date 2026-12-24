package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// UndeclaredServiceProduct 是筛选维 serviceProduct 上「没报服务产品」那一格的取值。没报产品的委托说不出走哪条渠道映射，要人挑，
// 所以调用方按产品收窄时要能把它们一并要回来。
const UndeclaredServiceProduct = "*"

// UnlabelledShipmentPages 是「还要出面单的委托」列表（GET /unlabelled-shipments）的声明，一票一行。
//
// 缺省序是提交时刻正序：等得最久的在最上面。serviceProduct 是委托申报的服务产品：要不要走渠道出面单由产品有没有渠道映射决定，
// 映射归 party-commercial，本上下文读不到，所以不按产品筛时走自己网络的产品也在里面，由调用方把有映射的那些产品给进来。
var UnlabelledShipmentPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "unlabelled-shipments",
	Sorts: []cataloguepage.SortDimension{
		{Name: "submittedAt", Kind: cataloguepage.Instant},
		{Name: "shipmentRequestId", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "submittedAt"},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters:     []cataloguepage.FilterDimension{{Name: "customerAccountId"}, {Name: "serviceProduct"}},
})

// UnlabelledShipmentRecord 是一票还要出面单的委托：Parcels 只有还要出的那几件，按申报的先后。
type UnlabelledShipmentRecord struct {
	ShipmentRequestSummaryRecord
	AcceptedAt time.Time
	// ServiceProduct 为空即委托没报服务产品。
	ServiceProduct string
	// 去处两格与买面单用的是同一处：客户改过收件地址的，照采用的那一版；待复核、没报或清空了的为空。
	DestinationCountry    string
	DestinationPostalCode string
	Parcels               []UnlabelledParcelRecord
}

// UnlabelledParcelRecord 是还要出面单的一件。StopRequestedAt 是客户申请停下而还没有人定去向的时刻，没有即零值。
// LastTransaction 与 LastSelection 是这一件上最近的一笔面单交易与最近的一次择优，两样都没有即没出过；择优只比一笔里的头一件，
// 同一笔的别的件上没有。
type UnlabelledParcelRecord struct {
	Parcel               domain.DeclaredParcelID
	CustomerParcelNumber string
	StopRequestedAt      time.Time
	LastTransaction      *LastLabelTransaction
	LastSelection        *LastChannelSelection
}

// LastLabelTransaction 是一件包裹上最近那一笔已定案的面单交易落在这一件上的结果。FollowUpKinds 含义同 LabelTransactionParcelRow。
type LastLabelTransaction struct {
	TransactionID  domain.LabelTransactionID
	State          domain.LabelTransactionState
	ChannelAccount string
	EstablishedAt  time.Time
	Accepted       bool
	Identifier     string
	Reason         string
	FollowUpKinds  []domain.FollowUpActionKind
}

// LastChannelSelection 是一件包裹上最近的一次择优。
type LastChannelSelection struct {
	DecisionID domain.ChannelSelectionDecisionID
	Conclusion domain.ChannelSelectionConclusion
	Mapping    string
	DecidedAt  time.Time
}

// UnlabelledShipments 答哪些已接受的委托还有件要出面单。
//
// 一件算「还要出」：没有当前终局、没有有效取消、收寄后处置没有定成拦截、退运或终止，继续尝试没有受控关闭，而且手上没有还算数的
// 面单——没有哪一笔交易在等结果，也没有哪一笔受理了它而没被渠道作废、没被换单替代。「还算数」与发往渠道之前逐件核的是同一条
// （application 的 standingLabels），只多一格：已建立而还没提交的那一笔也算在办，不请人另出一张。
type UnlabelledShipments interface {
	ListUnlabelledShipments(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[UnlabelledShipmentRecord], error)
}
