package application

import (
	"fmt"
	"slices"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// judgmentScope 是一次判断拿来对线路与路由策略适用范围的两维：判断键上的服务目的，与委托采用的服务产品（可缺）。
//
// 适用范围是一组项，每项是一个服务目的或一个服务产品身份。登服务目的，对这一形态的全部产品适用；登产品，只对这个产品
// 适用。要让某个产品只走它自己的线路，租户把其余线路登成各自指名的产品，而不是登服务目的——范围是租户取值，本上下文
// 只按登的判。
type judgmentScope struct {
	purpose domain.ServicePurpose
	product domain.ServiceProductReference
}

func scopeOf(purpose domain.ServicePurpose, carried ports.RequestCarriedContent) judgmentScope {
	return judgmentScope{purpose: purpose, product: carried.ServiceProduct}
}

// covers 答一组适用范围是否覆盖这次判断：有这次的服务目的，或有这次的产品。
func (scope judgmentScope) covers(declared []string) bool {
	return slices.Contains(declared, scope.purpose.String()) || scope.namesProduct(declared)
}

// namesProduct 答一组适用范围是否指名这次的产品。没有产品可圈的判断（这一格落地之前的判断，或适用性没交产品）一律答否，
// 只认登成服务目的的那些。
func (scope judgmentScope) namesProduct(declared []string) bool {
	return scope.product.Valid() && slices.Contains(declared, scope.product.String())
}

func (scope judgmentScope) String() string {
	if !scope.product.Valid() {
		return scope.purpose.String()
	}
	return scope.purpose.String() + "/" + scope.product.String()
}

// applicableStrategy 选这次判断用的路由策略版本：先找指名这个产品的，没有再用覆盖整个服务目的的。同一层多于一份是登记
// 冲突，判不下去，交 ErrCatalogUnresolvable——在两份里挑一份就是替租户定了策略。
//
// 指名产品的优先，是因为它是租户对这个产品单独说的话；同一形态的通用那份是对其余产品说的。一份范围同时登了产品与服务目的
// 的策略，对这个产品算指名，对同形态的别的产品算通用。
func applicableStrategy(
	strategies []ports.RouteStrategyDefinitionVersion,
	scope judgmentScope,
) (ports.RouteStrategyDefinitionVersion, error) {
	var named, general []ports.RouteStrategyDefinitionVersion
	for _, strategy := range strategies {
		switch {
		case scope.namesProduct(strategy.ApplicableScopes):
			named = append(named, strategy)
		case slices.Contains(strategy.ApplicableScopes, scope.purpose.String()):
			general = append(general, strategy)
		}
	}
	matched := general
	if len(named) > 0 {
		matched = named
	}
	if len(matched) != 1 {
		return ports.RouteStrategyDefinitionVersion{}, fmt.Errorf("%w: %d route strategy versions apply to %s",
			ErrCatalogUnresolvable, len(matched), scope)
	}
	return matched[0], nil
}
