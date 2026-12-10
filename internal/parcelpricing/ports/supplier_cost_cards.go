package ports

import (
	"context"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 本段用哪张卡的依据来源。
const (
	// SegmentCardFromLabelTransaction：这件包裹在这家供应商名下的面单交易译出的价卡（末端段）。
	SegmentCardFromLabelTransaction = "LABEL_TRANSACTION"
	// SegmentCardFromRouteLeg：路由上落在这一段起止之间的那几腿挂的成本卡（干线段）。
	SegmentCardFromRouteLeg = "ROUTE_LEG"
)

// SupplierCostCards 是一份 BUY 请求选卡的依据：供应商协议约定了哪几张卡，以及这一段的事实指向其中哪一张。
//
// Agreed 照协议正文原样，「方案」或「方案@版本」：dox/contexts/party-commercial.md 那句「只写方案标识的认该方案任一版，
// 写成 `方案@版本` 的只认那一版」。Segment 是这一段的事实指向的方案标识，不带版本——版本由协议钉、由册上的选用区间折，段上的事实
// 只回答「是哪一张卡」。Segment 空着即没有能收窄到一张的事实。
type SupplierCostCards struct {
	Agreed       []string
	Segment      string
	SegmentBasis string
}

// Among 是交给选卡的候选范围。段上的事实指向协议约定的某一张，就只在那一张里选；指向的卡协议没约定、或没有事实，
// 就在协议约定的全部里选——那时多于一张照旧答适用冲突，交人裁，不替协议挑。
func (cards SupplierCostCards) Among() []string {
	if cards.Segment == "" {
		return append([]string(nil), cards.Agreed...)
	}
	var narrowed []string
	for _, agreed := range cards.Agreed {
		if PlanIdentityOf(agreed) == cards.Segment {
			narrowed = append(narrowed, agreed)
		}
	}
	if len(narrowed) == 0 {
		return append([]string(nil), cards.Agreed...)
	}
	return narrowed
}

// PlanIdentityOf 取一个价卡引用的方案标识：协议写「方案@版本」，面单交易与路由写「方案/版本」，两种都去掉版本。
func PlanIdentityOf(reference string) string {
	if at := strings.LastIndex(reference, "@"); at > 0 {
		return reference[:at]
	}
	if slash := strings.LastIndex(reference, "/"); slash > 0 {
		return reference[:slash]
	}
	return reference
}

// SupplierCostCardView 按 BUY 请求带来的发生项与请求上钉的协议约定的卡答选卡依据：只约定一张就是它，约定几张时看这一段的
// 事实指向其中哪一张。读不动走 error，编排答未决。
type SupplierCostCardView interface {
	LoadSupplierCostCards(
		ctx context.Context,
		tenant domain.TenantID,
		sources EligibleSourceReferences,
		agreed []string,
	) (SupplierCostCards, error)
}

// PriceCardInForceAmongResolver 与 PriceCardInForceResolver 同一问，只在给定的几张卡里选：among 每一项是「方案」或
// 「方案@版本」，含义同 SupplierCostCards.Agreed。among 为空等于不收窄。收窄在取层之前做：协议没约定的卡不进任何一层。
type PriceCardInForceAmongResolver interface {
	ResolveInForceAmong(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.PricingScopeID,
		direction domain.PricingDirection,
		purpose domain.PricingPurpose,
		at time.Time,
		product domain.ServiceProductReference,
		among []string,
	) (PriceCardInForceResolution, error)
}

// PriceCardOfPlanResolver 答一个方案在 at 这一刻选得中的是哪一版。version 为空即随价卡调价，认该方案此刻选得中的那一版；
// 不空即锁定，只认那一版、且它此刻还得选得中——收尾了就选不到，同协议上写成 `方案@版本` 的锁价合同。答案形同
// PriceCardInForceResolver：恰一版即它，一版都没有答未配置，同一方案两版同时选得中答适用冲突、交人收尾，不挑新的那一版。
//
// 不按范围、方向、目的与产品取层：问的人手上已经点名了方案（渠道择优取数登记上的采购价卡），那几格由方案自己带着。
type PriceCardOfPlanResolver interface {
	ResolvePlanAt(
		ctx context.Context,
		tenant domain.TenantID,
		plan string,
		version string,
		at time.Time,
	) (PriceCardInForceResolution, error)
}
