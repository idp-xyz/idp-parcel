package domain

import (
	"fmt"
	"sort"
)

// contractServiceProductsCanonicalizationVersion 是客户合同一节里再加可用产品一键的那一版。只有写明了可用产品的合同文档写成
// 这一版，销售价格约定带不带都行；没写的照旧按 PCC-3 或 PCC-1 写，字节不变。
const contractServiceProductsCanonicalizationVersion = "PCC-8"

// canonicalizationOfCustomerContract 答一份合同正文按哪一版形状写：写明可用产品的写 PCC-8，否则带销售价格约定的写 PCC-3，
// 其余仍是 PCC-1。
func canonicalizationOfCustomerContract(body CustomerContractBody) string {
	switch {
	case len(body.ServiceProducts) > 0:
		return contractServiceProductsCanonicalizationVersion
	case body.SellPriceArrangement != nil:
		return contractSellPriceArrangementCanonicalizationVersion
	default:
		return publicationCanonicalizationVersion
	}
}

// canonicalContractServiceProductsOf 按标识升序写出：合同按产品成表，表单里换个次序不是换正文，摘要不该跟着变。
func canonicalContractServiceProductsOf(products []CommercialObjectID) []string {
	if len(products) == 0 {
		return nil
	}
	names := make([]string, 0, len(products))
	for _, product := range products {
		names = append(names, product.String())
	}
	sort.Strings(names)
	return names
}

func contractServiceProductsOf(names []string) ([]CommercialObjectID, error) {
	if names == nil {
		return nil, nil
	}
	products := make([]CommercialObjectID, 0, len(names))
	for index, name := range names {
		product, err := NewCommercialObjectID(name)
		if err != nil {
			return nil, fmt.Errorf("contractContent.serviceProducts[%d]: %w", index, err)
		}
		products = append(products, product)
	}
	return products, nil
}
