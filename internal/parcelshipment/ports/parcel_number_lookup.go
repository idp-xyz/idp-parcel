package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// ParcelNumberKind 说一个号码是凭什么认到那件包裹的。前三格是本上下文自己的标识，其余取外部标识关联的类型原词
// （domain.ExternalIdentifierKind）。
type ParcelNumberKind string

const (
	ParcelNumberIsParcelID          ParcelNumberKind = "PARCEL_ID"
	ParcelNumberIsShipmentRequestID ParcelNumberKind = "SHIPMENT_REQUEST_ID"
	ParcelNumberIsDocumentNumber    ParcelNumberKind = "DOCUMENT_NUMBER"
)

// ParcelNumberMatch 是一个号码此刻指着的一件包裹。一个号码可以指着几件：运单号指着那张运单的每一件；客户包裹号只在一个客户账户里
// 唯一，两家客户报了同一个号就指着两件不同的包裹——那是号码本身说不清，由问的人改用别的号，这里不替他挑。
type ParcelNumberMatch struct {
	Number            string
	Kind              ParcelNumberKind
	Parcel            domain.DeclaredParcelID
	Cancelled         bool
	ShipmentRequestID domain.ShipmentRequestID
	// DocumentNumber 是那张运单的运单号；没有号时是空串。
	DocumentNumber string
	// CustomerAccountID 是那张运单的客户。
	CustomerAccountID domain.CustomerAccountID
}

// ParcelNumberLookup 按一组号码在作用域内认包裹：单据上抄来的是包裹号、运单号、客户给的包裹号、承运商面单上的号还是平台箱标，录单据的人
// 说不清也不必说清。只认已接受的运单——没接受的还没有要运的包裹；外部标识只认此刻仍关联着的，被作废或替代的号不指任何包裹。逐字比对。
// 认不到的号码不出现在答复里，不说明是没有、没接受还是在作用域外。
type ParcelNumberLookup interface {
	LookUpParcelNumbers(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		numbers []string,
	) ([]ParcelNumberMatch, error)
}
