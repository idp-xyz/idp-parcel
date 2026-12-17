package domain

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/referenceconfig"
)

var (
	// ErrInvalidCustomerServiceRuleVersion 拒绝立不住的客户服务规则版本。
	ErrInvalidCustomerServiceRuleVersion = errors.New("party commercial: invalid customer service rule version")
	// ErrDuplicateCustomerServiceRuleItem 拒绝同一键下的第二行正文：同一种期限两行、同一索赔类型
	// 两份材料清单。与「立不住」分格，因为恢复动作不同——前者去掉多出的那一行，后者去补内容。
	ErrDuplicateCustomerServiceRuleItem = errors.New("party commercial: duplicate customer service rule item")
	// ErrInvalidClaimDeadlineRule 拒绝立不住的索赔期限规则行。
	ErrInvalidClaimDeadlineRule = errors.New("party commercial: invalid claim deadline rule")
	// ErrClaimDeadlineStartEventNotOffered 报出起算事件不是系统折得出时刻的那几种：不在这一种期限的候选目录里。
	ErrClaimDeadlineStartEventNotOffered = errors.New("party commercial: the claim deadline start event is not one the system can resolve")
	// ErrClaimDeadlineCalendarNotComputable 报出日历不是系统算得了日的：不是带时区的自然日。
	ErrClaimDeadlineCalendarNotComputable = errors.New("party commercial: the claim deadline calendar is not one the system can count days on")
	// ErrInvalidMinimumMaterialsRule 拒绝立不住的最低材料规则行。
	ErrInvalidMinimumMaterialsRule = errors.New("party commercial: invalid minimum materials rule")
	// ErrCustomerServiceRuleApplicabilityMismatch 报出版本壳指名的产品 / 合同与正文适用声明不一致。
	ErrCustomerServiceRuleApplicabilityMismatch = errors.New("party commercial: customer service rule applicability disagrees with the version's named reference")
)

// CustomerServiceRuleApplicability 是规则版本挂在哪个商业对象上的封闭两格：服务产品版本或
// 客户合同版本（CONTEXT「按服务产品和客户合同明确适用范围」）。
//
// declared 让零值立不住。「没说挂在哪」与「挂在一个尚未指明的对象上」在裸的引用零值里长得
// 一样，而前者是输入缺件、后者是一句该被拒的声明——判据同 ProductChannelBinding 的两格封闭。
type CustomerServiceRuleApplicability struct {
	declared bool
	product  CommercialObjectID
	contract CommercialObjectID
}

// CustomerServiceRuleAppliesToServiceProduct 声明本规则版本随某个服务产品适用。
func CustomerServiceRuleAppliesToServiceProduct(product CommercialObjectID) CustomerServiceRuleApplicability {
	return CustomerServiceRuleApplicability{declared: true, product: product}
}

// CustomerServiceRuleAppliesToCustomerContract 声明本规则版本随某个客户合同适用。
//
// 与上一格分开而不合成「一个标识加一个类别字段」：同一个标识串作产品与作合同是两件事，而合成
// 之后它们在那一列里长得一模一样，类别设错时没有任何东西能分辨——判据同票 03 对额度取值形态
// 的裁断（并存两格，落在哪一格本身就是判别式）。
func CustomerServiceRuleAppliesToCustomerContract(contract CommercialObjectID) CustomerServiceRuleApplicability {
	return CustomerServiceRuleApplicability{declared: true, contract: contract}
}

func (applicability CustomerServiceRuleApplicability) ServiceProduct() (CommercialObjectID, bool) {
	return applicability.product, applicability.product.valid()
}

func (applicability CustomerServiceRuleApplicability) CustomerContract() (CommercialObjectID, bool) {
	return applicability.contract, applicability.contract.valid()
}

