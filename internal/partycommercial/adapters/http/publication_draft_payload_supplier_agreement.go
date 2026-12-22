package commercialhttp

import (
	"errors"
	"fmt"
	"strconv"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件是供应商协议册在运营操作者面载荷上的那一节（票 admin-write-faces/11）：线格式与逐格翻译。它挂在
// publication_draft_payload.go 的 CommercialPublicationPayload 上一格，解码、身份与逐格问题的规矩都在那一份。

// SupplierAgreementBodyPayload 镜像受控批文 supplierAgreementBodyDocument 与规范化文档的键名：供应商与责任法人是
// 主数据读面上的引用、采购方案是 parcel-pricing 方案版本的引用串（表单从价卡目录选，不读方案内容），区间上界可缺。
//
// 没有方向键：领域把供应商协议的方向钉死为 BUY，载荷里出现 direction 由严格解码按未知键拒——与批文口同一条规矩。
type SupplierAgreementBodyPayload struct {
	Profile           *domain.AgreementProfile `json:"profile,omitempty"`
	Supplier          string                   `json:"supplier"`
	LegalEntity       string                   `json:"legalEntity"`
	Scope             string                   `json:"scope"`
	PurchasePlan      string                   `json:"purchasePlan"`
	EffectiveStartsAt string                   `json:"effectiveStartsAt"`
	EffectiveEndsAt   string                   `json:"effectiveEndsAt,omitempty"`
	// ChargeConditions 镜像批文 chargeConditions（ADR-0209）：缺键即这一版没声明；空数组由领域拒。
	ChargeConditions []ChargeConditionPayload `json:"chargeConditions,omitempty"`
	// AdditionalPurchasePlans 镜像批文 additionalPurchasePlans：purchasePlan 之外另约定的采购价卡，缺键或空即只约定一张。
	AdditionalPurchasePlans []string `json:"additionalPurchasePlans,omitempty"`
	// Liability 镜像批文 liability：责任条款一节，缺键即这一版没约定。
	Liability *SupplierLiabilityPayload `json:"liability,omitempty"`
}

// SupplierLiabilityPayload 是责任条款的两张表，可以只写一张；赔付行与客户服务规则的 claimCompensations 同一种行。
type SupplierLiabilityPayload struct {
	ClaimLimits   []SupplierClaimLimitPayload    `json:"claimLimits,omitempty"`
	Compensations []ClaimCompensationRulePayload `json:"compensations,omitempty"`
}

// SupplierClaimLimitPayload 是一行索赔期限；claimKind 缺席即全部类型，noticeDays 缺席即没约定要先通知。
type SupplierClaimLimitPayload struct {
	ClaimKind  string `json:"claimKind,omitempty"`
	StartsFrom string `json:"startsFrom"`
	NoticeDays int    `json:"noticeDays,omitempty"`
	ClaimDays  int    `json:"claimDays"`
	Calendar   string `json:"calendar"`
	CountsWhen string `json:"countsWhen"`
}

// ChargeConditionPayload 是协议对一个发生原因的声明，键名与批文同。charged 是指针，理由同批文：「不计费」要登记方
// 自己说，缺键不代说。
type ChargeConditionPayload struct {
	Reason       string `json:"reason"`
	Charged      *bool  `json:"charged"`
	QuantityForm string `json:"quantityForm,omitempty"`
}

// body 把供应商协议正文逐格过领域构造门；每一格的问题落在 supplierAgreement.<键> 上，收齐后由调用方一次交回。
func (payload SupplierAgreementBodyPayload) body(problems *PublicationPayloadProblems) domain.SupplierAgreementBody {
	body := domain.SupplierAgreementBody{
		Profile:      payload.Profile,
		Supplier:     requireField(problems, "supplierAgreement.supplier", domain.NewPartyID, payload.Supplier),
		LegalEntity:  requireField(problems, "supplierAgreement.legalEntity", domain.NewLegalEntityReference, payload.LegalEntity),
		Scope:        requireField(problems, "supplierAgreement.scope", domain.NewCommercialScopeReference, payload.Scope),
		PurchasePlan: requireField(problems, "supplierAgreement.purchasePlan", domain.NewPricingPlanReference, payload.PurchasePlan),
		Effective: intervalField(problems, "supplierAgreement.effectiveStartsAt", "supplierAgreement.effectiveEndsAt",
			payload.EffectiveStartsAt, payload.EffectiveEndsAt),
	}
	if payload.ChargeConditions != nil {
		body.ChargeConditions = chargeConditionsField(problems, payload.ChargeConditions)
	}
	seen := map[string]bool{payload.PurchasePlan: true}
	for index, raw := range payload.AdditionalPurchasePlans {
		field := fmt.Sprintf("supplierAgreement.additionalPurchasePlans[%d]", index)
		if seen[raw] {
			problems.add(field, coded(ProblemCodeListEmptyOrDuplicate, nil, fmt.Errorf("采购价卡 %s 已约定过", raw)))
			continue
		}
		seen[raw] = true
		body.AdditionalPurchasePlans = append(body.AdditionalPurchasePlans,
			requireField(problems, field, domain.NewPricingPlanReference, raw))
	}
	if payload.Liability != nil {
		body.Liability = payload.Liability.liability(problems)
	}
	return body
}

// liability 逐行过领域构造门，问题落在 supplierAgreement.liability 下各行各格上；有问题时交回 nil，由调用方按问题清单整体作答。
func (payload SupplierLiabilityPayload) liability(problems *PublicationPayloadProblems) *domain.SupplierLiability {
	const field = "supplierAgreement.liability"
	before := len(problems.Problems)
	limits := make([]domain.SupplierClaimLimit, 0, len(payload.ClaimLimits))
	for index, row := range payload.ClaimLimits {
		limits = append(limits, row.limit(problems, fmt.Sprintf("%s.claimLimits[%d]", field, index)))
	}
	compensations := make([]domain.ClaimCompensationRule, 0, len(payload.Compensations))
	for index, row := range payload.Compensations {
		compensations = append(compensations, row.rule(problems, fmt.Sprintf("%s.compensations[%d]", field, index)))
	}
	if len(problems.Problems) != before {
		return nil
	}
	liability, err := domain.NewSupplierLiability(limits, compensations)
	if err != nil {
		problems.add(field, coded(ProblemCodeListEmptyOrDuplicate, nil, err))
		return nil
	}
	return &liability
}

// limit 把一行索赔期限折成领域值：各格各自点名，都立得住再拼。
func (payload SupplierClaimLimitPayload) limit(problems *PublicationPayloadProblems, field string) domain.SupplierClaimLimit {
	before := len(problems.Problems)
	start, known := domain.SupplierClaimStartNamed(payload.StartsFrom)
	if !known {
		problems.add(field+".startsFrom", notInSet("从哪天数起", payload.StartsFrom, ""))
	}
	receipt, known := domain.SupplierClaimReceiptNamed(payload.CountsWhen)
	if !known {
		problems.add(field+".countsWhen", notInSet("做到哪一步算提出", payload.CountsWhen, ""))
	}
	if payload.ClaimDays <= 0 {
		problems.add(field+".claimDays", daysNotPositive(payload.ClaimDays))
	}
	if payload.NoticeDays < 0 {
		problems.add(field+".noticeDays", daysNotPositive(payload.NoticeDays))
	}
	calendar := requireField(problems, field+".calendar", namedBusinessCalendar, payload.Calendar)
	if len(problems.Problems) != before {
		return domain.SupplierClaimLimit{}
	}
	limit, err := domain.NewSupplierClaimLimit(domain.SupplierClaimLimitTerms{
		Start: start, NoticeDays: payload.NoticeDays, ClaimDays: payload.ClaimDays, Calendar: calendar, CountsWhen: receipt,
	})
	switch {
	case errors.Is(err, domain.ErrSupplierNoticeAfterClaim):
		problems.add(field+".noticeDays", coded(ProblemCodeNoticeAfterClaim, nil, err))
		return limit
	case errors.Is(err, domain.ErrClaimDeadlineCalendarNotComputable):
		problems.add(field+".calendar", calendarNotComputable(payload.Calendar, err))
		return limit
	case err != nil:
		problems.add(field, err)
		return limit
	case payload.ClaimKind == "":
		return limit
	}
	claimKind := requireField(problems, field+".claimKind", domain.NewClaimKindReference, payload.ClaimKind)
	if claimKind.String() == "" {
		return limit
	}
	named, err := limit.ForClaimKind(claimKind)
	if err != nil {
		problems.add(field+".claimKind", err)
	}
	return named
}

func daysNotPositive(days int) error {
	return coded(ProblemCodeDaysNotPositive, map[string]string{"value": strconv.Itoa(days)}, fmt.Errorf("时长须为正整数天，收到 %d", days))
}

// chargeConditionsField 逐条过领域构造门；某一条的问题落在 supplierAgreement.chargeConditions[<序>] 上，整节立不住
// （空、同一原因两条）落在 supplierAgreement.chargeConditions 上。有问题时交回 nil，由调用方按问题清单整体作答。
func chargeConditionsField(problems *PublicationPayloadProblems, payloads []ChargeConditionPayload) *domain.ChargeOccurrenceConditions {
	conditions := make([]domain.ChargeOccurrenceCondition, 0, len(payloads))
	clean := true
	for index, payload := range payloads {
		field := fmt.Sprintf("supplierAgreement.chargeConditions[%d]", index)
		if payload.Charged == nil {
			problems.add(field+".charged", coded(ProblemCodeChargedUndeclared, nil, errors.New("计不计费要协议自己说，缺键不代说")))
			clean = false
			continue
		}
		condition, err := domain.ChargeOccurrenceConditionOf(payload.Reason, *payload.Charged, payload.QuantityForm)
		if err != nil {
			problems.add(field, err)
			clean = false
			continue
		}
		conditions = append(conditions, condition)
	}
	if !clean {
		return nil
	}
	conditionSet, err := domain.NewChargeOccurrenceConditions(conditions...)
	if err != nil {
		problems.add("supplierAgreement.chargeConditions", coded(ProblemCodeListEmptyOrDuplicate, nil, fmt.Errorf("空清单或同一原因两条：%w", err)))
		return nil
	}
	return &conditionSet
}
