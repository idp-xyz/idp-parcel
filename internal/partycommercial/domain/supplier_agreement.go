package domain

import (
	"errors"
	"time"
)

var ErrInvalidSupplierAgreement = errors.New("party commercial: invalid supplier agreement")

// SupplierAgreement 是一个供应商商业协议版本的正文：可复用的采购条件、它绑定的
// 采购方向定价方案，以及结算责任范围。
//
// 它不保存任何履约事实或应付事实。transport-fulfillment 保存一次运输委托实际采用
// 的协议与履约条件快照，settlement-accounting 形成供应商预期成本、账单匹配和审核
// 应付。把这些挡在外面，才不会让一个商业版本看起来拥有在它之下实际发生的事。
type SupplierAgreement struct {
	profile       *AgreementProfile
	eligibility   *SupplierEligibility
	version       CommercialVersion
	supplier      PartyID
	legalEntity   LegalEntityReference
	scope         CommercialScopeReference
	purchasePlan  PricingPlanReference
	effective     EffectiveInterval
	terminatedAt  time.Time
	terminationOn RelationshipBasisReference
	// closure 是点读时从版本册折进来的壳上收尾（NarrowedBy、EndedBy），不是发布时的正文。
	closure versionFold
	// chargeConditions 是可缺的收费发生条件一节（ADR-0209）。零值即没声明：运输履约按这一版登记发生项时答`未配置`。
	chargeConditions ChargeOccurrenceConditions
	// additionalPlans 是 purchasePlan 之外本协议还约定的采购价卡，按声明顺序。渠道商一份协议卖几家承运商的服务、
	// 每家各有价卡，计价输入又不带渠道维，所以一份协议要能约定多张卡；空即只约定 purchasePlan 那一张。
	additionalPlans []PricingPlanReference
	// liability 是可缺的责任条款一节：向它提索赔的期限与它赔多少。零值即没约定，追偿时期限与金额都由人定。
	liability SupplierLiability
}

func NewSupplierAgreement(
	version CommercialVersion,
	supplier PartyID,
	legalEntity LegalEntityReference,
	scope CommercialScopeReference,
	purchasePlan PricingPlanReference,
	effective EffectiveInterval,
) (SupplierAgreement, error) {
	if version.kind != SupplierAgreementObject ||
		version.status != CommercialVersionEffective ||
		!supplier.valid() || !legalEntity.valid() || !scope.valid() ||
		!purchasePlan.valid() || !effective.valid() {
		return SupplierAgreement{}, ErrInvalidSupplierAgreement
	}
	return SupplierAgreement{
		version:      version,
		supplier:     supplier,
		legalEntity:  legalEntity,
		scope:        scope,
		purchasePlan: purchasePlan,
		effective:    effective,
	}, nil
}

// WithChargeConditions 交回带收费发生条件的同一版正文。条件只能随正文一次发布固定：发布后再加就是改一份已固定的
// 正文，要另发新版本（CONTEXT「采购服务、价格、结算或责任条件变化时形成新版本」），所以已带条件的正文再加即拒。
func (agreement SupplierAgreement) WithChargeConditions(conditions ChargeOccurrenceConditions) (SupplierAgreement, error) {
	if !conditions.valid() || agreement.chargeConditions.valid() || !agreement.supplier.valid() {
		return SupplierAgreement{}, ErrInvalidSupplierAgreement
	}
	agreement.chargeConditions = conditions
	return agreement, nil
}

// WithAdditionalPurchasePlans 交回另约定了几张采购价卡的同一版正文。卡与卡不得重复，也不得重复 purchasePlan；同收费
// 发生条件，只能随正文一次发布固定，已带的再加即拒。
func (agreement SupplierAgreement) WithAdditionalPurchasePlans(plans []PricingPlanReference) (SupplierAgreement, error) {
	if len(plans) == 0 || len(agreement.additionalPlans) > 0 || !agreement.supplier.valid() ||
		!distinctPurchasePlans(agreement.purchasePlan, plans) {
		return SupplierAgreement{}, ErrInvalidSupplierAgreement
	}
	agreement.additionalPlans = append([]PricingPlanReference(nil), plans...)
	return agreement, nil
}

// WithLiability 交回带责任条款的同一版正文；同收费发生条件，只能随正文一次发布固定，已带的再加即拒。
func (agreement SupplierAgreement) WithLiability(liability SupplierLiability) (SupplierAgreement, error) {
	if !liability.valid() || agreement.liability.valid() || !agreement.supplier.valid() {
		return SupplierAgreement{}, ErrInvalidSupplierAgreement
	}
	agreement.liability = liability
	return agreement, nil
}

// Liability 交回这一版约定的责任条款；整节没约定答 false。
func (agreement SupplierAgreement) Liability() (SupplierLiability, bool) {
	return agreement.liability, agreement.liability.valid()
}

// distinctPurchasePlans 答一组另约定的卡各自立得住、互不重复且不重复主卡。
func distinctPurchasePlans(primary PricingPlanReference, additional []PricingPlanReference) bool {
	seen := map[PricingPlanReference]bool{primary: true}
	for _, plan := range additional {
		if !plan.valid() || seen[plan] {
			return false
		}
		seen[plan] = true
	}
	return true
}

// AdditionalPurchasePlans 交回 purchasePlan 之外另约定的采购价卡（副本），没约定答空。
func (agreement SupplierAgreement) AdditionalPurchasePlans() []PricingPlanReference {
	return append([]PricingPlanReference(nil), agreement.additionalPlans...)
}