func (applicability CustomerServiceRuleApplicability) valid() bool {
	if !applicability.declared {
		return false
	}
	// 恰一格有值。两格都填不是「更明确」，是两条适用声明挤在一条记录上，续办时答不出该按哪条。
	return applicability.product.valid() != applicability.contract.valid()
}

// ConsistentCustomerServiceRuleApplicability 核版本壳与正文的适用声明。壳上指名了客户合同时，正文必须挂同一份
// 合同——壳指名合同就是合同层（ADR-0176），正文挂产品的这一版自相矛盾（ADR-0178 决定二）；壳上指名了服务产品而
// 正文也挂产品时，两处必须是同一个。壳上什么都没指名，或只指名服务产品而正文挂合同，无从比对而放行：那一版归
// 产品层，正文挂的合同由消费侧点核对到闭包采用的那一份（ADR-0176 决定四）。
//
// 与 ConsistentAcceptanceRulePackage 同一道核对，也放在同样的两处：发布写入前与点读之后
// （ADR-0104 Decision 四）。解析按范围与锚点选版本壳、不看正文，所以「这一版挂的是不是我手上
// 这份产品 / 合同」只能在拿到正文之后核，核不过是坏数据而不是「没配规则」。
func ConsistentCustomerServiceRuleApplicability(
	version CommercialVersion,
	applicability CustomerServiceRuleApplicability,
) error {
	if named, present := version.ReferenceTo(CustomerContractObject); present {
		if contract, applies := applicability.CustomerContract(); !applies || contract != named {
			return ErrCustomerServiceRuleApplicabilityMismatch
		}
	}
	if product, applies := applicability.ServiceProduct(); applies {
		if named, present := version.ReferenceTo(ServiceProductObject); present && named != product {
			return ErrCustomerServiceRuleApplicabilityMismatch
		}
	}
	return nil
}

// ClaimDeadlineKind 是索赔期限的种类，封闭三格，逐字对应 visibility-exception CONTEXT「客户首次
// 索赔期限、资料补充期限和结论复核期限是三个独立期限」。独立意味着一版规则对每一种至多说一次，
// 也不得拿一种顶替另一种——所以它是行的键而不是行上的一列标记。
type ClaimDeadlineKind uint8

const (
	ClaimDeadlineKindInvalid ClaimDeadlineKind = iota
	FirstClaimDeadline
	MaterialSupplementDeadline
	ConclusionReviewDeadline
)

func (kind ClaimDeadlineKind) valid() bool {
	return kind >= FirstClaimDeadline && kind <= ConclusionReviewDeadline
}

func (kind ClaimDeadlineKind) String() string {
	switch kind {
	case FirstClaimDeadline:
		return "FIRST_CLAIM"
	case MaterialSupplementDeadline:
		return "MATERIAL_SUPPLEMENT"
	case ConclusionReviewDeadline:
		return "CONCLUSION_REVIEW"
	default:
		return ""
	}
}

// startEventDirectory 是这一种期限的起算事件候选所在的参考配置目录。三种期限各有各的目录：资料补充从要求补充起算、
// 结论复核从结论起算，把签收填给它们，算出来的是一个没有意义的时刻。
func (kind ClaimDeadlineKind) startEventDirectory() string {
	switch kind {
	case FirstClaimDeadline:
		return "visibility-exception/first-claim-start-events/"
	case MaterialSupplementDeadline:
		return "visibility-exception/material-supplement-start-events/"
	case ConclusionReviewDeadline:
		return "visibility-exception/conclusion-review-start-events/"
	default:
		return ""
	}
}

// DeadlineStartEventReference 指名一条期限从哪个事件起算。
//
// 取值是引用，时刻怎么取归 visibility-exception；本上下文只核它落在哪个目录（ClaimDeadlineRule.Computable）。构造门照收
// 不带参考配置前缀的串：早先发布的规则版本里有手写的词，读回时要立得住。带前缀的必须指向已发布的一版，理由同
// RuleReference。
type DeadlineStartEventReference struct{ requiredValue }

