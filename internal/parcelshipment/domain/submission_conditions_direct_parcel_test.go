package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件钉直发小包那几条提交条件的判法（dox/decisions.md「寄收件人资料」）：收件国家、邮编、地址、联系人按委托出一条
// 版本级`未定`，毛重按缺的包裹各出一条，货物明细要每行都有品名、数量、币种与价值；续办方都是客户。

func directParcelConditions(t *testing.T) domain.SubmissionConditions {
	t.Helper()
	conditions, err := domain.NewSubmissionConditions(
		domain.DeliveryCountryDeclaredCondition, domain.DeliveryPostalCodeDeclaredCondition,
		domain.DeliveryAddressDeclaredCondition, domain.RecipientContactDeclaredCondition,
		domain.EveryParcelHasDeclaredWeightCondition, domain.GoodsLinesDeclaredCondition)
	if err != nil {
		t.Fatal(err)
	}
	return conditions
}

// deliveryElements 把收件范围上的各格造成要素子段；寄件那一段留空。
func deliveryElements(t *testing.T, values map[domain.AddressElementName]string) domain.DeclaredAddressElements {
	t.Helper()
	group := domain.DeliveryPlaceDataGroup()
	entries := make([]domain.CanonicalContentEntry, 0, len(values))
	for element, value := range values {
		entries = append(entries, contentEntry(t, domain.AddressElementEntryName(group, element), value))
	}
	return domain.NewDeclaredAddressElements(domain.AddressElements{}, domain.AddressElementsOf(group, entries))
}

func completeDelivery() map[domain.AddressElementName]string {
	return map[domain.AddressElementName]string{
		domain.CountryCodeElement: "SG", domain.PostalCodeElement: "018000",
		domain.CityElement: "合成城市", domain.AddressLineElement: "合成街道 1 号",
		domain.ContactNameElement: "合成收件人", domain.ContactPhoneElement: "+65 0000 0000",
	}
}

// pricedGoods 造一份每行都带品名、数量、币种与行价值的货物明细。
func pricedGoods(t *testing.T) domain.GoodsDetails {
	t.Helper()
	goods, err := domain.NewGoodsDetails(domain.GoodsDetailsSpec{
		Category: domain.ContentCategorySaleOfGoods, CategoryMark: domain.SourceMarkThisDeclaration,
		Lines: []domain.GoodsLineSpec{{
			Descriptions: []domain.GoodsDescriptionSpec{{Language: "en", Text: cellOf("T-shirt")}},
			Quantity:     cellOf("2"), LineValue: cellOf("20.00"), Currency: cellOf("USD"),
		}},
	}, nil)
	if err != nil {
		t.Fatalf("货物明细：%v", err)
	}
	return goods
}

// Covers: 什么都没报——四条收件条件与货物各出一条版本级`未定`，毛重逐件各出一条；次序按条件码的定义次序。
func TestADirectParcelWithNothingDeclaredNamesEveryGap(t *testing.T) {
	request, err := domain.SubmitShipmentRequest(submitSpec(t, "parcel-1", "parcel-2"))
	if err != nil {
		t.Fatal(err)
	}
	checks, err := request.RequiredDocumentChecks(directParcelConditions(t))
	if err != nil {
		t.Fatal(err)
	}
	want := []gapView{
		{"", "DELIVERY_COUNTRY_DECLARED"},
		{"", "DELIVERY_POSTAL_CODE_DECLARED"},
		{"", "DELIVERY_ADDRESS_DECLARED"},
		{"", "RECIPIENT_CONTACT_DECLARED"},
		{"parcel-1", "EVERY_PARCEL_HAS_DECLARED_WEIGHT"},
		{"parcel-2", "EVERY_PARCEL_HAS_DECLARED_WEIGHT"},
		{"", "GOODS_LINES_DECLARED"},
	}
	got := gapsOf(checks)
	if len(got) != len(want) {
		t.Fatalf("缺口 = %v, want %v", got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("缺口 = %v, want %v", got, want)
		}
	}
	for _, check := range checks {
		if check.Group() != domain.RequiredDocumentCheck || check.ResumePath() != domain.ResumeByCustomerSupplement {
			t.Fatalf("判组 = %v、续办 = %v, want 必要资料、受控补充", check.Group(), check.ResumePath())
		}
	}
}

