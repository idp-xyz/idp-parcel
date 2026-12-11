package domain

// ServiceProductReference 指名委托采用的那个服务产品（party-commercial 的产品身份，不带版本）。本上下文只引用，不解释产品
// 内容：它在这里只做一件事——圈出这个产品能走的线路与它认的路由策略。取产品身份而不取版本：产品改版换的是价格与条款，
// 线路圈法不该随之重登。
//
// 它与服务目的是两维：服务目的是判断键上的那一格，等于一种服务形态的全部产品；产品是同一形态里的一个。线路或策略登成
// 服务目的，对这一形态的全部产品适用；登成产品，只对这个产品适用。
type ServiceProductReference struct{ requiredValue }

func NewServiceProductReference(value string) (ServiceProductReference, error) {
	required, err := newRequiredValue("service product reference", value)
	return ServiceProductReference{required}, err
}

// Valid 供装配与读回核对：零值即这次判断没有产品可圈——这一列落地之前的判断，或答适用性的一方没交产品。
func (product ServiceProductReference) Valid() bool {
	return product.valid()
}
