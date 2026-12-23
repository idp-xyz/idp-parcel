package application

import (
	"context"
	"fmt"
	"sort"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// CommercialBasisCheck 是一个服务产品的核对结果。ServiceProduct 缺席有两种：口径不要服务产品依据，或锚点那一刻范围里一个
// 产品都没有。
type CommercialBasisCheck struct {
	ServiceProduct domain.CommercialObjectID
	Closure        domain.CommercialClosure
}

// CheckCommercialBasisHandler 答「照这一套口径，在锚点那一刻提交的委托找不找得齐依据」。它走接受流用的同一个领域解析，只读：不写
// 解析库，结果也不交给接单用，接单时照旧自己解析一次。
type CheckCommercialBasisHandler struct {
	authority ports.CommercialAuthorityView
}

func NewCheckCommercialBasisHandler(authority ports.CommercialAuthorityView) (*CheckCommercialBasisHandler, error) {
	if authority == nil {
		return nil, fmt.Errorf("check commercial basis: authority view is nil")
	}
	return &CheckCommercialBasisHandler{authority: authority}, nil
}

// Handle 逐个口径核对，结果与 keys 同序。委托声明了哪个产品会收窄候选，所以范围里每个此刻在用的产品各核一次：不带产品去问，
// 范围里有两个产品时答的是`适用冲突`，那是没说要哪个，不是登错了。
//
// 读不到权威视图时整次失败。接受流把它折成未决等重试；这里没有要续办的事，折进结果会让人去补一份其实已经有的依据。
func (handler *CheckCommercialBasisHandler) Handle(
	ctx context.Context,
	keys []domain.ClosureResolutionKey,
) ([][]CommercialBasisCheck, error) {
	type scopeKey struct{ tenant, scope string }
	views := make(map[scopeKey]*domain.CommercialRegistry)
	results := make([][]CommercialBasisCheck, 0, len(keys))
	for _, key := range keys {
		at := scopeKey{key.TenantID.String(), key.Scope.String()}
		view, loaded := views[at]
		if !loaded {
			var err error
			if view, err = handler.authority.LoadScope(ctx, key.TenantID, key.Scope); err != nil {
				return nil, fmt.Errorf("check commercial basis: %w", err)
			}
			views[at] = view
		}
		results = append(results, checkClosure(view, key))
	}
	return results, nil
}

func checkClosure(view *domain.CommercialRegistry, key domain.ClosureResolutionKey) []CommercialBasisCheck {
	products := effectiveProducts(view, key)
	if len(products) == 0 {
		return []CommercialBasisCheck{{Closure: domain.ResolveCommercialClosure(view, key, nil)}}
	}
	checks := make([]CommercialBasisCheck, 0, len(products))
	for _, product := range products {
		key.ServiceProduct = product
		checks = append(checks, CommercialBasisCheck{ServiceProduct: product, Closure: domain.ResolveCommercialClosure(view, key, nil)})
	}
	return checks
}

// effectiveProducts 是口径的范围里锚点那一刻在用的产品，按标识排；口径不要服务产品依据时没有。
func effectiveProducts(view *domain.CommercialRegistry, key domain.ClosureResolutionKey) []domain.CommercialObjectID {
	required := false
	for _, kind := range key.RequiredBases {
		required = required || kind == domain.ServiceProductObject
	}
	if !required {
		return nil
	}
	seen := make(map[domain.CommercialObjectID]struct{})
	products := []domain.CommercialObjectID{}
	for _, version := range view.EffectiveVersionsAt(key.TenantID, key.Scope, domain.ServiceProductObject, key.Anchor.At()) {
		if _, dup := seen[version.ObjectID()]; !dup {
			seen[version.ObjectID()] = struct{}{}
			products = append(products, version.ObjectID())
		}
	}
	sort.Slice(products, func(i, j int) bool { return products[i].String() < products[j].String() })
	return products
}