func NewDeadlineStartEventReference(value string) (DeadlineStartEventReference, error) {
	if _, claimed, err := referenceconfig.OpenCitation(value); claimed && err != nil {
		return DeadlineStartEventReference{}, fmt.Errorf("deadline start event reference: %w", err)
	}
	required, err := newRequiredValue("deadline start event reference", value)
	return DeadlineStartEventReference{required}, err
}

// naturalDaysCalendarScheme 起头的日历串说的是「自然日，按这个时区切日」，后接 IANA 时区名。
const naturalDaysCalendarScheme = "NATURAL-DAYS:"

// BusinessCalendarReference 指名一条期限按什么日历计日。系统算得了的只有自然日，写成 `NATURAL-DAYS:<IANA 时区名>`：
// 时区决定一天从哪里切开，是租户取值，本上下文不给默认。别的串照收（早先发布的版本里有手写的词），只是算不出截止日。
// 工作日日历要先有节假日册，没有那本册之前不给它留写法。
type BusinessCalendarReference struct{ requiredValue }

func NewBusinessCalendarReference(value string) (BusinessCalendarReference, error) {
	if zone, natural := strings.CutPrefix(value, naturalDaysCalendarScheme); natural {
		if _, err := naturalDaysZone(zone); err != nil {
			return BusinessCalendarReference{}, err
		}
	}
	required, err := newRequiredValue("business calendar reference", value)
	return BusinessCalendarReference{required}, err
}

// NaturalDaysZone 交回自然日日历切日用的时区；不是自然日日历的答 false。
func (reference BusinessCalendarReference) NaturalDaysZone() (*time.Location, bool) {
	zone, natural := strings.CutPrefix(reference.String(), naturalDaysCalendarScheme)
	if !natural {
		return nil, false
	}
	location, err := naturalDaysZone(zone)
	return location, err == nil
}

// naturalDaysZone 只收时区库里的名字。空串与 Local 都被 time.LoadLocation 接受，却分别读成 UTC 与服务器所在时区——收下
// 它，截止日就按部署的机器算。
func naturalDaysZone(name string) (*time.Location, error) {
	if name == "" || name == "Local" {
		return nil, fmt.Errorf("%w: time zone %q", ErrClaimDeadlineCalendarNotComputable, name)
	}
	location, err := time.LoadLocation(name)
	if err != nil {
		return nil, fmt.Errorf("%w: time zone %q", ErrClaimDeadlineCalendarNotComputable, name)
	}
	return location, nil
}

// ClaimDeadlineRule 是索赔期限正文的一行：种类 × 索赔类型（可缺）× 起算事件 × 时长 × 日历引用（ADR-0104 Decision 二）。
//
// 时长以整数天计。截止时刻本身不在这里算，那是 VE 拿起算事实与这条规则派生出来的事实，归 VE。
//
// claimKind 在场时这一行只管那一种索赔类型，缺席时管全部类型。只有首次索赔期限分类型：丢件没有签收，跟着别的类型从签收
// 起算就永远算不出截止日，所以它要能有自己的起算事件与天数；资料补充与结论复核从索赔自己的进程起算，不随类型变。
type ClaimDeadlineRule struct {
	kind       ClaimDeadlineKind
	claimKind  ClaimKindReference
	startEvent DeadlineStartEventReference
	days       int
	calendar   BusinessCalendarReference
}

// NewClaimDeadlineRule 只校形状不校值：种类在集内、两处引用非空、时长为正。非正时长会把截止算到
// 起算之前或与之相等，那样的期限一形成就已届满——它不是一条严的规则，是一条算不出东西的规则。
// 交回的行管全部索赔类型；只管一种的再经 ForClaimKind。
func NewClaimDeadlineRule(
	kind ClaimDeadlineKind,
	startEvent DeadlineStartEventReference,
	days int,
	calendar BusinessCalendarReference,
) (ClaimDeadlineRule, error) {
	rule := ClaimDeadlineRule{kind: kind, startEvent: startEvent, days: days, calendar: calendar}
	if !rule.valid() {
		return ClaimDeadlineRule{}, ErrInvalidClaimDeadlineRule
	}
	return rule, nil
}

