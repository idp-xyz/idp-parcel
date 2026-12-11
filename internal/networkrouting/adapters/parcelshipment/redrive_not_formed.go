package parcelshipment

import (
	"context"
	"errors"
	"fmt"

	nrinbox "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/inbox"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// CurrentAcceptedParcelSource 按（租户，包裹）反查当前已接受委托的完整来源身份与当前提交版本，由 parcel-shipment 的委托
// 仓储满足（*pspostgres.ShipmentRequests 的同名方法）。
type CurrentAcceptedParcelSource interface {
	FindCurrentAcceptedByParcel(
		ctx context.Context,
		tenant psdomain.TenantID,
		parcel psdomain.DeclaredParcelID,
	) (psdomain.CurrentAcceptedParcelTarget, bool, error)
}

// NotFormedRedriveAdapter 是 nrinbox.NotFormedRedriveConsumer 的真实处理方：把一行未形成登记按受理那一拍原样再跑一次。
//
// 「原样」是字面意思：从 parcel-shipment 取回同一份接受决定，按接受决定信封的同一套译法重建那封信——同一个决定标识、
// 同一版提交、同一份地理投影——再交给接受那一路的处理方（RouteOnAcceptanceAdapter）。于是交接关联与指纹都与当初那一拍
// 相同，编排按重放走：已定出路线的包裹按判断键找回，停住的那几件拿此刻的证据再判。另立一条再判路径，就会有一处取法与
// 受理那一拍漂开，而判断键与交接登记册都以它们认身份。
type NotFormedRedriveAdapter struct {
	targets  CurrentAcceptedParcelSource
	requests AcceptedRequestSource
	route    *RouteOnAcceptanceAdapter
}

func NewNotFormedRedriveAdapter(
	targets CurrentAcceptedParcelSource,
	requests AcceptedRequestSource,
	route *RouteOnAcceptanceAdapter,
) (*NotFormedRedriveAdapter, error) {
	switch {
	case targets == nil:
		return nil, fmt.Errorf("network routing parcelshipment adapter: current accepted parcel source is nil")
	case requests == nil:
		return nil, fmt.Errorf("network routing parcelshipment adapter: request source is nil")
	case route == nil:
		return nil, fmt.Errorf("network routing parcelshipment adapter: route on acceptance is nil")
	}
	return &NotFormedRedriveAdapter{targets: targets, requests: requests, route: route}, nil
}

var _ nrinbox.NotFormedRedriver = (*NotFormedRedriveAdapter)(nil)

// RedriveNotFormed 重建接受决定再交给接受那一路。这一行已不是当前接受的那一份（委托换了受理基线、不再是已接受，或包裹已
// 不在任何已接受委托里）是答案：那一格的路由义务随之没了，新基线有它自己的接受决定与交接。可重投的停顿包上
// nrinbox.ErrNotFormedRedriveUndecided 交回；其余原样上抛，要人去看。
func (adapter *NotFormedRedriveAdapter) RedriveNotFormed(ctx context.Context, record nrports.InitialRouteNotFormedRecord) error {
	key := record.Key
	tenant, err := psdomain.NewTenantID(key.TenantID.String())
	if err != nil {
		return fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	parcel, err := psdomain.NewDeclaredParcelID(key.DeclaredParcelID.String())
	if err != nil {
		return fmt.Errorf("%w: parcel: %v", ErrUntranslatableAnswer, err)
	}
	target, found, err := adapter.targets.FindCurrentAcceptedByParcel(ctx, tenant, parcel)
	switch {
	case errors.Is(err, psdomain.ErrAmbiguousParcelTarget):
		return fmt.Errorf("%w: parcel %q: %v", ErrAcceptedRequestInconsistent, parcel, err)
	case err != nil:
		return fmt.Errorf("%w: find current accepted parcel %q: %v", nrinbox.ErrNotFormedRedriveUndecided, parcel, err)
	case !found,
		target.Identity().CustomerAccountID().String() != key.CustomerAccountID.String(),
		target.ShipmentRequestID().String() != key.ShipmentRequestID.String():
		return nil
	}
	identity := target.Identity()
	request, found, err := adapter.requests.FindBySourceIdentity(ctx, identity)
	if err != nil {
		return fmt.Errorf("%w: load accepted shipment request: %v", nrinbox.ErrNotFormedRedriveUndecided, err)
	}
	if !found {
		return fmt.Errorf("%w: shipment request %q is not visible", nrinbox.ErrNotFormedRedriveUndecided, key.ShipmentRequestID)
	}
	decision, present := request.AcceptanceDecision()
	if !present {
		return fmt.Errorf("%w: an accepted request carries no acceptance decision", ErrAcceptedRequestInconsistent)
	}
	// 比的是受理基线那一版，不是当前提交版本：接受后的资料修订会让当前版本往前走，基线不动，判断键认的是基线。
	baseline, present := request.AcceptanceBaseline()
	if !present {
		return fmt.Errorf("%w: an accepted request carries no acceptance baseline", ErrAcceptedRequestInconsistent)
	}
	if baseline.SubmissionVersionID().String() != key.AcceptanceBaseline.String() {
		return nil
	}
	// 地理投影与接受决定信封同一取法（parcel-shipment 交出接受决定时取所判那一版提交的投影）：交接指纹含它，取法一漂开，
	// 编排就把这一拍当成同关联异内容的冲突，静默不判。
	var geo psdomain.CarriedGeoProjection
	if version, ok := request.SubmissionVersionByID(baseline.SubmissionVersionID()); ok {
		geo = version.GeoProjection()
	}
	err = adapter.route.HandleAcceptedDecision(ctx, nrinbox.AcceptedDecision{
		TenantID:          identity.TenantID().String(),
		CustomerAccountID: identity.CustomerAccountID().String(),
		Source:            identity.Source().String(),
		SourceRequestKey:  identity.RequestKey().String(),
		ShipmentRequestID: target.ShipmentRequestID().String(),
		SubmissionVersion: baseline.SubmissionVersionID().String(),
		DecisionID:        decision.DecisionID().String(),
		State:             psdomain.ShipmentRequestAccepted.String(),
		Geo:               carriedGeoOf(geo),
	})
	if errors.Is(err, ErrRouteHandoffUndecided) {
		return fmt.Errorf("%w: %v", nrinbox.ErrNotFormedRedriveUndecided, err)
	}
	return err
}

// carriedGeoOf 与接受决定信封的地理维同一形状：没携带即零值（「这封没带」），携带了各格原样。
func carriedGeoOf(geo psdomain.CarriedGeoProjection) nrinbox.CarriedGeo {
	if !geo.Carried() {
		return nrinbox.CarriedGeo{}
	}
	senderCountry, senderCountryPresent := geo.Sender().Country()
	senderPostal, senderPostalPresent := geo.Sender().PostalCode()
	deliveryCountry, deliveryCountryPresent := geo.Delivery().Country()
	deliveryPostal, deliveryPostalPresent := geo.Delivery().PostalCode()
	deliveryNature, _ := geo.Delivery().AddressNature()
	return nrinbox.CarriedGeo{
		Carried:                true,
		SenderCountry:          senderCountry,
		SenderCountryPresent:   senderCountryPresent,
		SenderPostal:           senderPostal,
		SenderPostalPresent:    senderPostalPresent,
		DeliveryCountry:        deliveryCountry,
		DeliveryCountryPresent: deliveryCountryPresent,
		DeliveryPostal:         deliveryPostal,
		DeliveryPostalPresent:  deliveryPostalPresent,
		DeliveryAddressNature:  deliveryNature,
	}
}