// AgreesPricingPlanVersion 答方案 planID 的 planVersion 那一版是不是本协议约定的采购价卡。渠道择优按协议译依据时以此
// 核对：评价所用的卡不在协议里，成本就不是按这份协议算的。
//
// 约定的引用有两种写法：只写方案标识即约定该方案各版（受控批文与演示种子这样写），写成「方案标识@版本」即只约定那一版
// （表单从价卡目录选时这样写，与 settlement-accounting 拼方案版本引用同一种写法）。
func (agreement SupplierAgreement) AgreesPricingPlanVersion(planID, planVersion string) bool {
	if planID == "" || planVersion == "" {
		return false
	}
	pinned := planID + "@" + planVersion
	for _, plan := range append([]PricingPlanReference{agreement.purchasePlan}, agreement.additionalPlans...) {
		if agreed := plan.String(); agreed == planID || agreed == pinned {
			return true
		}
	}
	return false
}

// ChargeConditions 交回这一版声明的收费发生条件；整节没声明答 false。
func (agreement SupplierAgreement) ChargeConditions() (ChargeOccurrenceConditions, bool) {
	if !agreement.chargeConditions.valid() {
		return ChargeOccurrenceConditions{}, false
	}
	return agreement.chargeConditions, true
}

func (agreement SupplierAgreement) Version() CommercialVersion {
	return agreement.version
}

func (agreement SupplierAgreement) Supplier() PartyID {
	return agreement.supplier
}

func (agreement SupplierAgreement) LegalEntity() LegalEntityReference {
	return agreement.legalEntity
}

func (agreement SupplierAgreement) Scope() CommercialScopeReference {
	return agreement.scope
}

func (agreement SupplierAgreement) Effective() EffectiveInterval {
	return agreement.effective
}

// PurchasePricingPlan 是本协议绑定的采购方向定价方案。采购、销售和法人间结算价格
// 规则分别表达，所以这个方案永远不是面向客户的可执行价格。
func (agreement SupplierAgreement) PurchasePricingPlan() PricingPlanReference {
	return agreement.purchasePlan
}

// Direction 固定为 BUY。供应商商业协议约定的是采购；让它带上别的价格方向，
// 等于把一笔成本装扮成可售价格。
func (agreement SupplierAgreement) Direction() PriceDirection {
	return BuyDirection
}

// Terminate 自该时点起停止本协议支持新的采购决定。它不改写任何既有事实：在它之下
// 已经形成的运输委托、履约事实、供应商账单主张和审核应付，继续引用当时有效的依据。
func (agreement SupplierAgreement) Terminate(
	basis RelationshipBasisReference,
	at time.Time,
) (SupplierAgreement, error) {
	if !agreement.terminatedAt.IsZero() || !basis.valid() || at.IsZero() {
		return SupplierAgreement{}, ErrInvalidSupplierAgreement
	}
	agreement.terminatedAt = at.UTC()
	agreement.terminationOn = basis
	return agreement, nil
}

func (agreement SupplierAgreement) TerminatedAt() (time.Time, bool) {
	if agreement.terminatedAt.IsZero() {
		return time.Time{}, false
	}
	return agreement.terminatedAt, true
}

// NarrowedBy 交回被版本壳上的区间更正收窄的同一版正文（ADR-0233 决定五）：此后按版本点读的核对也照更正判，与闭包选
// 候选同一口径（ADR-0038 决定二）。折法见 versionFold。
func (agreement SupplierAgreement) NarrowedBy(correction ValidityCorrection) (SupplierAgreement, error) {
	if !sameVersionKey(agreement.version, correction.tenant, correction.kind, correction.objectID, correction.version) ||
		!correction.corrected.valid() {
		return SupplierAgreement{}, ErrInvalidSupplierAgreement
	}
	agreement.closure = agreement.closure.narrowedBy(correction)
	return agreement, nil
}

// EndedBy 交回壳已同起点退役（ADR-0233 决定三、五）的同一版正文：它不再支持任何新的采购决定（与业务时点无关，理由
// 见 versionFold.closedWhole），终止时刻读作退役时刻。
func (agreement SupplierAgreement) EndedBy(retirement VersionRetirement) (SupplierAgreement, error) {
	if !sameVersionKey(agreement.version, retirement.tenant, retirement.kind, retirement.objectID, retirement.version) ||
		retirement.at.IsZero() {
		return SupplierAgreement{}, ErrInvalidSupplierAgreement
	}
	agreement.closure = agreement.closure.closedWhole()
	if agreement.terminatedAt.IsZero() || retirement.at.Before(agreement.terminatedAt) {
		agreement.terminatedAt = retirement.at
	}
	return agreement, nil
}

func sameVersionKey(version CommercialVersion, tenant TenantID, kind CommercialObjectKind, objectID CommercialObjectID, label CommercialVersionLabel) bool {
	return version.tenant == tenant && version.kind == kind && version.objectID == objectID && version.version == label
}

// WithEligibility 供读取业务依据时装入本次查询取得的关系有效期，不改变已签协议。
func (a SupplierAgreement) WithEligibility(e SupplierEligibility) SupplierAgreement {
	a.eligibility = &e
	return a
}

// SupportsProcurementAt 回答一个新的采购决定能否依据本协议形成。批准生效与落在
// 有效区间内两者都必需；终止自其自身时点起关闭后续使用；壳上的区间更正收窄区间，同起点退役关闭全部新的使用。
func (agreement SupplierAgreement) SupportsProcurementAt(at time.Time) bool {
	if agreement.version.status != CommercialVersionEffective || agreement.closure.excludes(at) {
		return false
	}
	if !agreement.terminatedAt.IsZero() && !at.Before(agreement.terminatedAt) {
		return false
	}
	return agreement.effective.Contains(at) && (agreement.eligibility == nil || agreement.eligibility.Check(at) == nil)
}
