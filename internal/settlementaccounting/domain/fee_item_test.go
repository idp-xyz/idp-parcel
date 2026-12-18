package domain_test

import (
	"errors"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: 费用项目目录只收成形的编码与名称——编码大写字母或数字开头、只含大写字母数字点横线下划线、至多 64 位；名称去掉首尾
// 空白后非空、至多 40 字。
func TestFeeItemRegistrationTakesOnlyWellFormedCodesAndNames(t *testing.T) {
	register := func(code, name string) error {
		feeItem, err := domain.NewFeeItemReference(code)
		if err != nil {
			return err
		}
		itemName, err := domain.NewFeeItemName(name)
		if err != nil {
			return err
		}
		_, err = domain.NewFeeItemRegistration(feeItem, itemName)
		return err
	}
	for _, code := range []string{"IDP-FEE-FREIGHT", "SYN_FEE.01", "6001", strings.Repeat("A", 64)} {
		if err := register(code, "运费"); err != nil {
			t.Errorf("%q 应收：%v", code, err)
		}
	}
	for _, code := range []string{"idp-fee", "-FEE", "FEE ITEM", "运费", strings.Repeat("A", 65)} {
		if err := register(code, "运费"); !errors.Is(err, domain.ErrInvalidFeeItem) {
			t.Errorf("%q 应以编码不成形拒，得到 %v", code, err)
		}
	}
	if err := register("FEE", "   "); !errors.Is(err, domain.ErrBlankValue) {
		t.Errorf("空名称应拒：%v", err)
	}
	if err := register("FEE", strings.Repeat("费", 41)); !errors.Is(err, domain.ErrInvalidFeeItem) {
		t.Errorf("超长名称应拒：%v", err)
	}
	name, err := domain.NewFeeItemName("  干线运费 ")
	if err != nil || name.String() != "干线运费" {
		t.Fatalf("名称只去首尾空白：%q %v", name.String(), err)
	}
}
