package settlementhttp_test

import "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"

// everyCustomer 是看得见全部客户的查阅方：不验客户可见范围的用例都用它。
var everyCustomer = domain.NewCustomerVisibility(true, nil)
