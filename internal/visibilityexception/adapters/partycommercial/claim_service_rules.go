// Package partycommercial 是 visibility-exception 对 party-commercial 的消费侧适配器
// （ADR-0025：只有本包可以同时导入两个上下文；适配器只翻译不判断，翻译必须是全函数）。
//
// 首发只翻译一条缝：索赔资格规则里的三种索赔期限与最低材料，从 PC 的客户服务规则正文
// （ADR-0104）读回来。VE 的期限硬句要五样一体——适用规则版本、起算事件、业务时区或日历、截止
// 时间、适用范围——其中前三样、天数与范围是**规则**，PC 交；截止时间是 VE 拿起算时刻与规则**派生**
// 出来的事实，PC 不交（PC 类型注释「截止时刻本身不在这里算」），由编排折。日历在这里折成时区：自然日
// 日历的写法归 PC 定（BusinessCalendarReference.NaturalDaysZone），编排不该去拆那串。折不出时区的
// （早先发布的规则里手写的词）照实交空，编排停在「算不出」；这里若凑一个时区，「算不出」就会变成
// 一次有依据的超期拒赔。
//
// 这几维按哪一版规则读，由目标包裹所属委托**接受时固定的商业解析回指**决定（ADR-0136 决定一 / 二）：
// 缝跨两个提供方——目标包裹 → 回指归 parcel-shipment（按租户 + 包裹身份答），回指 → 闭包 → 已采用
// 的客户服务规则版本归 party-commercial（按租户 + 回指答）。本包不自己解析商业依据、不登键、不持
// 合同维、不在任何一处拿系统时间或默认范围顶一个键：选用时点就是那次接受的商业选择锚点，已固定在
// 闭包里，接受后规则发了新版本也不改口（PC CONTEXT「委托被接受时固定其适用的…」）。实例半边落在
// parcel-shipment 既有的解析键登记面——那一行的必需依据要含客户服务规则与客户合同两类（ADR-0136
// 决定三 / 四），VE 侧没有键登记面。形照 transport-fulfillment 的交付条件适配器（同为两个提供方的
// 消费侧适配器）。
package partycommercial