// ForClaimKind 交回只管这一种索赔类型的同一条规则。不是首次索赔期限的行不收：另两种期限没有分类型的读法，收下就是登了一条
// 没人会读的规则。
func (rule ClaimDeadlineRule) ForClaimKind(claimKind ClaimKindReference) (ClaimDeadlineRule, error) {
	if !claimKind.valid() {
		return ClaimDeadlineRule{}, ErrInvalidClaimDeadlineRule
	}
	rule.claimKind = claimKind
	if !rule.valid() {
		return ClaimDeadlineRule{}, ErrInvalidClaimDeadlineRule
	}
	return rule, nil
}

func (rule ClaimDeadlineRule) valid() bool {
	return rule.kind.valid() && rule.startEvent.valid() && rule.days > 0 && rule.calendar.valid() &&
		(rule.claimKind == ClaimKindReference{} || rule.kind == FirstClaimDeadline)
}

// Computable 核这一行是不是系统算得出截止日的：起算事件在本种期限的候选目录里，日历是带时区的自然日。规则随委托接受固定，
// 发布出去的一条算不出的规则，那之后接受的包裹就再也补不上截止日，所以要在人写下它的时候拦，不留到有人索赔那天。
//
// 它不进构造门：早先发布的版本要读得回来，已发布过的批文原样重放也要照答「已登记」。
//
// 起算事件与日历各答各的，两格都不行时两条原因一并交回。
func (rule ClaimDeadlineRule) Computable() error {
	var startEvent, calendar error
	reference, cited := referenceconfig.ParseCitation(rule.startEvent.String())
	if !cited || !strings.HasPrefix(reference.Identifier(), rule.kind.startEventDirectory()) {
		startEvent = ErrClaimDeadlineStartEventNotOffered
	}
	if _, natural := rule.calendar.NaturalDaysZone(); !natural {
		calendar = ErrClaimDeadlineCalendarNotComputable
	}
	return errors.Join(startEvent, calendar)
}

func (rule ClaimDeadlineRule) Kind() ClaimDeadlineKind {
	return rule.kind
}

// ClaimKind 交回这一行只管的索赔类型；false 即管全部类型。
func (rule ClaimDeadlineRule) ClaimKind() (ClaimKindReference, bool) {
	return rule.claimKind, rule.claimKind.valid()
}

func (rule ClaimDeadlineRule) StartEvent() DeadlineStartEventReference {
	return rule.startEvent
}

func (rule ClaimDeadlineRule) DurationDays() int {
	return rule.days
}

func (rule ClaimDeadlineRule) Calendar() BusinessCalendarReference {
	return rule.calendar
}

// claimDeadlineKey 是一行索赔期限的键：种类加索赔类型，类型为空即管全部类型的那一行。
type claimDeadlineKey struct {
	kind      ClaimDeadlineKind
	claimKind ClaimKindReference
}

// ClaimKindReference 指名一种索赔类型。类型目录归 visibility-exception，本上下文只携带引用。
type ClaimKindReference struct{ requiredValue }

func NewClaimKindReference(value string) (ClaimKindReference, error) {
	required, err := newRequiredValue("claim kind reference", value)
	return ClaimKindReference{required}, err
}

// MaterialRequirementReference 指名一件材料条目。材料目录归 visibility-exception（它的资格编排
// 拿目录签发的材料引用与已收到的作差集），本上下文只携带引用。
type MaterialRequirementReference struct{ requiredValue }

func NewMaterialRequirementReference(value string) (MaterialRequirementReference, error) {
	required, err := newRequiredValue("material requirement reference", value)
	return MaterialRequirementReference{required}, err
}

