package dispatch

import (
	"slices"
	"strings"
)

// 信封作用域（eventing.Envelope 的 Scope）有两种写法：`租户`，或 `租户/客户账户`——委托一类事件的可见边界在货主客户账户，
// parcelshipment 的意图交接就这样写。停放表的查阅与重新投递按这份写法认行归谁；dispatchpg 的 SQL 里同一句写法见
// scopeVisibleCondition，两边改一处须同改另一处。

// ScopeParts 把作用域拆成租户段与客户账户段；租户作用域的客户账户段为空。
func ScopeParts(scope string) (tenant, customer string) {
	tenant, customer, _ = strings.Cut(scope, "/")
	return tenant, customer
}

// CustomerVisibility 是出示者能看见哪些客户账户的数据（操作者册上的数据可见范围授予）：All 是显式的全部；否则只看 Accounts
// 点名的，空即一个也看不见。它只管客户作用域的行；租户作用域的行持这一面授予的都看得见。
type CustomerVisibility struct {
	All      bool
	Accounts []string
}

// Sees 答租户 tenant 下、可见范围为 visibility 的出示者看不看得见作用域为 scope 的那一行。
func (visibility CustomerVisibility) Sees(tenant, scope string) bool {
	owner, customer := ScopeParts(scope)
	if owner != tenant {
		return false
	}
	return customer == "" || visibility.All || slices.Contains(visibility.Accounts, customer)
}
