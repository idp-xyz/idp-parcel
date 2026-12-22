package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// CustomerObjectKind 是运营决定里能指名的、归得到客户的账务对象。
type CustomerObjectKind uint8

const (
	CustomerObjectInvalid CustomerObjectKind = iota
	// CustomerObjectAccount 是应收结算账户。应付账户归供应商，不在客户这一侧，指名它答看不见。
	CustomerObjectAccount
	CustomerObjectCharge
	CustomerObjectAdjustment
	CustomerObjectStatement
	CustomerObjectDispute
	CustomerObjectInclusion
	// CustomerObjectFundsFact 是一笔外部资金。归谁看它的映射：一条映射都没有、或整笔认作代收本金的，说不出是哪家的，只有看得见
	// 全部客户的人看得见；映射到供应商一侧的目标不涉客户。
	CustomerObjectFundsFact
	CustomerObjectFundsMapping
	CustomerObjectFundsApplication
	CustomerObjectCompensation
	// CustomerObjectClaim 是一项索赔，Reference 是批次、Item 是索赔项。
	CustomerObjectClaim
	// CustomerObjectParcel 是一件包裹，归声明它的委托。
	CustomerObjectParcel
)

// CustomerObject 指名一个对象。
type CustomerObject struct {
	Kind      CustomerObjectKind
	Reference string
	Item      string
	// Proposed 说这个标识是调用方给新对象起的：册上还没有它不算看不见；已经有了就得看得见，不然重放会把别家那一份交回来。
	Proposed bool
}

// CustomerObjectView 答一批账务对象是不是都落在看得见的客户账户里。不在册与看不见同答 false。
type CustomerObjectView interface {
	CustomerObjectsVisible(
		ctx context.Context,
		tenant domain.TenantID,
		visibility domain.CustomerVisibility,
		objects []CustomerObject,
	) (bool, error)
}
