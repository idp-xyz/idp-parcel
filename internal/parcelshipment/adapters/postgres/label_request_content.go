package postgres

import (
	"context"
	"fmt"
	"sort"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件让 ShipmentRequests 同时实现 ports.LabelRequestContentSource：面单请求的内容全从委托资料上读——寄收件两段走
// AddressElementsFor（地址要素的十格），逐件重量尺寸走 DeclaredMeasurementFor，客户件号走 CustomerParcelNumbers。与地址要素
// 读口同一只适配器、同一条「按（租户，包裹）找到已接受委托」的路；SQL 里没有第二套派生。
//
// 必填在这里判（寄收件的姓名、街道一、城市、邮编、国家，逐件的重量，各件同属一份委托）：缺哪格列哪格，答`缺格`而不是让渠道去拒——渠道的拒绝
// 是一次真实调用的结果（会落`失败`），而缺格是发起之前就该拦住的。

var _ ports.LabelRequestContentSource = (*ShipmentRequests)(nil)

// LoadLabelRequestContent 按交易覆盖的包裹逐件译：第一件所属的委托给寄收件两段，其余各件只取自己的重量尺寸。一次面单请求
// 只有一组寄收件，所以覆盖的各件必须属同一份委托：建交易的口只核各件各自属本租户已接受的委托，不核它们是不是同一份，
// 这里发现不是就按缺格答、点名那一件——照第一件的地址给别的委托的包裹买面单，买到的是一张寄错地方的真面单。
func (repository *ShipmentRequests) LoadLabelRequestContent(
	ctx context.Context,
	_ domain.LabelChannelEndpoint,
	transaction domain.LabelTransaction,
) (ports.LabelRequestContentAnswer, error) {
	none := ports.LabelRequestContentAnswer{}
	covered := transaction.CoveredParcels()
	if len(covered) == 0 {
		return ports.LabelRequestContentAnswer{Outcome: ports.LabelRequestContentSourceMissing}, nil
	}
	var content ports.LabelRequestContent
	var missing []string
	var addressed domain.ShipmentRequestID
	for index, parcel := range covered {
		request, found, err := repository.findAcceptedRequestCoveringParcel(ctx, transaction.Tenant(), parcel)
		if err != nil {
			return none, fmt.Errorf("load label request content: %w", err)
		}
		if !found {
			return ports.LabelRequestContentAnswer{Outcome: ports.LabelRequestContentSourceMissing, Missing: []string{"parcel " + parcel.String()}}, nil
		}
		if index == 0 {
			addressed = request.ShipmentRequestID()
			addresses, err := request.AddressElementsFor(parcel)
			if err != nil {
				return none, fmt.Errorf("load label request content: %w", err)
			}
			content.Shipper, missing = labelPartyOf(addresses.Origin(), "shipper", missing)
			content.Recipient, missing = labelPartyOf(addresses.Destination(), "recipient", missing)
		} else if request.ShipmentRequestID() != addressed {
			missing = append(missing, "parcel "+parcel.String()+" belongs to another shipment request")
		}
		measurement, err := request.DeclaredMeasurementFor(parcel)
		if err != nil {
			return none, fmt.Errorf("load label request content: %w", err)
		}
		item := ports.LabelParcelContent{Parcel: parcel}
		if declared, present := measurement.Measurement(); present {
			item.WeightValue = declared.Weight().Value().String()
			item.WeightUnit = declared.Weight().Unit().String()
			if dimensions, declared := declared.Dimensions(); declared {
				item.Length, item.Width, item.Height = dimensions.Length().String(), dimensions.Width().String(), dimensions.Height().String()
				item.DimensionUnit = dimensions.Unit().String()
			}
		} else {
			missing = append(missing, "parcel "+parcel.String()+" weight")
		}
		for _, declaration := range request.CustomerParcelNumbers() {
			if declaration.Parcel() == parcel {
				item.CustomerReference = declaration.Number().String()
			}
		}
		for _, result := range transaction.ParcelResults() {
			if result.Parcel() == parcel && result.Accepted() {
				item.ChannelIdentifier = result.Identifier().String()
			}
		}
		content.Parcels = append(content.Parcels, item)
	}
	outcome := ports.LabelRequestContentComplete
	if len(missing) > 0 {
		outcome = ports.LabelRequestContentIncomplete
		sort.Strings(missing)
	}
	return ports.LabelRequestContentAnswer{Outcome: outcome, Content: content, Missing: missing}, nil
}

// labelPartyOf 把一段地址要素的答复译成面单上的一方。已采用版本格上要素缺席、待复核、没报、无，都按「这一方整段缺」记。
func labelPartyOf(resolution domain.AddressElementsResolution, side string, missing []string) (ports.LabelPartyContent, []string) {
	elements, present := resolution.Elements()
	if !present {
		return ports.LabelPartyContent{}, append(missing, side+" address")
	}
	value := func(element domain.AddressElementName) string {
		text, _ := elements.Value(element)
		return text
	}
	party := ports.LabelPartyContent{
		Name:       value(domain.NameElement),
		Company:    value(domain.CompanyElement),
		Street1:    value(domain.Street1Element),
		Street2:    value(domain.Street2Element),
		City:       value(domain.CityElement),
		Region:     value(domain.RegionElement),
		PostalCode: value(domain.PostalCodeElement),
		Country:    value(domain.CountryCodeElement),
		Phone:      value(domain.PhoneElement),
		Email:      value(domain.EmailElement),
	}
	for field, text := range map[string]string{
		"name": party.Name, "street1": party.Street1, "city": party.City, "postalCode": party.PostalCode, "country": party.Country,
	} {
		if text == "" {
			missing = append(missing, side+"."+field)
		}
	}
	return party, missing
}