import (
	"context"
	"errors"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

var (
	// ErrUntranslatableAnswer 表示某一侧交出了本适配器词汇表之外的内容——提供方阶段契约被打破（PS 答在场
	// 却没有回指、PC 交回别的租户或别的回指的闭包、闭包在客户服务规则那一格采用了别的类别冒名）或 PC 引用
	// 译不进 VE 的构造门。它是编程或配置错误，不是业务答案；哨兵与本仓其余跨上下文适配器同名同义。
	ErrUntranslatableAnswer = errors.New("visibility exception partycommercial adapter: untranslatable answer")
	// ErrCommercialClosureAbsent 表示回指所指的闭包在 party-commercial 不在场。对一份已接受委托的回指，这是
	// 提供方缺数据，不是「没登规则」（ADR-0136 决定二；判据同 ADR-0133 决定二「闭包不在场 → error」）——折成
	// 未登记会把租户支去登一份与缺口无关的东西。
	ErrCommercialClosureAbsent = errors.New("visibility exception partycommercial adapter: no commercial closure is held for the acceptance-time resolution reference")
	// ErrCustomerContractNotAdopted 表示闭包在场却未采用客户合同版本。PC CONTEXT「委托被接受时固定其适用的…
	// 客户合同版本」说它恒在，缺了是接受流的装配缺陷（ADR-0136 决定三；判据同 ADR-0133 决定二、ADR-0062
	// 决定三）。
	ErrCustomerContractNotAdopted = errors.New("visibility exception partycommercial adapter: the commercial closure did not adopt a customer contract version")
	// ErrNilDependency 是构造门对缺件的唯一答复；哪一口缺在包装信息里点名。它必须是构造期的错误而不是运行期
	// 的 panic：装配方按 errors.Is 认出「这是装配漏了」而不是「提供方坏了」，两者的恢复动作不同（ADR-0079 决定八）。
	// 形照 settlementaccounting / parcelshipment 应用层同名哨兵。
	ErrNilDependency = errors.New("visibility exception partycommercial adapter: claim service rules dependency is nil")
)

// CommercialResolutionReferenceSource 是本适配器向 parcel-shipment 取商业解析回指的窄口（ADR-0136 决定四）。
// 签名照 PS ports.CommercialResolutionReferenceView.LoadCommercialResolutionReference；真实装配交给 PS 的
// adapters/postgres.ShipmentRequests（它兼实现那个读口）。这里只声明读的这一个方法、只 import PS 的 domain，
// 不 import 它的 application / ports——判据同 TF 交付条件适配器的同名窄口。接口留在本包不进 VE ports：签名
// 引用提供方类型（ADR-0025）。
type CommercialResolutionReferenceSource interface {
	LoadCommercialResolutionReference(
		ctx context.Context,
		tenant psdomain.TenantID,
		parcel psdomain.DeclaredParcelID,
	) (psdomain.CommercialResolutionID, bool, error)
}

// ClaimServiceRulesDeps 收拢五个协作方。Rules 是 VE 自己的册（合同责任范围 + 申请人授权目录，
// adapters/postgres 的两个形状任一），本适配器在它的答案上叠三种期限与最低材料；References 是 parcel-shipment 的回指读口，
// Closures 是 party-commercial 的闭包读口，Contents 是 party-commercial 的正文点读口（ADR-0104 决定四），
// Layers 是 party-commercial 的层次读口（ADR-0176 决定二、ADR-0268 决定一，闭包采纳合同版时用）——
// 提供方那几只全是只读半边，本包不持任何写口（判据同 PC ports.CommercialResolutionView 头注）。
type ClaimServiceRulesDeps struct {
	Rules      veports.EligibilityRuleView
	References CommercialResolutionReferenceSource
	Closures   pcports.CommercialResolutionView
	Contents   pcports.CustomerServiceRuleContentView
	Layers     pcports.CustomerServiceRuleLayerView
}

// ClaimServiceRules 实现 veports.EligibilityRuleView：先让 VE 自己的册作答，声明在场时再把首次
// 索赔、资料补充、结论复核三种期限与最低材料换成从 PC 客户服务规则正文翻译来的答案。
//
// 装饰而不是重写：另三维（合同责任范围承不承担该类型、申请人授权目录、声明版本）是 VE 自己的
// 判断参数（ADR-0104 Decision 一），本包一个字不碰；「声明不在场」（第二个返回值为 false）也原样
// 交回——连「这个类型在不在保」都无从谈起时，这几维没有可挂的地方。
//
// 各维自己的 Registered 按「PC 那一项有没有行」答（票 03「裁决」）：一版规则可以只登期限不登
// 材料，版本壳在场不等于每一维都登记；缺哪一项去 PC 补哪一项。
type ClaimServiceRules struct {
	rules      veports.EligibilityRuleView
	references CommercialResolutionReferenceSource
	closures   pcports.CommercialResolutionView
	contents   pcports.CustomerServiceRuleContentView
	layers     pcports.CustomerServiceRuleLayerView
}

// NewClaimServiceRules 装配。协作方一个都不许缺（ADR-0079 决定八：nil 半边在装配期拒）：本适配器
// 一旦装上就是要真去问两个提供方的，缺一半而静默答未登记会让一次装配疏漏与租户没登记长得一样；
// 「答不出」在读口上会长成 error，日后有人会把它读成提供方坏了。缺件一律包 ErrNilDependency，哪一口缺
// 在文本里点名。
func NewClaimServiceRules(deps ClaimServiceRulesDeps) (*ClaimServiceRules, error) {
	if deps.Rules == nil {
		return nil, fmt.Errorf("%w: own eligibility rule view", ErrNilDependency)
	}
	if deps.References == nil {
		return nil, fmt.Errorf("%w: commercial resolution reference source", ErrNilDependency)
	}
	if deps.Closures == nil {
		return nil, fmt.Errorf("%w: commercial resolution view", ErrNilDependency)
	}
	if deps.Contents == nil {
		return nil, fmt.Errorf("%w: customer service rule content view", ErrNilDependency)
	}
	if deps.Layers == nil {
		return nil, fmt.Errorf("%w: customer service rule layer view", ErrNilDependency)
	}
	return &ClaimServiceRules{
		rules:      deps.Rules,
		references: deps.References,
		closures:   deps.Closures,
		contents:   deps.Contents,
		layers:     deps.Layers,
	}, nil
}

var _ veports.EligibilityRuleView = (*ClaimServiceRules)(nil)

// RulesForClaim 取适用于一项索赔的资格规则。第二个返回值与 error 的语义随端口：false 只有
// 「合同的索赔资格声明不在场」一个意思，依赖调不通作为错误返回。
func (adapter *ClaimServiceRules) RulesForClaim(
	ctx context.Context,
	query veports.EligibilityQuery,
) (veports.EligibilityRules, bool, error) {
	rules, declared, err := adapter.rules.RulesForClaim(ctx, query)
	if err != nil || !declared {
		return rules, declared, err
	}
	dimensions, err := adapter.serviceRuleDimensions(ctx, query)
	if err != nil {
		return veports.EligibilityRules{}, false, err
	}
	rules.FilingDeadline = dimensions.filing
	rules.Supplement = dimensions.supplement
	rules.Review = dimensions.review
	rules.Materials = dimensions.materials
	return rules, true, nil
}

// serviceRuleDimensions 是从客户服务规则正文翻来的那几维。零值即各维都未登记。
type serviceRuleDimensions struct {
	filing     veports.ClaimDeadlineRule
	supplement veports.ClaimDeadlineRule
	review     veports.ClaimDeadlineRule
	materials  veports.MinimumMaterialsRule
}

// serviceRuleDimensions 分三段（ADR-0136 决定二）：目标包裹 → 回指（parcel-shipment）→ 闭包与已采用的客户
// 服务规则版本（party-commercial）→ 读正文并翻译。结果代数按恢复动作分格（ADR-0029），逐格写在各段上；这一层
// 只剩第三段那一格：规则版本在场而正文未登（found=false）→ 各维未登记，恢复动作是去 PC 登正文（票 03 原格）。
//
// 第三段按闭包采纳的那一版分两条路，分法与 PC 闭包分层同一（壳上指名客户合同的归合同层）：合同版经层次读口
// 一次取回合同版与随闭包固定的继承底座两份正文、按行拼（ADR-0176 决定二、ADR-0268 决定一）；其余照旧单版
// 点读。按正文分会让壳空而正文挂合同的那一版在这里走合同层、在闭包里却是产品层，同一版两种归法。
func (adapter *ClaimServiceRules) serviceRuleDimensions(
	ctx context.Context,
	query veports.EligibilityQuery,
) (serviceRuleDimensions, error) {
	var unregistered serviceRuleDimensions

	tenant, resolution, present, err := adapter.acceptanceTimeResolution(ctx, query)
	if err != nil || !present {
		return unregistered, err
	}
	adoption, adopted, err := adapter.adoptedRuleVersion(ctx, tenant, resolution)
	if err != nil || !adopted {
		return unregistered, err
	}
	if _, contractTier := adoption.rule.ReferenceTo(pcdomain.CustomerContractObject); contractTier {
		return adapter.contractTierDimensions(ctx, tenant, adoption, query)
	}

	rule, found, err := adapter.contents.LoadCustomerServiceRule(ctx, tenant, adoption.rule)
	if err != nil {
		return unregistered, fmt.Errorf("load customer service rule: %w", err)
	}
	if !found {
		return unregistered, nil
	}
	if err := tiedToAdoptedContract(rule, adoption.contract); err != nil {
		return unregistered, err
	}
	return translateRule(rule, nil, query)
}

// contractTierDimensions 是闭包采纳合同版时的第三段（ADR-0176 决定二）：把第二段取回的那份闭包整份交给层次读口取两层。
// 底座由 PC 定，本包不挑：闭包上固定了底座就读那一版（ADR-0268 决定一），没有那一格的旧快照由 PC 按闭包锚点现选
// （决定三）——哪一路都只有 PC 分得清，本包只拿它交回的答案。
//
// 合同版正文未登 → 各维未登记，与单版点读「正文未登」同格，不整版拿底座顶：合同版里可能收紧的条款没登上来，拿产品
// 标准代答会把一次漏登变成一次放宽。两层正文各过一道合同点核（tiedToAdoptedContract）。
func (adapter *ClaimServiceRules) contractTierDimensions(
	ctx context.Context,
	tenant pcdomain.TenantID,
	adoption adoptedRule,
	query veports.EligibilityQuery,
) (serviceRuleDimensions, error) {
	var unregistered serviceRuleDimensions

	layers, err := adapter.layers.LoadCustomerServiceRuleLayers(ctx, tenant, adoption.closure)
	if err != nil {
		return unregistered, fmt.Errorf("load customer service rule layers: %w", err)
	}
	if !layers.HasContractTier {
		return unregistered, nil
	}
	if err := tiedToAdoptedContract(layers.ContractTier, adoption.contract); err != nil {
		return unregistered, err
	}
	base, err := productBase(layers, adoption.contract)
	if err != nil {
		return unregistered, err
	}
	return translateRule(layers.ContractTier, base, query)
}

// productBase 把层次读口的底座各格分派成「可继承的那份正文」或 error，不留兜底（ADR-0025）：
//
//   - `唯一解析`且正文在场 → 底座；正文未登 → 没有底座，合同版没写的行未登记（恢复动作是去 PC 登底座正文）。
//   - `无适用依据` → 没有底座，合同版没写的行未登记。两种来路恢复动作不同：
//   - 闭包上固定了没有：合同版没写的行如实未登记，已接受委托无恢复动作——接受时就没有继承物，事后登的产品版
//     不回及它。
//   - 旧快照现选那一路：恢复动作是登一版产品版。
//   - `适用冲突` → ErrUntranslatableAnswer，与闭包对客户服务规则答`适用冲突`同一格（票 04 判断项 Q5）：恢复动作都是
//     运营更正登记，折成未登记会把租户支去补一份不缺的东西。
//   - `解析未决` → error：今天只由权威读不到造成，是依赖调不通。
//
// 底座随接受时的闭包固定（ADR-0268 决定一）：固定了一版答`唯一解析`、固定了没有答`无适用依据`，此后底座被截止、
// 退役或有效性更正都不改口；`适用冲突`与`解析未决`在新快照上走不到——多候选在接受时就挡了——只留给没有底座一格、
// 由 PC 现选的旧快照（决定三，只在演示库与测试夹具里）。与第二段「读一份已固定的闭包没有`适用冲突`」不相抵：那一格说
// 的是闭包本身，这里是旧快照的底座在读时现选。合同版有没有写全两行都先走这一道：底座坏了是登记坏了，不因这一次恰好
// 用不上就不报。
func productBase(
	layers pcports.CustomerServiceRuleLayers,
	contract pcdomain.CommercialObjectID,
) (*pcdomain.CustomerServiceRuleVersion, error) {
	switch layers.ProductBaseOutcome {
	case pcdomain.UniquelyResolved:
		if !layers.HasProductBase {
			return nil, nil
		}
		if err := tiedToAdoptedContract(layers.ProductBase, contract); err != nil {
			return nil, err
		}
		base := layers.ProductBase
		return &base, nil
	case pcdomain.NoApplicableBasis:
		return nil, nil
	case pcdomain.ApplicabilityConflict:
		return nil, fmt.Errorf("%w: the product base of %q is an applicability conflict",
			ErrUntranslatableAnswer, layers.ContractTier.Version().ObjectID())
	case pcdomain.ResolutionPending:
		return nil, fmt.Errorf("load customer service rule layers: the product base of %q is pending",
			layers.ContractTier.Version().ObjectID())
	default:
		return nil, fmt.Errorf("%w: the product base answered outcome %q",
			ErrUntranslatableAnswer, layers.ProductBaseOutcome)
	}
}

// tiedToAdoptedContract 是 ADR-0176 决定四那道点核，比较对象照 ADR-0268 决定二：正文挂客户合同时，挂的必须是同一份
// 闭包采用的那份客户合同；挂产品的正文不核（产品那一半由闭包解析保证：采用的成员与固定的底座都受声明产品收窄与指名
// 引用核对）。合同版、底座与产品层那一版一律过它——哪一层的正文挂了别的合同，拼进来就是把别户的条款套给这一户。
//
// 比的是闭包采用的客户合同，不是 EligibilityQuery.Contract：后者是 VE 的合同责任范围引用，与 PC 合同对象不是一套词，
// ADR-0136 越权风险点 5 也写明两者不核一致；拿查询携带的那一格去核，是把核对对象换成调用方可控的值。壳 ↔ 正文那一道
// 归点读口里的 ConsistentCustomerServiceRuleApplicability，与这一道分属两层。
func tiedToAdoptedContract(rule pcdomain.CustomerServiceRuleVersion, contract pcdomain.CommercialObjectID) error {
	tied, ok := rule.Applicability().CustomerContract()
	if !ok || tied == contract {
		return nil
	}
	return fmt.Errorf("%w: customer service rule %q is tied to contract %q, the closure adopted contract %q",
		ErrUntranslatableAnswer, rule.Version().ObjectID(), tied, contract)
}

// acceptanceTimeResolution 是第一段：把索赔项的目标范围引用原样作声明包裹身份问 parcel-shipment，交回译成
// PC 词的租户与回指。本包不猜目标范围引用是不是包裹（ADR-0136 决定二；判据同 TF 交付条件适配器对载运对象
// 的处置）：PS 答「没有」就是没有——目标不属任何已接受委托的成员集合，含目标是明确服务责任范围、集运单元、
// 不可见对象——各维据以答未登记，与本票之前「键来源未配置」那一行同一可观察行为（ADR-0136 越权风险点 1
// 把「明确服务范围的索赔项按什么选规则」留给 VE owner，本包不替它开第二条路）。PS 答 error 原样上抛；答
// 在场却没有回指是读口违约，不是任一格业务答案。
//
// 租户与包裹身份在两个上下文里是同一串字面（约定同 TF 交付条件适配器）；回指按 ADR-0027 的回指入口重建成
// PC 的解析标识，不拆不拼（两段式串只许 PC 一处拼，ADR-0080 决定七）。
func (adapter *ClaimServiceRules) acceptanceTimeResolution(
	ctx context.Context,
	query veports.EligibilityQuery,
) (pcdomain.TenantID, pcdomain.ResolutionID, bool, error) {
	var noTenant pcdomain.TenantID
	var noResolution pcdomain.ResolutionID

	psTenant, err := psdomain.NewTenantID(query.Tenant.String())
	if err != nil {
		return noTenant, noResolution, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	parcel, err := psdomain.NewDeclaredParcelID(query.Target.String())
	if err != nil {
		return noTenant, noResolution, false, fmt.Errorf("%w: claim target: %v", ErrUntranslatableAnswer, err)
	}
	reference, present, err := adapter.references.LoadCommercialResolutionReference(ctx, psTenant, parcel)
	if err != nil {
		return noTenant, noResolution, false, fmt.Errorf("load commercial resolution reference: %w", err)
	}
	if !present {
		return noTenant, noResolution, false, nil
	}
	if reference.String() == "" {
		return noTenant, noResolution, false, fmt.Errorf(
			"%w: parcel shipment answered present with an empty resolution reference", ErrUntranslatableAnswer)
	}

	tenant, err := pcdomain.NewTenantID(query.Tenant.String())
	if err != nil {
		return noTenant, noResolution, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	resolution, err := pcdomain.NewResolutionID(reference.String())
	if err != nil {
		return noTenant, noResolution, false, fmt.Errorf("%w: resolution reference: %v", ErrUntranslatableAnswer, err)
	}
	return tenant, resolution, true, nil
}

// adoptedRuleVersion 是第二段：按（租户，回指）取接受时固定的闭包，再取它已采用的客户服务规则版本。逐格
// 分派不留兜底（ADR-0025），每格的恢复动作不同（ADR-0029）：
//
//   - 闭包不在场 → ErrCommercialClosureAbsent：对一份已接受委托的回指是提供方缺数据，不折成未登记。
//   - 闭包在场却未采用客户合同版本 → ErrCustomerContractNotAdopted（ADR-0136 决定三）。
//   - 闭包在场、合同也采用了，却未采用客户服务规则版本 → 各维未登记。这是「没登」的一种，但缺的不是规则
//     正文：租户没在 parcel-shipment 的解析键登记面把客户服务规则列进必需依据，接受时闭包就没有这一成员；
//     恢复动作是**去 PS 解析键登记面把它列进必需依据**，与第三段「正文未登」同格不同因，所以分开写。已接受
//     的委托不会因此追溯取得规则版本——接受时没固定的，就是那次接受没有采用的依据，本包不替它补
//     （PC CONTEXT「不能以缺失代替判断」同一立场）。
//   - 闭包属别的租户或别的回指、结局不是唯一已解析、客户服务规则那一格采用的版本不是这一类或不属这一租户
//     → ErrUntranslatableAnswer：提供方阶段契约被打破，不是任一格业务答案。租户是身份不是过滤器
//     （ADR-0003），这里不纠正、不沉默，报出去。
//
// 读一份已固定的闭包没有`适用冲突` / `解析未决` / `输入未受理`可答（ADR-0136 决定二）：那几格属第一阶段
// 解析，本包不再走它。
func (adapter *ClaimServiceRules) adoptedRuleVersion(
	ctx context.Context,
	tenant pcdomain.TenantID,
	resolution pcdomain.ResolutionID,
) (adoptedRule, bool, error) {
	var none adoptedRule

	closure, found, err := adapter.closures.LoadResolution(ctx, tenant, resolution)
	if err != nil {
		return none, false, fmt.Errorf("load commercial resolution: %w", err)
	}
	if !found {
		return none, false, fmt.Errorf("%w: tenant %q resolution %q", ErrCommercialClosureAbsent, tenant, resolution)
	}
	if closure.Outcome() != pcdomain.UniquelyResolved {
		return none, false, fmt.Errorf(
			"%w: the held closure for %q has outcome %q", ErrUntranslatableAnswer, resolution, closure.Outcome())
	}
	if closure.ResolutionKey().TenantID != tenant || closure.ResolutionID() != resolution {
		return none, false, fmt.Errorf(
			"%w: party commercial answered closure %q of tenant %q for tenant %q resolution %q",
			ErrUntranslatableAnswer, closure.ResolutionID(), closure.ResolutionKey().TenantID, tenant, resolution)
	}
	contract, ok := closure.AdoptedFor(pcdomain.CustomerContractObject)
	if !ok {
		return none, false, fmt.Errorf("%w: resolution %q", ErrCustomerContractNotAdopted, resolution)
	}
	adopted, ok := closure.AdoptedFor(pcdomain.CustomerServiceRuleObject)
	if !ok {
		return none, false, nil
	}
	version := adopted.Version()
	if version.Kind() != pcdomain.CustomerServiceRuleObject || version.Tenant() != tenant {
		return none, false, fmt.Errorf(
			"%w: the closure adopted %q %q of tenant %q in the customer service rule slot",
			ErrUntranslatableAnswer, version.Kind(), version.ObjectID(), version.Tenant())
	}
	return adoptedRule{rule: version, contract: contract.Version().ObjectID(), closure: closure}, true, nil
}

// adoptedRule 是第二段交给第三段的东西：闭包采用的那一版规则、同一份闭包采用的客户合同（合同点核比它），以及闭包
// 本身（层次读口按它读固定的底座，旧快照则按它的锚点与键上声明的服务产品现选）。
type adoptedRule struct {
	rule     pcdomain.CommercialVersion
	contract pcdomain.CommercialObjectID
	closure  pcdomain.CommercialClosure
}

// translateRule 把一版正文翻成 VE 的那几维；base 非 nil 时它是合同版的产品底座，合同版无行的那一维取底座那一行
// （ADR-0176 决定二），两层皆无照答未登记。各维按取到的那一行答 Registered，RuleVersion 冻**那一行所在版本**的
// 三段引用（租户 / 对象 / 版本号，ADR-0104 Decision 五），不冻正文——继承来的一维冻底座，事后才查得到它出自哪一版。
// Scope 取索赔自己固定的目标范围。截止时刻不在这里算，理由见包注释。
//
// 只有「有行 / 无行」两格：无行即继承，没有显式空行可表达删减（ADR-0176 决定三）。
func translateRule(
	rule pcdomain.CustomerServiceRuleVersion,
	base *pcdomain.CustomerServiceRuleVersion,
	query veports.EligibilityQuery,
) (serviceRuleDimensions, error) {
	claimKind, err := pcdomain.NewClaimKindReference(query.Kind.String())
	if err != nil {
		return serviceRuleDimensions{}, fmt.Errorf("%w: claim kind reference: %v", ErrUntranslatableAnswer, err)
	}
	dimensions := serviceRuleDimensions{
		filing:     translateDeadline(query, firstClaimDeadline(rule, base, claimKind)),
		supplement: translateDeadline(query, generalDeadline(rule, base, pcdomain.MaterialSupplementDeadline)),
		review:     translateDeadline(query, generalDeadline(rule, base, pcdomain.ConclusionReviewDeadline)),
	}
	if row, from, registered := minimumMaterialsFor(rule, base, claimKind); registered {
		required, err := requiredMaterials(row)
		if err != nil {
			return serviceRuleDimensions{}, err
		}
		dimensions.materials = veports.MinimumMaterialsRule{
			Registered:  true,
			RuleVersion: ruleVersionReference(from),
			Required:    required,
		}
	}
	return dimensions, nil
}

// deadlineRow 是两层拼出来的一行期限，连同它出自哪一版；found 为假即两层都没有这一行。
type deadlineRow struct {
	row   pcdomain.ClaimDeadlineRule
	from  pcdomain.CommercialVersion
	found bool
}

// translateDeadline 把一行期限翻成 VE 的规则，没有这一行的答未登记。
func translateDeadline(query veports.EligibilityQuery, deadline deadlineRow) veports.ClaimDeadlineRule {
	if !deadline.found {
		return veports.ClaimDeadlineRule{}
	}
	zone, _ := deadline.row.Calendar().NaturalDaysZone()
	return veports.ClaimDeadlineRule{
		Registered:  true,
		RuleVersion: ruleVersionReference(deadline.from),
		StartEvent:  deadline.row.StartEvent().String(),
		Days:        deadline.row.DurationDays(),
		Calendar:    deadline.row.Calendar().String(),
		Zone:        zone,
		Scope:       query.Target.String(),
	}
}

// firstClaimDeadline 取适用于这种索赔类型的首次索赔期限。行的键是「种类 + 索赔类型」，两层按行拼（合同版没写的行取底座那一行），
// 所以先在拼好的正文里找点名这种类型的，合同版在前、底座在后；都没有点名，才取管全部类型的那一行，同一先后。合同版只改了管全部
// 类型的那一行时，底座给丢件单列的那一行照样管用：合同版没说丢件。
func firstClaimDeadline(
	rule pcdomain.CustomerServiceRuleVersion,
	base *pcdomain.CustomerServiceRuleVersion,
	claimKind pcdomain.ClaimKindReference,
) deadlineRow {
	if row, registered := rule.FirstClaimDeadlineNaming(claimKind); registered {
		return deadlineRow{row: row, from: rule.Version(), found: true}
	}
	if base != nil {
		if row, registered := base.FirstClaimDeadlineNaming(claimKind); registered {
			return deadlineRow{row: row, from: base.Version(), found: true}
		}
	}
	return generalDeadline(rule, base, pcdomain.FirstClaimDeadline)
}

// generalDeadline 取一种期限管全部索赔类型的那一行，合同版在前、底座在后。
func generalDeadline(
	rule pcdomain.CustomerServiceRuleVersion,
	base *pcdomain.CustomerServiceRuleVersion,
	kind pcdomain.ClaimDeadlineKind,
) deadlineRow {
	if row, registered := rule.ClaimDeadline(kind); registered {
		return deadlineRow{row: row, from: rule.Version(), found: true}
	}
	if base != nil {
		if row, registered := base.ClaimDeadline(kind); registered {
			return deadlineRow{row: row, from: base.Version(), found: true}
		}
	}
	return deadlineRow{}
}

func minimumMaterialsFor(
	rule pcdomain.CustomerServiceRuleVersion,
	base *pcdomain.CustomerServiceRuleVersion,
	claimKind pcdomain.ClaimKindReference,
) (pcdomain.MinimumMaterialsRule, pcdomain.CommercialVersion, bool) {
	if row, registered := rule.MinimumMaterialsFor(claimKind); registered {
		return row, rule.Version(), true
	}
	if base != nil {
		if row, registered := base.MinimumMaterialsFor(claimKind); registered {
			return row, base.Version(), true
		}
	}
	return pcdomain.MinimumMaterialsRule{}, pcdomain.CommercialVersion{}, false
}

// requiredMaterials 逐条把 PC 的材料条目引用译进 VE 的构造门。PC 只校非空，VE 也只校非空，译不进
// 只可能是构造门此后收紧了——那要人来看，不能悄悄少一条：差集因此永远缺那一件。
func requiredMaterials(row pcdomain.MinimumMaterialsRule) ([]vedomain.MaterialRequirementReference, error) {
	source := row.Materials()
	required := make([]vedomain.MaterialRequirementReference, 0, len(source))
	for _, material := range source {
		translated, err := vedomain.NewMaterialRequirementReference(material.String())
		if err != nil {
			return nil, fmt.Errorf("%w: material requirement reference: %v", ErrUntranslatableAnswer, err)
		}
		required = append(required, translated)
	}
	return required, nil
}

func ruleVersionReference(version pcdomain.CommercialVersion) string {
	return version.Tenant().String() + "/" + version.ObjectID().String() + "/" + version.Version().String()
}