// MinimumMaterialsRule 是最低材料正文的一行：一种索赔类型在这一版规则下必须齐备的材料清单
// （ADR-0104 Decision 二）。
type MinimumMaterialsRule struct {
	claimKind ClaimKindReference
	materials []MaterialRequirementReference
}

// NewMinimumMaterialsRule 只校形状：索赔类型非空、清单至少一项且不重复。空清单不是「这一类
// 不要材料」——那一句没有任何消费方读得出来（差集为空与没有规则同形），要说也该是不登记这一行。
func NewMinimumMaterialsRule(
	claimKind ClaimKindReference,
	materials []MaterialRequirementReference,
) (MinimumMaterialsRule, error) {
	if !claimKind.valid() || len(materials) == 0 {
		return MinimumMaterialsRule{}, ErrInvalidMinimumMaterialsRule
	}
	seen := make(map[MaterialRequirementReference]struct{}, len(materials))
	for _, material := range materials {
		if !material.valid() {
			return MinimumMaterialsRule{}, ErrInvalidMinimumMaterialsRule
		}
		if _, duplicate := seen[material]; duplicate {
			return MinimumMaterialsRule{}, ErrInvalidMinimumMaterialsRule
		}
		seen[material] = struct{}{}
	}
	sorted := append([]MaterialRequirementReference(nil), materials...)
	sort.Slice(sorted, func(left, right int) bool {
		return sorted[left].String() < sorted[right].String()
	})
	return MinimumMaterialsRule{claimKind: claimKind, materials: sorted}, nil
}

func (rule MinimumMaterialsRule) ClaimKind() ClaimKindReference {
	return rule.claimKind
}

// Materials 按稳定顺序交回清单（副本）。
func (rule MinimumMaterialsRule) Materials() []MaterialRequirementReference {
	return append([]MaterialRequirementReference(nil), rule.materials...)
}

// CustomerServiceRuleVersion 是一个客户服务规则版本的正文：它挂在哪个商业对象上、责任方是谁、
// 适用范围是什么，以及三项规则内容——索赔期限、最低材料与赔付规则（ADR-0104）。另四项（追踪披露、
// 异常响应、客户更新、通知义务）不在首发，重启条件记在该 ADR 的 Consequences。
//
// **本类型刻意不带内部异常检测阈值、事实有效性与最终赔付金额。** CONTEXT 明写这三样「不得写成
// 客户可以直接覆盖的商业配置」——不建字段是唯一守得住的办法：留一个字段再靠约定不填，下一个人
// 看到的是一个可填的口子，而那时没有任何东西会拦他。赔付规则只说怎么算，算出来的金额与核定都在
// settlement-accounting（ClaimCompensationRule）。
type CustomerServiceRuleVersion struct {
	version       CommercialVersion
	applicability CustomerServiceRuleApplicability
	responsible   PartyID
	scope         CommercialScopeReference
	deadlines     map[claimDeadlineKey]ClaimDeadlineRule
	materials     map[ClaimKindReference]MinimumMaterialsRule
	compensations map[ClaimKindReference]ClaimCompensationRule
}