// Covers: 报全了出一条版本级通过；各条只点自己缺的那一格——只缺电话点联系人，只缺城市点地址，全是空白的一格不算报了，
// 一件没报毛重只点那一件，货物行缺币种点货物明细。
func TestDirectParcelConditionsEachNameOnlyTheirOwnGap(t *testing.T) {
	submit := func(elements map[domain.AddressElementName]string, goods domain.GoodsDetails, weighed ...string) domain.ShipmentRequest {
		spec := submitSpec(t, "parcel-1", "parcel-2")
		spec.Elements = deliveryElements(t, elements)
		spec.Goods = goods
		for _, parcel := range weighed {
			spec.Profiles = append(spec.Profiles, profileOf(t, parcel, "1.50"))
		}
		request, err := domain.SubmitShipmentRequest(spec)
		if err != nil {
			t.Fatalf("建单：%v", err)
		}
		return request
	}
	without := func(dropped domain.AddressElementName) map[domain.AddressElementName]string {
		values := completeDelivery()
		delete(values, dropped)
		return values
	}
	blankPhone := completeDelivery()
	blankPhone[domain.ContactPhoneElement] = "   "

	complete := submit(completeDelivery(), pricedGoods(t), "parcel-1", "parcel-2")
	checks, err := complete.RequiredDocumentChecks(directParcelConditions(t))
	if err != nil {
		t.Fatal(err)
	}
	if len(checks) != 1 || checks[0].Outcome() != domain.CheckPassed {
		t.Fatalf("报全了：checks = %+v, want 一条必要资料通过", checks)
	}

	for name, item := range map[string]struct {
		request domain.ShipmentRequest
		want    gapView
	}{
		"缺国家":     {submit(without(domain.CountryCodeElement), pricedGoods(t), "parcel-1", "parcel-2"), gapView{"", "DELIVERY_COUNTRY_DECLARED"}},
		"缺邮编":     {submit(without(domain.PostalCodeElement), pricedGoods(t), "parcel-1", "parcel-2"), gapView{"", "DELIVERY_POSTAL_CODE_DECLARED"}},
		"缺城市":     {submit(without(domain.CityElement), pricedGoods(t), "parcel-1", "parcel-2"), gapView{"", "DELIVERY_ADDRESS_DECLARED"}},
		"缺街道":     {submit(without(domain.AddressLineElement), pricedGoods(t), "parcel-1", "parcel-2"), gapView{"", "DELIVERY_ADDRESS_DECLARED"}},
		"缺姓名":     {submit(without(domain.ContactNameElement), pricedGoods(t), "parcel-1", "parcel-2"), gapView{"", "RECIPIENT_CONTACT_DECLARED"}},
		"电话全是空白":  {submit(blankPhone, pricedGoods(t), "parcel-1", "parcel-2"), gapView{"", "RECIPIENT_CONTACT_DECLARED"}},
		"一件没报毛重":  {submit(completeDelivery(), pricedGoods(t), "parcel-1"), gapView{"parcel-2", "EVERY_PARCEL_HAS_DECLARED_WEIGHT"}},
		"货物行没有价值": {submit(completeDelivery(), goodsOf(t, [][2]string{{"T-shirt", "2"}}), "parcel-1", "parcel-2"), gapView{"", "GOODS_LINES_DECLARED"}},
		"没报货物":    {submit(completeDelivery(), domain.GoodsDetails{}, "parcel-1", "parcel-2"), gapView{"", "GOODS_LINES_DECLARED"}},
	} {
		checks, err := item.request.RequiredDocumentChecks(directParcelConditions(t))
		if err != nil {
			t.Fatal(err)
		}
		got := gapsOf(checks)
		if len(got) != 1 || got[0] != item.want {
			t.Fatalf("%s：缺口 = %v, want 只有 %v", name, got, item.want)
		}
	}
}

