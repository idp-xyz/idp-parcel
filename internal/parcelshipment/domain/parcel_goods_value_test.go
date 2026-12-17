package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// valuedGoods 造一份带价的货物明细：每行 [数量, 单价, 行金额, 币种]，空串就是没报那一格；packing 每项 [包裹, 行号, 数量]。
func valuedGoods(t *testing.T, lines [][4]string, packing ...domain.PackingAllocationSpec) domain.GoodsDetails {
	t.Helper()
	cell := func(value string) domain.GoodsCellSpec {
		if value == "" {
			return domain.GoodsCellSpec{}
		}
		return declared(value)
	}
	spec := domain.GoodsDetailsSpec{Packing: packing}
	for _, line := range lines {
		spec.Lines = append(spec.Lines, domain.GoodsLineSpec{
			Descriptions: []domain.GoodsDescriptionSpec{{Language: "en", Text: declared("SYN-GOODS")}},
			Quantity:     cell(line[0]), UnitValue: cell(line[1]), LineValue: cell(line[2]), Currency: cell(line[3]),
		})
	}
	return newGoodsDetails(t, spec, members(t, "parcel-1", "parcel-2"))
}

// Covers: 一件包裹接受委托时报的货值——按装箱分配分到这件的数量折，报了行金额的按行金额折；分不到件、币种不一、没报价各答各的，
// 不凑一个数。
func TestAParcelsDeclaredValueFollowsWhatWasPackedIntoIt(t *testing.T) {
	for _, probe := range []struct {
		name     string
		goods    domain.GoodsDetails
		outcome  domain.ParcelGoodsValueOutcome
		currency string
		amount   string
	}{
		{"按单价", valuedGoods(t, [][4]string{{"5", "3.20", "", "USD"}}, pack(t, "parcel-1", 1, "2"), pack(t, "parcel-2", 1, "3")),
			domain.ParcelGoodsValueKnown, "USD", "6.40"},
		{"按行金额折", valuedGoods(t, [][4]string{{"3", "", "10", "USD"}}, pack(t, "parcel-1", 1, "1"), pack(t, "parcel-2", 1, "2")),
			domain.ParcelGoodsValueKnown, "USD", "3.33"},
		{"两行相加", valuedGoods(t, [][4]string{{"2", "5", "", "USD"}, {"2", "", "8", "USD"}}, pack(t, "parcel-1", 1, "1"), pack(t, "parcel-1", 2, "2"), pack(t, "parcel-2", 1, "1")),
			domain.ParcelGoodsValueKnown, "USD", "13.00"},
		{"两件共用一张清单没分箱", valuedGoods(t, [][4]string{{"5", "3.20", "", "USD"}}), domain.ParcelGoodsValueNotAllocated, "", ""},
		{"没报价", valuedGoods(t, [][4]string{{"5", "", "", "USD"}}, pack(t, "parcel-1", 1, "4"), pack(t, "parcel-2", 1, "1")), domain.ParcelGoodsValueNotDeclared, "", ""},
		{"没报币种", valuedGoods(t, [][4]string{{"5", "3.20", "", ""}}, pack(t, "parcel-1", 1, "4"), pack(t, "parcel-2", 1, "1")), domain.ParcelGoodsValueNotDeclared, "", ""},
		{"两种币", valuedGoods(t, [][4]string{{"2", "5", "", "USD"}, {"1", "5", "", "EUR"}}, pack(t, "parcel-1", 1, "1"), pack(t, "parcel-1", 2, "1"), pack(t, "parcel-2", 1, "1")),
			domain.ParcelGoodsValueMixedCurrencies, "", ""},
	} {
		value, found := acceptedWithGoods(t, probe.goods).AcceptedGoodsValueOf(mustValue(t, domain.NewDeclaredParcelID, "parcel-1"))
		if !found || value.Outcome() != probe.outcome {
			t.Errorf("%s：found=%v outcome=%v，want %v", probe.name, found, value.Outcome(), probe.outcome)
			continue
		}
		currency, amount, known := value.Amount()
		if known != (probe.amount != "") || currency != probe.currency || known && amount.FloatString(2) != probe.amount {
			t.Errorf("%s：%s %v known=%v，want %s %s", probe.name, currency, amount, known, probe.currency, probe.amount)
		}
	}
}

// Covers: 赔偿以接受时报的为准——接受之后客户改报的货值不改它；没接受的委托、不在这一票里的件都答没有。
func TestAParcelsDeclaredValueIsTheOneAcceptedNotALaterAmendment(t *testing.T) {
	request := acceptedWithGoods(t, valuedGoods(t, [][4]string{{"2", "100", "", "USD"}}, pack(t, "parcel-1", 1, "1"), pack(t, "parcel-2", 1, "1")))
	amended, err := request.AmendCustomerSourceData(goodsVersion(t, "goods-v1", "", domain.SupplementIntent,
		valuedGoods(t, [][4]string{{"2", "900", "", "USD"}}, pack(t, "parcel-1", 1, "1"), pack(t, "parcel-2", 1, "1"))))
	if err != nil {
		t.Fatal(err)
	}
	parcel := mustValue(t, domain.NewDeclaredParcelID, "parcel-1")
	value, found := amended.AcceptedGoodsValueOf(parcel)
	if _, amount, known := value.Amount(); !found || !known || amount.FloatString(2) != "100.00" {
		t.Fatalf("改报之后 = %v found=%v", amount, found)
	}
	if _, found := submitted(t).AcceptedGoodsValueOf(parcel); found {
		t.Fatal("还没接受就答出了货值")
	}
	if _, found := amended.AcceptedGoodsValueOf(mustValue(t, domain.NewDeclaredParcelID, "parcel-other")); found {
		t.Fatal("不在这一票里的件答出了货值")
	}
}
