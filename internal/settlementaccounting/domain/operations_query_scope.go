package domain

import (
	"errors"
	"fmt"
)

var ErrInvalidOperationsQueryScope = errors.New("settlement accounting: invalid operations query scope")

// OperationsScopeReference 指名共享身份能力交来的那份运营授权作用域判断，供审计与
// 续办回溯；它不是权限内容本身，权限内容由认证与授权结果拥有。
type OperationsScopeReference struct{ requiredValue }

func NewOperationsScopeReference(value string) (OperationsScopeReference, error) {
	required, err := newRequiredValue("operations scope reference", value)
	return OperationsScopeReference{required}, err
}

// OperationsQueryScope 是结算与核算运营查阅的授权作用域（ADR-0077 Decision 二）：
// （作用域引用，租户）两维必须非零，另带查阅方的客户可见范围。
//
// 没有结算账户维、也没有责任法人维：那是账上的归属，不是查阅方身份。客户可见范围是查阅方身份，来自认证信封；它的零值是什么都
// 看不见，读客户一侧各册的口按它收窄，供应商一侧与租户配置不看它。
//
// 它是本上下文语言的一部分，不从别的上下文导入共享作用域类型：共享类型让边界在类型
// 上互相依赖——「每上下文自立，各自成形互不参数化」（ADR-0077 Decision 二）。
type OperationsQueryScope struct {
	reference OperationsScopeReference
	tenant    TenantID
	customers CustomerVisibility
}

// NewOperationsQueryScope 拒绝空租户与空引用：授权能力答不出租户时，该在接入处拒绝
// 这次查询，而不是造一个空作用域让每个读口各自决定它是「全租户可见」还是「什么都
// 不可见」。
func NewOperationsQueryScope(
	reference OperationsScopeReference,
	tenant TenantID,
	customers CustomerVisibility,
) (OperationsQueryScope, error) {
	if !reference.valid() {
		return OperationsQueryScope{}, fmt.Errorf("%w: scope reference is required", ErrInvalidOperationsQueryScope)
	}
	if !tenant.valid() {
		return OperationsQueryScope{}, fmt.Errorf("%w: tenant is required", ErrInvalidOperationsQueryScope)
	}
	return OperationsQueryScope{reference: reference, tenant: tenant, customers: customers}, nil
}

func (scope OperationsQueryScope) Reference() OperationsScopeReference {
	return scope.reference
}

func (scope OperationsQueryScope) Tenant() TenantID {
	return scope.tenant
}

func (scope OperationsQueryScope) Customers() CustomerVisibility {
	return scope.customers
}