// Covers: 省州不在地址那一条里——不是每个国家都分省州；寄件范围的各格也不参与收件条件。
func TestRegionAndSenderCellsDoNotSatisfyOrBlockDeliveryConditions(t *testing.T) {
	group := domain.SenderPlaceDataGroup()
	senderOnly := domain.NewDeclaredAddressElements(domain.AddressElementsOf(group, []domain.CanonicalContentEntry{
		contentEntry(t, domain.AddressElementEntryName(group, domain.CountryCodeElement), "CN"),
		contentEntry(t, domain.AddressElementEntryName(group, domain.ContactNameElement), "合成寄件人"),
		contentEntry(t, domain.AddressElementEntryName(group, domain.ContactPhoneElement), "+86 000 0000 0000"),
	}), domain.AddressElements{})
	spec := submitSpec(t, "parcel-1")
	spec.Elements = senderOnly
	request, err := domain.SubmitShipmentRequest(spec)
	if err != nil {
		t.Fatal(err)
	}
	conditions, err := domain.NewSubmissionConditions(domain.DeliveryCountryDeclaredCondition, domain.RecipientContactDeclaredCondition)
	if err != nil {
		t.Fatal(err)
	}
	checks, err := request.RequiredDocumentChecks(conditions)
	if err != nil {
		t.Fatal(err)
	}
	if got := gapsOf(checks); len(got) != 2 {
		t.Fatalf("寄件的国家与联系人顶了收件的：缺口 = %v", got)
	}

	spec = submitSpec(t, "parcel-1")
	spec.Elements = deliveryElements(t, map[domain.AddressElementName]string{
		domain.CityElement: "合成城市", domain.AddressLineElement: "合成街道 1 号",
	})
	if request, err = domain.SubmitShipmentRequest(spec); err != nil {
		t.Fatal(err)
	}
	address, err := domain.NewSubmissionConditions(domain.DeliveryAddressDeclaredCondition)
	if err != nil {
		t.Fatal(err)
	}
	if checks, err = request.RequiredDocumentChecks(address); err != nil {
		t.Fatal(err)
	}
	if len(checks) != 1 || checks[0].Outcome() != domain.CheckPassed {
		t.Fatalf("没报省州被地址那一条拦下：%+v", checks)
	}
}

// Covers: 条件集装得下全部条件码，逐个往返不丢——位集的宽度要跟得上封闭集。
func TestEverySubmissionConditionSurvivesTheSet(t *testing.T) {
	all := []domain.SubmissionCondition{
		domain.PlatformShipmentDeclaredCondition, domain.EveryParcelHasPlatformBoxLabelCondition, domain.PackingDeclaredCondition,
		domain.DeliveryCountryDeclaredCondition, domain.DeliveryPostalCodeDeclaredCondition, domain.DeliveryAddressDeclaredCondition,
		domain.RecipientContactDeclaredCondition, domain.EveryParcelHasDeclaredWeightCondition, domain.GoodsLinesDeclaredCondition,
	}
	set, err := domain.NewSubmissionConditions(all...)
	if err != nil {
		t.Fatal(err)
	}
	got := set.Conditions()
	if len(got) != len(all) {
		t.Fatalf("装进 %d 条、读回 %d 条：%v", len(all), len(got), got)
	}
	for index, condition := range all {
		parsed, ok := domain.ParseSubmissionCondition(condition.String())
		if got[index] != condition || !ok || parsed != condition {
			t.Fatalf("第 %d 条 %v 读回成 %v、码往返成 %v", index, condition, got[index], parsed)
		}
	}
}
