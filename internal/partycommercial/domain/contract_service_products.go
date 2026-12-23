package domain

import (
	"errors"
	"sort"
)

// ErrInvalidContractServiceProducts 表示合同写了可用产品却写得立不住：一个都没列、有一项是空的，或同一个产品写了两遍。
var ErrInvalidContractServiceProducts = errors.New("party commercial: contract service products must name at least one product, each once")

// contractServiceProductsDeclared 核合同写明的可用产品并按标识排好交回：合同按产品成表，换行序不是换正文。
//
// nil 是没写，即这份合同不限产品；写了却一个都没列要拒——读成不限会放进合同没谈过的产品，读成一个都不许又没人会这样签。
func contractServiceProductsDeclared(products []CommercialObjectID) ([]CommercialObjectID, error) {
	if products == nil {
		return nil, nil
	}
	if len(products) == 0 {
		return nil, ErrInvalidContractServiceProducts
	}
	declared := append([]CommercialObjectID(nil), products...)
	sort.Slice(declared, func(left, right int) bool { return declared[left].String() < declared[right].String() })
	for index, product := range declared {
		if !product.valid() || (index > 0 && declared[index-1] == product) {
			return nil, ErrInvalidContractServiceProducts
		}
	}
	return declared, nil
}

// WithServiceProducts 交回写明了可用产品的合同；products 为 nil 即不限产品。产品在不在册不在这里核，与客户账户同一种开放引用：
// 写了一个不存在的产品，它谁也不会选中，不会放宽合同。
func (contract CustomerContract) WithServiceProducts(products []CommercialObjectID) (CustomerContract, error) {
	declared, err := contractServiceProductsDeclared(products)
	if err != nil {
		return CustomerContract{}, err
	}
	contract.serviceProducts = declared
	return contract, nil
}

// ServiceProducts 按标识升序交回合同写明的可用产品（副本）；没写时是 nil，即这份合同不限产品。
func (contract CustomerContract) ServiceProducts() []CommercialObjectID {
	return append([]CommercialObjectID(nil), contract.serviceProducts...)
}

// RegisterCustomerContractServiceProducts 记下一版客户合同写明的可用产品，供闭包按委托要的产品收窄客户合同候选。没写可用产品的
// 合同不调用它：不在表里就是不限。
func (registry *CommercialRegistry) RegisterCustomerContractServiceProducts(version CommercialVersion, products []CommercialObjectID) error {
	if version.kind != CustomerContractObject {
		return ErrInvalidCustomerContract
	}
	declared, err := contractServiceProductsDeclared(products)
	if err != nil {
		return err
	}
	if declared != nil {
		registry.contractProducts[versionKeyOf(version)] = declared
	}
	return nil
}

// contractLimitsServiceProducts 答一版客户合同写没写明可用产品。
func (registry *CommercialRegistry) contractLimitsServiceProducts(contract CommercialVersion) bool {
	_, limited := registry.contractProducts[versionKeyOf(contract)]
	return limited
}

// contractAdmitsServiceProduct 答一版客户合同容不容得下这个服务产品：没写可用产品的都容得下。
func (registry *CommercialRegistry) contractAdmitsServiceProduct(contract CommercialVersion, product CommercialObjectID) bool {
	declared, limited := registry.contractProducts[versionKeyOf(contract)]
	if !limited {
		return true
	}
	for _, admitted := range declared {
		if admitted == product {
			return true
		}
	}
	return false
}

// contractOmitsServiceProduct 答合同这一项零候选是不是因为产品：这一户此刻有合同，只是没有一份写着委托要的产品。它与「这一户没有
// 合同」要办的事不同——换一个产品，或给合同发新版本把它加上。
func (registry *CommercialRegistry) contractOmitsServiceProduct(key ResolutionKey) bool {
	declared := key.ServiceProduct
	if !declared.valid() {
		return false
	}
	key.ServiceProduct = CommercialObjectID{}
	for _, contract := range registry.applicable(key) {
		if !registry.contractAdmitsServiceProduct(contract, declared) {
			return true
		}
	}
	return false
}