// NewCustomerServiceRuleVersion 在版本已生效且类别正确时形成一个规则版本。
//
// 类别必须是 CustomerServiceRuleObject。挂错类别的版本仍是一个合法的商业版本，入册与被解析
// 选中都不报错，只是解析按错的类别去找；那个错要到下游取不到规则依据时才显形，而那时它长得
// 像「这个客户没配规则」（ADR-0093 否决复用 AuthorizationRuleObject 时给的正是这条理由）。
//
// 三项正文合起来至少一行（ADR-0104 Decision 三）：一版客户服务规则存在的全部理由就是承载差异，
// 「对三项都无客户差异」不是一版规则，是不登记；允许显式空会造出「登记了但什么都没说」与
// 「没登记」两种在消费侧同形的空。每一种期限在同一索赔类型上、每一种索赔类型的材料与赔付都至多一行——两行就答不出该按哪条。
func NewCustomerServiceRuleVersion(
	version CommercialVersion,
	applicability CustomerServiceRuleApplicability,
	responsible PartyID,
	scope CommercialScopeReference,
	deadlines []ClaimDeadlineRule,
	materials []MinimumMaterialsRule,
	compensations ...ClaimCompensationRule,
) (CustomerServiceRuleVersion, error) {
	if version.kind != CustomerServiceRuleObject ||
		version.status != CommercialVersionEffective ||
		!applicability.valid() || !responsible.valid() || !scope.valid() {
		return CustomerServiceRuleVersion{}, ErrInvalidCustomerServiceRuleVersion
	}

	filed, err := filedCustomerServiceRuleItems(deadlines, materials, compensations)
	if err != nil {
		return CustomerServiceRuleVersion{}, err
	}

	return CustomerServiceRuleVersion{
		version:       version,
		applicability: applicability,
		responsible:   responsible,
		scope:         scope,
		deadlines:     filed.deadlines,
		materials:     filed.materials,
		compensations: filed.compensations,
	}, nil
}

// customerServiceRuleItems 是按键归档后的三项正文。
type customerServiceRuleItems struct {
	deadlines     map[claimDeadlineKey]ClaimDeadlineRule
	materials     map[ClaimKindReference]MinimumMaterialsRule
	compensations map[ClaimKindReference]ClaimCompensationRule
}

// filedCustomerServiceRuleItems 是三项正文的跨行门：合起来至少一行、每一行立得住、每一种期限在同一索赔类型上与每一种
// 索赔类型的材料、赔付都至多一行。抽成一处而不留在 NewCustomerServiceRuleVersion 里，是因为同一条规则要在两个时刻答——发布时形成
// 版本，与发布之前预览 / 录入把正文折成规范化文档时（CustomerServiceRuleBody）；两处各写一份，改一处漂另一处
// 无人报（判据同 filedPreAcceptanceControlItems）。错误值与判定顺序与抽出前一字不变。
func filedCustomerServiceRuleItems(
	deadlines []ClaimDeadlineRule,
	materials []MinimumMaterialsRule,
	compensations []ClaimCompensationRule,
) (customerServiceRuleItems, error) {
	none := customerServiceRuleItems{}
	if len(deadlines)+len(materials)+len(compensations) == 0 {
		return none, ErrInvalidCustomerServiceRuleVersion
	}

	filedDeadlines := make(map[claimDeadlineKey]ClaimDeadlineRule, len(deadlines))
	for _, deadline := range deadlines {
		if !deadline.valid() {
			return none, ErrInvalidClaimDeadlineRule
		}
		key := claimDeadlineKey{kind: deadline.kind, claimKind: deadline.claimKind}
		if _, duplicate := filedDeadlines[key]; duplicate {
			return none, ErrDuplicateCustomerServiceRuleItem
		}
		filedDeadlines[key] = deadline
	}

	filedMaterials := make(map[ClaimKindReference]MinimumMaterialsRule, len(materials))
	for _, rule := range materials {
		if !rule.claimKind.valid() || len(rule.materials) == 0 {
			return none, ErrInvalidMinimumMaterialsRule
		}
		if _, duplicate := filedMaterials[rule.claimKind]; duplicate {
			return none, ErrDuplicateCustomerServiceRuleItem
		}
		filedMaterials[rule.claimKind] = rule
	}
	filedCompensations, err := filedClaimCompensations(compensations)
	if err != nil {
		return none, err
	}
	return customerServiceRuleItems{
		deadlines: filedDeadlines, materials: filedMaterials, compensations: filedCompensations,
	}, nil
}

func (rule CustomerServiceRuleVersion) Version() CommercialVersion {
	return rule.version
}

