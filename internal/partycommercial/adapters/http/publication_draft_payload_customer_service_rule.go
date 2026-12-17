package commercialhttp

import (
	"errors"
	"fmt"
	"strconv"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件是客户服务规则册在运营操作者面载荷里的那一格（票 admin-write-faces/18）。一格三层：父行的适用对象（服务产品 / 客户
// 合同恰一）、责任方、范围，加三张子表——索赔期限按种类成行、最低材料与赔付规则按索赔类型成行（ADR-0104 Decision 二）；键名镜像
// 受控批文 customerServiceRuleBody 与规范化文档——同一册在三处（批文、载荷、文档）说同一套词。

// CustomerServiceRuleBodyPayload 是客户服务规则册的正文载荷。适用对象两键恰一在场由这里判成一格问题（落在 applicability 上，
// 判据同 CreditPolicyBodyPayload 的额度两键）——两格都填不是「更明确」，是两条适用声明挤在一条记录上。期限种类与按什么价值赔
// 是本正文的两个封闭集，只按 String() 原词反查，集合外含空串都是那一格的问题——表单不内置枚举，下拉的码来自词表读口（票 20）。起算事件与
// 日历必须是系统算得出截止日的那几种（ClaimDeadlineRule.Computable），在提交时就拦；索赔类型与材料是开放引用（解释权在
// visibility-exception），只查非空不校验存在性。三项合起来至少一行、每一种期限在同一索赔类型上与每一种索赔类型的材料、赔付至多一行
// 是跨行的门，由领域规范化在预览上答成`未受理`带成因，不在这里判。
type CustomerServiceRuleBodyPayload struct {
	ServiceProduct     string                         `json:"serviceProduct,omitempty"`
	CustomerContract   string                         `json:"customerContract,omitempty"`
	Responsible        string                         `json:"responsible"`
	Scope              string                         `json:"scope"`
	ClaimDeadlines     []ClaimDeadlineRulePayload     `json:"claimDeadlines"`
	MinimumMaterials   []MinimumMaterialsRulePayload  `json:"minimumMaterials"`
	ClaimCompensations []ClaimCompensationRulePayload `json:"claimCompensations,omitempty"`
}

// ClaimDeadlineRulePayload 是一行索赔期限：种类 × 索赔类型（缺席即全部类型）× 起算事件引用 × 整数天 × 日历引用。days 用普通
// 整数而不是指针：零与缺席在这里同义——都不是一条算得出东西的期限（判据同批文 claimDeadlineDocument）。
type ClaimDeadlineRulePayload struct {
	Kind       string `json:"kind"`
	ClaimKind  string `json:"claimKind,omitempty"`
	StartEvent string `json:"startEvent"`
	Days       int    `json:"days"`
	Calendar   string `json:"calendar"`
}

// MinimumMaterialsRulePayload 是一行最低材料：一种索赔类型与它必须齐备的材料清单。空清单由 NewMinimumMaterialsRule 拒——
// 「这一类不要材料」没有任何消费方读得出来，要说也该是不写这一行。
type MinimumMaterialsRulePayload struct {
	ClaimKind string   `json:"claimKind"`
	Materials []string `json:"materials"`
}

// ClaimCompensationRulePayload 是一行赔付规则：索赔类型（缺席即全部类型）× 按什么价值赔 × 比例 × 免赔与上限 × 退运费比例。比例是
// 万分比；金额是 currency 的最小单位，缺席与零同义——没有这一项。
type ClaimCompensationRulePayload struct {
	ClaimKind                string `json:"claimKind,omitempty"`
	Basis                    string `json:"basis"`
	RatioBasisPoints         int64  `json:"ratioBasisPoints,omitempty"`
	Currency                 string `json:"currency,omitempty"`
	DeductibleMinor          int64  `json:"deductibleMinor,omitempty"`
	ParcelCapMinor           int64  `json:"parcelCapMinor,omitempty"`
	KilogramCapMinor         int64  `json:"kilogramCapMinor,omitempty"`
	FreightRefundBasisPoints int64  `json:"freightRefundBasisPoints,omitempty"`
}

// body 把规则载荷逐格过领域构造门。三张子表逐行点名（claimDeadlines[i] / minimumMaterials[i] / claimCompensations[i]）；适用对象两键恰一在场在这里判成
// 一格问题，不由这里挑一格读。
func (payload CustomerServiceRuleBodyPayload) body(problems *PublicationPayloadProblems) domain.CustomerServiceRuleBody {
	const field = "customerServiceRule"
	body := domain.CustomerServiceRuleBody{
		Applicability: payload.applicability(problems, field),
		Responsible:   requireField(problems, field+".responsible", domain.NewPartyID, payload.Responsible),
		Scope:         requireField(problems, field+".scope", domain.NewCommercialScopeReference, payload.Scope),
		Deadlines:     make([]domain.ClaimDeadlineRule, 0, len(payload.ClaimDeadlines)),
		Materials:     make([]domain.MinimumMaterialsRule, 0, len(payload.MinimumMaterials)),
		Compensations: make([]domain.ClaimCompensationRule, 0, len(payload.ClaimCompensations)),
	}
	for index, row := range payload.ClaimDeadlines {
		body.Deadlines = append(body.Deadlines, row.rule(problems, fmt.Sprintf("%s.claimDeadlines[%d]", field, index)))
	}
	for index, row := range payload.MinimumMaterials {
		body.Materials = append(body.Materials, row.rule(problems, fmt.Sprintf("%s.minimumMaterials[%d]", field, index)))
	}
	for index, row := range payload.ClaimCompensations {
		body.Compensations = append(body.Compensations, row.rule(problems, fmt.Sprintf("%s.claimCompensations[%d]", field, index)))
	}
	return body
}

// applicability 把两键折成两格封闭的适用对象：恰一在场才立得住；两空与两满都是一格问题（落在 applicability 上）——同一个
// 标识串作产品与作合同是两件事，这里不替操作者挑一个。
func (payload CustomerServiceRuleBodyPayload) applicability(problems *PublicationPayloadProblems, field string) domain.CustomerServiceRuleApplicability {
	switch {
	case payload.ServiceProduct != "" && payload.CustomerContract == "":
		return domain.CustomerServiceRuleAppliesToServiceProduct(
			requireField(problems, field+".serviceProduct", domain.NewCommercialObjectID, payload.ServiceProduct))
	case payload.ServiceProduct == "" && payload.CustomerContract != "":
		return domain.CustomerServiceRuleAppliesToCustomerContract(
			requireField(problems, field+".customerContract", domain.NewCommercialObjectID, payload.CustomerContract))
	default:
		problems.add(field+".applicability", exactlyOne("适用对象", "适用对象须恰一格在场：serviceProduct 或 customerContract"))
		return domain.CustomerServiceRuleApplicability{}
	}
}

// rule 把一行索赔期限折成领域值对象。各格各自过门后再拼——上面某格已记过问题时不再拼，免得把同一格的零值再记一遍
// （判据同 PreAcceptanceControlItemPayload.item）。拼好的一行再核算不算得出截止日：规则随委托接受固定，发布之后才发现算不出，
// 那之间接受的包裹就补不回来了。
func (payload ClaimDeadlineRulePayload) rule(problems *PublicationPayloadProblems, field string) domain.ClaimDeadlineRule {
	before := len(problems.Problems)
	kind, known := domain.ClaimDeadlineKindNamed(payload.Kind)
	if !known {
		problems.add(field+".kind", notInSet("期限种类", payload.Kind, ""))
	}
	startEvent := requireField(problems, field+".startEvent", domain.NewDeadlineStartEventReference, payload.StartEvent)
	if payload.Days <= 0 {
		problems.add(field+".days", coded(ProblemCodeDaysNotPositive, map[string]string{"value": strconv.Itoa(payload.Days)}, fmt.Errorf("时长须为正整数天，收到 %d", payload.Days)))
	}
	calendar := requireField(problems, field+".calendar", namedBusinessCalendar, payload.Calendar)
	if len(problems.Problems) != before {
		return domain.ClaimDeadlineRule{}
	}
	rule, err := domain.NewClaimDeadlineRule(kind, startEvent, payload.Days, calendar)
	if err != nil {
		problems.add(field, err)
		return rule
	}
	computable := rule.Computable()
	if errors.Is(computable, domain.ErrClaimDeadlineStartEventNotOffered) {
		problems.add(field+".startEvent", coded(ProblemCodeDeadlineStartEventNotOffered, map[string]string{"value": payload.StartEvent}, domain.ErrClaimDeadlineStartEventNotOffered))
	}
	if errors.Is(computable, domain.ErrClaimDeadlineCalendarNotComputable) {
		problems.add(field+".calendar", calendarNotComputable(payload.Calendar, domain.ErrClaimDeadlineCalendarNotComputable))
	}
	return payload.forClaimKind(problems, field, rule)
}

// forClaimKind 把点名的索赔类型挂到这一行上；没有点名的原样交回，管全部类型。
func (payload ClaimDeadlineRulePayload) forClaimKind(problems *PublicationPayloadProblems, field string, rule domain.ClaimDeadlineRule) domain.ClaimDeadlineRule {
	if payload.ClaimKind == "" {
		return rule
	}
	claimKind := requireField(problems, field+".claimKind", domain.NewClaimKindReference, payload.ClaimKind)
	if claimKind.String() == "" {
		return rule
	}
	named, err := rule.ForClaimKind(claimKind)
	if err != nil {
		problems.add(field+".claimKind", coded(ProblemCodeDeadlineClaimKindNotAllowed, map[string]string{"value": payload.ClaimKind}, err))
		return rule
	}
	return named
}

// namedBusinessCalendar 给写坏时区的自然日日历贴上它自己的问题码，与「不是自然日」答同一码：对填的人是同一件事——重选时区。
func namedBusinessCalendar(value string) (domain.BusinessCalendarReference, error) {
	calendar, err := domain.NewBusinessCalendarReference(value)
	if errors.Is(err, domain.ErrClaimDeadlineCalendarNotComputable) {
		return calendar, calendarNotComputable(value, err)
	}
	return calendar, err
}

func calendarNotComputable(value string, cause error) error {
	return coded(ProblemCodeDeadlineCalendarNotComputable, map[string]string{"value": value}, cause)
}

// rule 把一行赔付规则折成领域值对象。各格各自点名；哪几格可以同在由 NewClaimCompensationRule 答，这里只把它的拒因贴回最该改的
// 那一格上。
func (payload ClaimCompensationRulePayload) rule(problems *PublicationPayloadProblems, field string) domain.ClaimCompensationRule {
	before := len(problems.Problems)
	basis, known := domain.ClaimCompensationBasisNamed(payload.Basis)
	if !known {
		problems.add(field+".basis", notInSet("按什么价值赔", payload.Basis, ""))
	}
	terms := domain.ClaimCompensationTerms{
		Basis:                    basis,
		RatioBasisPoints:         payload.RatioBasisPoints,
		DeductibleMinor:          payload.DeductibleMinor,
		ParcelCapMinor:           payload.ParcelCapMinor,
		KilogramCapMinor:         payload.KilogramCapMinor,
		FreightRefundBasisPoints: payload.FreightRefundBasisPoints,
	}
	goods := known && basis != domain.CompensateNoGoodsValue
	if payload.RatioBasisPoints < 0 || payload.RatioBasisPoints > 10_000 || (goods && payload.RatioBasisPoints == 0) {
		problems.add(field+".ratioBasisPoints", shareOutOfRange(payload.RatioBasisPoints))
	}
	if payload.FreightRefundBasisPoints < 0 || payload.FreightRefundBasisPoints > 10_000 {
		problems.add(field+".freightRefundBasisPoints", shareOutOfRange(payload.FreightRefundBasisPoints))
	}
	for _, amount := range []struct {
		field string
		minor int64
	}{
		{"deductibleMinor", payload.DeductibleMinor},
		{"parcelCapMinor", payload.ParcelCapMinor},
		{"kilogramCapMinor", payload.KilogramCapMinor},
	} {
		if amount.minor < 0 {
			problems.add(field+"."+amount.field, coded(ProblemCodeAmountNegative,
				map[string]string{"value": strconv.FormatInt(amount.minor, 10)}, domain.ErrInvalidClaimCompensationRule))
		}
	}
	if payload.Currency != "" {
		terms.Currency = requireField(problems, field+".currency", domain.NewCatalogueCurrencyCode, payload.Currency)
	}
	if len(problems.Problems) != before {
		return domain.ClaimCompensationRule{}
	}
	rule, err := domain.NewClaimCompensationRule(terms)
	switch {
	case errors.Is(err, domain.ErrClaimCompensationCurrencyMismatch):
		problems.add(field+".currency", coded(ProblemCodeAmountCurrencyMismatch, nil, err))
		return rule
	case errors.Is(err, domain.ErrClaimCompensationGoodsTermsWithoutBasis):
		problems.add(field+".basis", coded(ProblemCodeGoodsTermsWithoutBasis, nil, err))
		return rule
	case err != nil:
		problems.add(field, err)
		return rule
	case payload.ClaimKind == "":
		return rule
	}
	claimKind := requireField(problems, field+".claimKind", domain.NewClaimKindReference, payload.ClaimKind)
	if claimKind.String() == "" {
		return rule
	}
	named, err := rule.ForClaimKind(claimKind)
	if err != nil {
		problems.add(field+".claimKind", err)
	}
	return named
}

func shareOutOfRange(value int64) error {
	return coded(ProblemCodeShareOutOfRange, map[string]string{"value": strconv.FormatInt(value, 10)}, domain.ErrInvalidClaimCompensationRule)
}

// rule 把一行最低材料折成领域值对象。清单逐项点名（materials[j]）；索赔类型与清单各自过门后再拼，判据同上。空清单与清单内
// 重复由 NewMinimumMaterialsRule 答、记在行上。
func (payload MinimumMaterialsRulePayload) rule(problems *PublicationPayloadProblems, field string) domain.MinimumMaterialsRule {
	before := len(problems.Problems)
	claimKind := requireField(problems, field+".claimKind", domain.NewClaimKindReference, payload.ClaimKind)
	materials := make([]domain.MaterialRequirementReference, 0, len(payload.Materials))
	for index, raw := range payload.Materials {
		materials = append(materials, requireField(problems, fmt.Sprintf("%s.materials[%d]", field, index), domain.NewMaterialRequirementReference, raw))
	}
	if len(problems.Problems) != before {
		return domain.MinimumMaterialsRule{}
	}
	rule, err := domain.NewMinimumMaterialsRule(claimKind, materials)
	if err != nil {
		problems.add(field, err)
	}
	return rule
}
