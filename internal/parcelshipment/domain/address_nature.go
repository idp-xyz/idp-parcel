package domain

import (
	"errors"
	"fmt"
)

// ErrAddressNatureMalformed 表示报了地址性质，却不是封闭词表里的词。
var ErrAddressNatureMalformed = errors.New("parcel shipment: address nature is not COMMERCIAL or RESIDENTIAL")

// AddressNatureWords 是地址性质这一格的封闭词表：商业地址、住宅地址。词与计价「地址性质」同一组原词（dox/contexts/
// parcel-pricing.md 词表），两边各写一份而不互相引用：领域包互不依赖。
//
// 地址要素的其余各格原样保全、不校验；这一格例外，因为它不是给人看的串，是计价卡按词判住宅附加费的输入——收下一个
// 词表外的值，计价那头只能停下，而客户早已在下单那一刻就能被告知写错了。没报照旧是没报：计价答待判断，不套默认。
var AddressNatureWords = []string{"COMMERCIAL", "RESIDENTIAL"}

func addressNatureWordValid(value string) bool {
	for _, word := range AddressNatureWords {
		if value == word {
			return true
		}
	}
	return false
}

// checkAddressNatures 核一段范围条目里寄、收两个资料范围上报了的地址性质都在词表里。空串条目是显式清空，不核。
func checkAddressNatures(entries []CanonicalContentEntry) error {
	for _, group := range []SourceDataGroupReference{SenderPlaceDataGroup(), DeliveryPlaceDataGroup()} {
		wanted := AddressElementEntryName(group, AddressNatureElement)
		for _, entry := range entries {
			if entry.Name() == wanted && entry.Value() != "" && !addressNatureWordValid(entry.Value()) {
				return fmt.Errorf("%w: %s = %q", ErrAddressNatureMalformed, wanted, entry.Value())
			}
		}
	}
	return nil
}