func (rule CustomerServiceRuleVersion) Applicability() CustomerServiceRuleApplicability {
	return rule.applicability
}

// ResponsibleParty 是本规则版本的责任方。CONTEXT 把它与适用范围、有效期间并列为必需项：
// 没有责任方的服务承诺在异常响应时答不出该找谁。
func (rule CustomerServiceRuleVersion) ResponsibleParty() PartyID {
	return rule.responsible
}

func (rule CustomerServiceRuleVersion) Scope() CommercialScopeReference {
	return rule.scope
}

// ClaimDeadline 交回某一种期限管全部索赔类型的那一行。found=false 是「这一版对该种期限无客户差异」，不是零值期限。
func (rule CustomerServiceRuleVersion) ClaimDeadline(kind ClaimDeadlineKind) (ClaimDeadlineRule, bool) {
	deadline, found := rule.deadlines[claimDeadlineKey{kind: kind}]
	return deadline, found
}

// FirstClaimDeadlineNaming 交回点名这一种索赔类型的首次索赔期限行。没有点名它的行答 false，不退回管全部类型的那一行：
// 两层正文（合同版与继承的产品版）拼在一起时，先后要由拼的那一侧定。
func (rule CustomerServiceRuleVersion) FirstClaimDeadlineNaming(claimKind ClaimKindReference) (ClaimDeadlineRule, bool) {
	if !claimKind.valid() {
		return ClaimDeadlineRule{}, false
	}
	deadline, found := rule.deadlines[claimDeadlineKey{kind: FirstClaimDeadline, claimKind: claimKind}]
	return deadline, found
}

// ClaimDeadlines 按种类、再按索赔类型的顺序交回全部期限规则（副本），管全部类型的那一行排在同种类最前。
func (rule CustomerServiceRuleVersion) ClaimDeadlines() []ClaimDeadlineRule {
	return sortedClaimDeadlines(rule.deadlines)
}

// sortedClaimDeadlines 把按键归档的期限规则按键的顺序展开。规则版本的读口与规范化文档都按这一序写出：
// 键就是这张表唯一的自然序——两处各排一次就是同一条序的两份写法。
func sortedClaimDeadlines(filed map[claimDeadlineKey]ClaimDeadlineRule) []ClaimDeadlineRule {
	deadlines := make([]ClaimDeadlineRule, 0, len(filed))
	for _, deadline := range filed {
		deadlines = append(deadlines, deadline)
	}
	sort.Slice(deadlines, func(left, right int) bool {
		if deadlines[left].kind != deadlines[right].kind {
			return deadlines[left].kind < deadlines[right].kind
		}
		return deadlines[left].claimKind.String() < deadlines[right].claimKind.String()
	})
	return deadlines
}

// MinimumMaterialsFor 交回某一索赔类型的最低材料规则。found=false 是「这一版对该类型无客户差异」。
func (rule CustomerServiceRuleVersion) MinimumMaterialsFor(claimKind ClaimKindReference) (MinimumMaterialsRule, bool) {
	materials, found := rule.materials[claimKind]
	return materials, found
}

// MinimumMaterials 按索赔类型的稳定顺序交回全部材料规则（副本）。
func (rule CustomerServiceRuleVersion) MinimumMaterials() []MinimumMaterialsRule {
	return sortedMinimumMaterials(rule.materials)
}

// sortedMinimumMaterials 把按索赔类型归档的材料规则按类型引用串的顺序展开，理由同 sortedClaimDeadlines。
func sortedMinimumMaterials(filed map[ClaimKindReference]MinimumMaterialsRule) []MinimumMaterialsRule {
	rules := make([]MinimumMaterialsRule, 0, len(filed))
	for _, materials := range filed {
		rules = append(rules, materials)
	}
	sort.Slice(rules, func(left, right int) bool {
		return rules[left].claimKind.String() < rules[right].claimKind.String()
	})
	return rules
}
