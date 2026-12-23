// Package ports 声明 party-commercial 自有的语义边界。PostgreSQL 适配器在
// adapters/postgres：发布登记册、已固定解析库与授权治理册。
package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// CommercialAuthorityView 取一个范围下的当前权威商业视图。
//
// 按范围取而不是按对象取，是因为解析要回答的是「这个范围里有几个适用候选」。逐对象取
// 看不见新增的同范围候选，而那恰恰是提交前失效要抓的东西——已采用对象自身一字未动，
// 解析却已经不再唯一。
//
// 租户是显式入参，不从 context 里补：按 ADR-0003 运营集团租户是最高数据隔离边界，跨越
// 它必须在签名上看得见。
type CommercialAuthorityView interface {
	LoadScope(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.CommercialScopeReference,
	) (*domain.CommercialRegistry, error)
}

// AsOfPolicyDeclaration 取某个接单规则包为各类下游判断声明的时点锚。
//
// 它与 CommercialAuthorityView 分开，因为两阶段机制的全部意义就在这个分界上：第一阶段用独立
// 于候选规则包的选择锚点选出规则包，第二阶段才由已选出的那个包声明各判断的 `asOf`。合成一个
// 端口，规则包就有机会参与决定它自己被选中的时间。
//
// 租户是显式入参：时点政策按租户登记为 `PAR-COM-14`，而按 ADR-0003 跨租户必须在签名上看得见。
//
// 没有租户时它必然交回空声明，编排据以停在`未配置`。这正是首发唯一走得到的真实分支——那组政策
// 属实例半边，本上下文不内置任何默认，尤其不拿系统当前时间顶替。
type AsOfPolicyDeclaration interface {
	LoadAsOfPolicies(
		ctx context.Context,
		tenant domain.TenantID,
		rulePackage domain.CommercialVersion,
	) ([]domain.AsOfPolicy, error)
}

// AcceptanceContentDeclaration 取已唯一选出对象为新委托声明的接受内容：规则包的适用校验组
// 与人工复核指令、服务产品的待路由许可（ADR-0042）。
//
// 它与 CommercialAuthorityView 分开，分界与 AsOfPolicyDeclaration 同一条：第一阶段用独立锚点
// 选出规则包与产品，内容声明只在唯一选出之后按已选对象读取。塞进解析结果，声明就有机会参与
// 决定它自己被谁采用。
//
// found=false 的含义按方法分，不共用一句：两个声明缺席时的安全方向相反，混说会引着读者
// 把适配器往错的方向「修」。共同点只有一条——声明属实例半边，本上下文不内置任何默认，
// 没有租户时两个方法必然都交回 found=false。
type AcceptanceContentDeclaration interface {
	// LoadAcceptanceRuleContent 的 found=false = 实例未配置。缺声明不等于没有组适用、也不
	// 等于免复核——无从知道该判哪些组；消费方据以停在未决，不是放行（不默认全组适用、
	// 不默认免复核）。
	LoadAcceptanceRuleContent(
		ctx context.Context,
		tenant domain.TenantID,
		rulePackage domain.CommercialVersion,
	) (domain.AcceptanceRuleContent, bool, error)

	// LoadPendingRoutingPermission 的 found=false = 未许可（零值语义），不是未决。待路由是
	// 例外许可，UC 只认「服务产品明确允许」；没有声明就是没有许可，消费方照常推进、只是
	// 不得走待路由接受。读取失败（error）才是未决——那是谁也没回答过，不得冒充「产品说了
	// 不许」。
	LoadPendingRoutingPermission(
		ctx context.Context,
		tenant domain.TenantID,
		serviceProduct domain.CommercialVersion,
	) (domain.PendingRoutingPermission, bool, error)
}

// PreAcceptanceControlDeclarationView 取客户合同版本对「这个范围要不要接受前财务控制」
// 的声明（`PAR-COM-15`，列在合同版本下）。
//
// found=false = 实例未配置。CONTEXT 明写「合同明确无接受前财务控制时必须保存商业不适用
// 依据，不能用缺失结果或默认通过代替」——所以缺声明既不是`要求控制`也不是`不适用`，
// 消费方停在未决等租户把合同正文补齐。读取失败（error）是另一格，等依赖恢复。
//
// **它只答「要不要」。** 控制用什么方式、实际采用哪一版政策由结算政策的解析回答
// （ADR-0044），本口一概不碰。两层压成一层就会从结算方式倒推控制要不要，而
// `pn-02-w03` 明写账期不能推导无需信用校验——那条推导会让一个约定了账期的客户
// 静默跳过信用校验。
//
// 租户显式入参，同本包其余端口（ADR-0003）。
type PreAcceptanceControlDeclarationView interface {
	LoadPreAcceptanceControl(
		ctx context.Context,
		tenant domain.TenantID,
		contract domain.CommercialVersion,
	) (domain.PreAcceptanceControlDeclaration, bool, error)
}

// ContractSellPriceArrangementView 按已唯一选出的客户合同版本点读销售价格约定（0049；ADR-0380 决定一、二）。
// 它与 CustomerContractContentView、客户合同目录行上的那一节分开：前者答财务控制约定与规则包，目录行是给管理台的；
// 本口是结算从已固定闭包点读正文的那一扇（票 commercial-four-module-requirements/17）——闭包快照只钉版本身份，约定正文
// 按这把身份取，合同之后发新版不改已固定解析的口。
//
// found=false = 这一版合同没有销售价格约定（旧规范化版本，或从未登记）。读取失败与坏数据（来源与不计销售价依据不是
// 恰一在场）走 error，不得折成 found=false——那会把一份损坏的约定伪装成「没有约定」。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与合同版本同一身份。
type ContractSellPriceArrangementView interface {
	LoadContractSellPriceArrangement(
		ctx context.Context,
		tenant domain.TenantID,
		contract domain.CommercialVersion,
	) (domain.ContractSellPriceArrangement, bool, error)
}

// CustomerContractContentView 取已唯一选出的客户合同版本的正文：它引用哪个接单规则包，
// 以及按费用范围对财务控制作了什么约定。
//
// 它与 CommercialAuthorityView 分开，也与 PreAcceptanceControlDeclarationView 分开：
// 前者回答「这个范围有几个适用候选」，后者回答合同版本级「要不要」接受前控制；本口
// 回答范围级「适用哪份策略 / 显式不适用」。塞进 ViewRevision，一次与选择无关的绑定
// 改动会把该范围全部在途解析判成已失效（open-decisions D-4 的同一条纪律）。
//
// found=false = 正文未登记（无父行）。父行在场而零子行是另一件事：租户明确登记了
// 一份没有费用范围约定的合同，FinancialControlFor 对任何范围答「不存在」而不是
// 「不适用」。读取失败与坏数据（含版本壳与正文件规则包引用分歧）走 error，不得折成
// found=false——那会把一份损坏的正文伪装成从未登记。
//
// 租户显式入参，同本包其余端口（ADR-0003）。本口不提供默认内容。
type CustomerContractContentView interface {
	LoadCustomerContract(
		ctx context.Context,
		tenant domain.TenantID,
		contract domain.CommercialVersion,
	) (domain.CustomerContract, bool, error)
}

// CreditPolicyContentView 取已唯一选出的信用政策版本的正文：为哪个责任法人、权限等级与
// 费用类型授权多少额度（金额或比例）。
//
// 它与 CommercialAuthorityView 分开，分界同 CustomerContractContentView：前者回答「这个
// 范围有几个适用候选」，本口回答已选出版本的正文。正文自 ADR-0127 起**进整册与 ViewRevision**：
// 闭包解析在信用政策之间选（resolveCreditPolicyBasis 经 ResolveCreditPolicy 按法人、等级、费用类型、
// 时点裁决），选出的额度随闭包的 AdoptedBasis.CreditBasis 交出——settlement-accounting 从那里取
// 授信额度，不经本口。本口留作按已选出版本点读正文的口；此前「正文不进整册」那句是票
// party-commercial-context-gaps/03 立正文表时的状态，解析语义的改口已由 ADR-0127 裁。
//
// found=false = 正文未登记（无行）。读取失败与坏数据（含额度两列同空/同满、版本壳与正文
// 类别不符）走 error，不得折成 found=false——那会把一份损坏的正文伪装成从未登记。本口不
// 提供默认额度：缺政策既不是无限信用也不是零额度，该是哪一种只有拥有商业依据的一方能说。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与拥有版本同一身份。
type CreditPolicyContentView interface {
	LoadCreditPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		policy domain.CommercialVersion,
	) (domain.CreditPolicy, bool, error)
}

// SupplierAgreementContentView 取已唯一选出的供应商商业协议版本的正文：供应商、责任法人、
// 适用范围与采购定价方案。
//
// 分界与三格含义同 CreditPolicyContentView。它交回的协议不带协议层的终止（Terminate）：那是生效后的一次事件，不是发布
// 时的正文，本口只登正文（票 party-commercial-context-gaps/03「两件明确不做」）。版本层的收尾（ADR-0233 决定五）照折：
// 壳上最新一条区间更正收窄正文的判用区间，壳已同起点退役则正文不再支持任何新的采购决定、终止时刻读作退役时刻——
// 调用方对 SupportsProcurementAt 的答案因此与闭包选候选同一口径（ADR-0038 决定二）。
type SupplierAgreementContentView interface {
	LoadSupplierAgreement(
		ctx context.Context,
		tenant domain.TenantID,
		agreement domain.CommercialVersion,
	) (domain.SupplierAgreement, bool, error)
}

// SupplierAgreementVersionView 按（租户、协议对象、版本标签）点读一版供应商商业协议：版本壳，连同壳已生效时
// 登记的正文（票 demo-chain-gaps/22）。
//
// 它与 SupplierAgreementContentView 分开，因为两口的调用方手上拿的东西不同：那一口收的是**已唯一选出**的版本壳
// （解析闭包或择优源交来的），本口的调用方手上只有登记方在声明里指名的对象与版本标签两格——运输委托、运输收费
// 发生项都是这样指名协议的。让它们先走 LoadScope + Lookup 选出壳，等于把本上下文的商业范围概念带进
// transport-fulfillment 的快照，且每单装一次整册。管理台的 ListSupplierAgreements 按页列、不按键取，是
// 运营查阅的受限口，也不借。
//
// 本口**不判**「这一版此刻能不能用于新的采购决定」：那由 SupplierAgreement.SupportsProcurementAt 与壳的生命周期
// 位置回答，消费方拿本口交回的值去问它们。在这里先折成一格，消费方就看不见是未生效、已收尾还是正文缺席，而三者
// 的续办不同。版本层的收尾照折（ADR-0233 决定五）：壳已同起点退役，交回的就是`已退役`的壳、只交壳；壳上有区间
// 更正，交回的正文按更正后的区间答 SupportsProcurementAt。不折的话，旧版截止或退役之后按版本点读的核对照旧收它，
// 与闭包给出两种答案。
//
// 读取失败与坏数据（快照立不起来、壳与所问的键不符、正文行不完整、正文挂在尚未生效的壳上）走 error，不折成
// 「没有」——那会把一份写坏的协议伪装成从未发布。本口不提供默认协议。租户显式入参，同本包其余端口（ADR-0003）。
type SupplierAgreementVersionView interface {
	LoadSupplierAgreementVersion(
		ctx context.Context,
		tenant domain.TenantID,
		agreement domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (SupplierAgreementVersionRead, error)
}

// SupplierAgreementVersionRead 是 SupplierAgreementVersionView 的答复，两个 Has 标出三种在场：
//
//   - HasVersion=false：本租户下没有这一版（从未发布）。其余字段无意义。
//   - HasVersion=true、HasAgreement=false：壳在册而正文不交。按 Version.Status() 分两种：已生效的壳没随发布登记
//     正文（壳可先入册，同 SupplierAgreementCatalogueRow.HasContent）；或壳不在已生效位置——领域只在已生效版本上
//     立 SupplierAgreement（NewSupplierAgreement），已计划生效与已收尾的壳因此只交壳。
//   - HasAgreement=true：壳已生效，正文挂在同一版本上（Agreement.Version().SameVersionAs(Version) 成立）。
//
// 用两个布尔而不用一个三值枚举：消费方要的始终是壳本身（取生命周期位置、拼「对象/版本」指称），枚举只会多出
// 一格与 HasVersion 说同一件事的口径。
type SupplierAgreementVersionRead struct {
	Version      domain.CommercialVersion
	HasVersion   bool
	Agreement    domain.SupplierAgreement
	HasAgreement bool
}

// SupplierAgreementInForceView 答一份供应商协议在某一刻用的是哪一版：消费方手上只有协议对象、没有钉版本。渠道择优取数
// 默认随协议换版，换版收尾之后认后继，不靠租户回去改登记。
//
// 「用不用得上」问 SupplierAgreement.SupportsProcurementAt，本口不另写判据：逐版经 SupplierAgreementVersionView 读回（收尾与
// 区间更正照折），只留答是的那几版。一版都没有答 SupplierAgreementNoneInForce；两版以上答 SupplierAgreementInForceConflict
// 并列出各版——新版发布不自动收尾旧版，重叠处由商业责任方收尾，本口不挑新的那一版（同解析的适用冲突）。
type SupplierAgreementInForceView interface {
	LoadSupplierAgreementInForce(
		ctx context.Context,
		tenant domain.TenantID,
		agreement domain.CommercialObjectID,
		at time.Time,
	) (SupplierAgreementInForceRead, error)
}

// SupplierAgreementInForceOutcome 是 SupplierAgreementInForceView 答复的三格，按续办分：用得上就用；一版都没有要去发版或改指；
// 两版同时在用要去收尾一版。
type SupplierAgreementInForceOutcome uint8

const (
	SupplierAgreementNoneInForce SupplierAgreementInForceOutcome = iota
	SupplierAgreementVersionInForce
	SupplierAgreementInForceConflict
)

// SupplierAgreementInForceRead 是 SupplierAgreementInForceView 的答复。Read 只在 SupplierAgreementVersionInForce 时有值，
// 正文在场；Candidates 只在 SupplierAgreementInForceConflict 时有值。
type SupplierAgreementInForceRead struct {
	Outcome    SupplierAgreementInForceOutcome
	Read       SupplierAgreementVersionRead
	Candidates []domain.CommercialVersionLabel
}

// CustomerServiceRuleContentView 取已唯一选出的客户服务规则版本的正文：挂在哪个商业对象上、
// 责任方、范围，以及首发两项——索赔期限与最低材料（ADR-0104）。
//
// 分界同 CreditPolicyContentView：解析走既有闭包选版本壳（CustomerServiceRuleObject 已在封闭集，
// 一视同仁），正文不进整册与 ViewRevision，消费方按已选中的版本点读。ADR-0104 Decision 四点名
// 的那一道核——「这一版挂的是不是我手上这份产品 / 合同」——放在本口里做，不放在解析里：壳上
// 指名了正文所挂那一类的引用而两处不等，走 error（坏数据），不折成未登记。
//
// found=false = 正文未登记（无父行）。有父行而两张子表都空是坏数据（领域要求至少一项），
// 走 error，不得折成 found=false——那会让消费方去催一份其实已经写坏的配置。读取失败同样走
// error。**本口不提供任何默认期限或默认材料**：读不到就是租户没登记，visibility-exception 据以
// 停在指名到维的未决；凑一份就是发明实例参数。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与拥有版本同一身份。
type CustomerServiceRuleContentView interface {
	LoadCustomerServiceRule(
		ctx context.Context,
		tenant domain.TenantID,
		rule domain.CommercialVersion,
	) (domain.CustomerServiceRuleVersion, bool, error)
}

// PreAcceptanceFinancialControlPolicyContentView 取已唯一选出的接受前财务控制策略版本的正文：
// 要执行的控制项与共同通过条件（ADR-0115）。
//
// 分界同 CreditPolicyContentView：解析走既有闭包选版本壳（PreAcceptanceFinancialControlPolicyObject
// 早在封闭集里），正文不进整册与 ViewRevision，消费方按已选中的版本点读。它与
// PreAcceptanceControlDeclarationView 分开也与 CustomerContractContentView 分开：那两口答的是合同层
// 「要不要」与「哪个范围用哪份策略 / 显式不适用」，本口答策略层「控制怎么做」——三层各有拥有对象，
// 合一口就是让合同拥有策略正文。
//
// found=false = 正文未登记（无父行）。有父行而零子行是坏数据（领域要求至少一项），走 error，不得
// 折成 found=false——那会让消费方去催一份其实已经写坏的配置。读取失败同样走 error。**本口不提供任何
// 默认控制**：读不到就是租户没登记，settlement-accounting 据以停在 ADR-0054 的`未配置`格；凑一份就是
// 发明实例参数。settlement-accounting 的 LoadControlPolicy 经本口取控制项（ADR-0122）。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与拥有版本同一身份。
type PreAcceptanceFinancialControlPolicyContentView interface {
	LoadPreAcceptanceFinancialControlPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		policy domain.CommercialVersion,
	) (domain.PreAcceptanceFinancialControlPolicy, bool, error)
}

// PricePolicyCaliberView 取已唯一选出的价格规则版本声明的计价口径：税务口径与可缺的汇率口径。
// 这是 parcel-pricing 在登记参考序列取值时按 quoteBasis 冻结口径正文要走的读口（票 02 裁「登记时
// 冻结，不走端口现取」——冻的是这里读回的正文，读一次、冻进序列，之后不再回来问）；评价本身不读
// 政策正文（ADR-0260 决定三）。体积系数不在口径里：那是价卡内容（ADR-0260 决定二）。
//
// 分界同 CreditPolicyContentView：口径不参与选用，不进整册与 ViewRevision。found=false = 口径
// 未登记（无行）——按 0022 的外键，那同时意味着政策正文可能也未登记，调用方分不出也不必分：
// 两种缺席的续办都是去发布。读取失败与坏数据（含税务三值与分类耦合破缺、汇率三列半缺）走
// error，不得折成 found=false。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与拥有版本同一身份。
type PricePolicyCaliberView interface {
	LoadPricePolicyCaliber(
		ctx context.Context,
		tenant domain.TenantID,
		policy domain.CommercialVersion,
	) (domain.PricePolicyCaliber, bool, error)
}

// InternalCostPolicyView 取已登记的价格政策正文：消费方按显式引用（对象身份 + 版本标签）点读，
// 不必为一份正文装下整册。这是自营段的成本依据读口（ADR-0148 决定四：内部价格政策下的价卡经
// parcel-pricing 同一评价机制出价，本口答「这一版政策绑哪份方案」）。
//
// 方向不在这里筛：引用指到了别的方向时如实交回正文，拒译是消费侧桥的职责（与 PS 桥拒绝
// 非供应商成本评价同一手法）。found=false = 这一版没有登记价格正文——与 CreditPolicyContentView
// 同一格语义，续办是去发布；读取失败与坏行（半缺列、方向集外）走 error，不得折成 found=false。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与拥有版本同一身份。
type InternalCostPolicyView interface {
	LoadInternalCostPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (domain.CommercialPricePolicy, bool, error)
}

// IntakeQualificationView 取已唯一选出的接单规则包版本的收寄资格声明（PAR-COM-16）。
//
// 它与 CommercialAuthorityView 分开：前者回答「这个范围有几个适用候选」，本口回答已
// 选出规则包的阶段正文。塞进 ViewRevision，一次与选择无关的声明改动会把该范围全部
// 在途解析判成已失效（open-decisions D-4 的同一条纪律）。
//
// found=false = 声明未登记（无父行）。父行在场而子行空/坏走 error，不得折成
// found=false——领域要求至少一行允许来源，把损坏的正文伪装成从未登记会让消费方去催
// 一份其实已经写坏的配置。读取失败同样走 error。本上下文不提供默认内容。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与拥有规则版本同一身份。
type IntakeQualificationView interface {
	LoadIntakeQualification(
		ctx context.Context,
		tenant domain.TenantID,
		rulePackage domain.CommercialVersion,
	) (domain.IntakeQualificationContent, bool, error)
}

// FinalRuleContentView 取已唯一选出的接单规则包版本的终局规则声明（PAR-COM-17）。
//
// 分界、三格含义与 IntakeQualificationView 相同：无父行 = 未配置；父行在场而零子行
// 是坏声明（NewFinalRuleContent 拒零行），走 error。产品与合同是采用方，不作为本口
// 的键（ADR-0058）。
type FinalRuleContentView interface {
	LoadFinalRule(
		ctx context.Context,
		tenant domain.TenantID,
		rulePackage domain.CommercialVersion,
	) (domain.FinalRuleContent, bool, error)
}

// CancellationAuthorityContentView 取已唯一选出的授权规则版本的取消授权目录
// （PAR-COM-17）。拥有对象是授权规则，不是产品或合同（ADR-0058）。
//
// 三格含义同上：无父行 = 未配置；父行在场而零子行走 error。本上下文不默认「客户可取消」。
type CancellationAuthorityContentView interface {
	LoadCancellationAuthority(
		ctx context.Context,
		tenant domain.TenantID,
		authorizationRule domain.CommercialVersion,
	) (domain.CancellationAuthorityContent, bool, error)
}

// SourceDataAmendmentAllowanceView 取已唯一选出的接单规则包版本的资料修订允许声明（第三族阶段内容
// 声明，ADR-0120；`PAR-COM-13` 的提供方半边）：接受后客户原始资料按（资料组 × 阶段 × 意图）能不能改。
//
// 分界、三格含义与 IntakeQualificationView 相同：无父行 = 未配置（found=false，消费方译作「未声明」）；
// 父行在场而正文立不住（未封闭却零格、某格集外）是坏声明，走 error，不得折成未配置。产品与合同是
// 采用方，不作为本口的键（ADR-0058 决定一的同一条纪律）。三值由交回内容的 AllowanceFor 算出（含父行
// 「封闭」标记对缺格的读法），消费方只做一对一翻译，不自己解释封闭。本上下文不提供默认矩阵。
type SourceDataAmendmentAllowanceView interface {
	LoadSourceDataAmendmentAllowance(
		ctx context.Context,
		tenant domain.TenantID,
		rulePackage domain.CommercialVersion,
	) (domain.SourceDataAmendmentAllowanceContent, bool, error)
}

// AcceptanceRulePackageContentView 取已唯一选出的接单规则包版本的正文：五维适用性
// 与按分类归档的规则引用。
//
// 它与 CommercialAuthorityView 分开：前者回答「这个范围有几个适用候选」，本口回答
// 已选出规则包的正文。五维适用性照存，但不参与选择、不进 CommercialRegistry /
// ViewRevision（open-decisions D-3）。塞进视图，一次与选择无关的正文改动会把该范围
// 全部在途解析判成已失效。
//
// found=false = 正文未登记（无父行）。父行在场而零子行是坏数据：领域要求至少一条
// 规则，空包等于无条件接受（NewAcceptanceRulePackage 拒空）。读取失败与坏数据走
// error，不得折成 found=false——那会把一份损坏的正文伪装成从未登记。本口不提供
// 默认正文，也不提供 Save。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与拥有规则版本同一身份。
type AcceptanceRulePackageContentView interface {
	LoadAcceptanceRulePackage(
		ctx context.Context,
		tenant domain.TenantID,
		rulePackage domain.CommercialVersion,
	) (domain.AcceptanceRulePackage, bool, error)
}

// CommercialResolutionView 是解析固定的只读半边：按（租户+解析标识）取回一次已固定的闭包。
//
// 它是 CommercialResolutionStore 的读口。消费方只要回指标识（ADR-0027 / ADR-0062），不该
// 持有 Save——写口与读口分开的理由与 CommercialPublicationView 同形（F-2）：解析与采用
// 回指只要候选闭包，把 Save 交给它们等于让消费侧适配器拿到覆盖一次解析的能力。
type CommercialResolutionView interface {
	LoadResolution(
		ctx context.Context,
		tenant domain.TenantID,
		resolution domain.ResolutionID,
	) (domain.CommercialClosure, bool, error)
}

// DeliveryConditionView 按（租户，商业解析回指）答「有没有交付条件」（ADR-0133 决定二、四；票
// party-commercial-context-gaps/11），供 transport-fulfillment 的派送任务形成那一拍在进程内消费。
//
// 封闭四格：found=true 交回交付条件引用——它就是这个回指本身，不另造；found=false 且 err=nil 是「没有交付条件」
// （闭包在场、已采用的服务产品版本与客户合同版本两层都没有声明——商业责任方去登）；error 两格各有哨兵——
// domain.ErrDeliveryConditionClosureAbsent（闭包不在场：对一份已接受委托的回指是提供方缺数据，不冒充「没登」，
// 判据同 ADR-0080 决定四）与 domain.ErrDeliveryConditionContractNotAdopted（闭包在场却未采用客户合同版本，判据同
// ADR-0062 决定三），消费方按哨兵分格译，不按 found。
//
// 只答有没有，不交内容：内容读口（一线作业端按引用取允许集与证据规则，UC-TF-006 步骤 5）是第二个消费方，另立。
// 本口不认识包裹——对象怎么走到回指是 parcel-shipment 按（租户，包裹身份）答的事。实现按解析读口取闭包、按闭包已
// 采用的两个版本各读一层声明，声明经领域构造门重建，坏行走 error 不折成「没有」。
type DeliveryConditionView interface {
	LoadDeliveryConditionReference(
		ctx context.Context,
		tenant domain.TenantID,
		resolution domain.ResolutionID,
	) (domain.DeliveryConditionReference, bool, error)
}

// CommercialResolutionStore 按解析标识取回并固定一次已解析的闭包。
//
// 用例步骤 5 要求本上下文「固定解析标识、判断时间、锚点、版本、有效区间和当前修订」并「返回
// 不可覆盖解析结果」，`AT-PC-024` 又要求相同输入与修订「返回原解析语义」——两处都要求本上下文
// 对一次解析负有超出单次调用的责任。本端口就是那份责任的接口（[ADR-0027](../../../docs/adr/0027-multi-step-cross-context-protocol-state-held-by-the-provider.md)）。
//
// 本口内嵌 CommercialResolutionView，再叠加 Save。写侧调用方依赖本口；只需读的消费方
// 依赖内嵌的只读口，不持有 Save。
//
// 它的存在是为了让后续阶段只回指标识：调用方带着整个闭包回来，键就可以被替换，一次「校验」
// 便能拿另一个范围的视图去证明这份解析仍然成立。
//
// 租户是显式入参，与本包另外两个端口同理：按 ADR-0003 跨越租户必须在签名上看得见。取回后
// 调用方身份仍要与解析键比对——解析标识不是一张能力凭证。
type CommercialResolutionStore interface {
	CommercialResolutionView
	// Save 固定一次解析（ADR-0027 / UC-PC-002 步骤 5）。同标识同内容是重放，同标识
	// 异内容是冲突——两者都不是 error，且绝不覆盖（ADR-0031）。内容只在同一规范化版本内可比
	// （ADR-0014）：已固定的那一份按本构建不认得的版本写下时，重放与冲突都答不出，是 error。
	Save(ctx context.Context, closure domain.CommercialClosure) (ResolutionSaveOutcome, error)
}

// 只读口必须是写口的真子集：写口当只读口接线时，消费方看不到 Save。
var _ CommercialResolutionView = CommercialResolutionStore(nil)

// ResolutionSaveOutcome 是一次解析固定在持久化面的落点封闭代数（ADR-0031）：
// `已记录`是重放（同标识同内容），`内容冲突`是同标识携带不同闭包——需要查库，
// 绝不静默覆盖；两者都不是 error，事务保持可用。
type ResolutionSaveOutcome uint8

const (
	ResolutionSaveOutcomeInvalid ResolutionSaveOutcome = iota
	ResolutionSaved
	ResolutionAlreadyRecorded
	ResolutionContentConflict
)

func (outcome ResolutionSaveOutcome) String() string {
	switch outcome {
	case ResolutionSaved:
		return "SAVED"
	case ResolutionAlreadyRecorded:
		return "ALREADY_RECORDED"
	case ResolutionContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// PublicationSaveOutcome 是一次版本登记在持久化面的落点封闭代数（ADR-0031 同款）：
// `已登记`是重放（同键同内容），`内容冲突`是同版本号携带不同内容——需要商业责任方
// 修正，绝不静默覆盖；两者都不是 error，事务保持可用。
type PublicationSaveOutcome uint8

const (
	PublicationSaveOutcomeInvalid PublicationSaveOutcome = iota
	PublicationSaved
	PublicationAlreadyRegistered
	PublicationContentConflict
)

func (outcome PublicationSaveOutcome) String() string {
	switch outcome {
	case PublicationSaved:
		return "SAVED"
	case PublicationAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case PublicationContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// ServiceProductSaveOutcome 是一次服务产品形态登记在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放（同一产品版本同一形态），`内容冲突`是同一产品版本被登记成另一种形态
// ——同一次发布不可能既是这种形态又是那种，需要商业责任方修正，绝不覆盖；两者都不是
// error，事务保持可用。
type ServiceProductSaveOutcome uint8

const (
	ServiceProductSaveOutcomeInvalid ServiceProductSaveOutcome = iota
	ServiceProductSaved
	ServiceProductAlreadyRegistered
	ServiceProductContentConflict
)

func (outcome ServiceProductSaveOutcome) String() string {
	switch outcome {
	case ServiceProductSaved:
		return "SAVED"
	case ServiceProductAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case ServiceProductContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// ValidityCorrectionSaveOutcome 是一次区间更正登记在持久化面的落点。
// 更正只增（D-5）：同一版本可有多条，同内容重放答`已登记`；不同内容是一条新更正，
// 答`已保存`。这里没有「内容冲突」格——异更正不是冲突，是合法的下一条。
type ValidityCorrectionSaveOutcome uint8

const (
	ValidityCorrectionSaveOutcomeInvalid ValidityCorrectionSaveOutcome = iota
	ValidityCorrectionSaved
	ValidityCorrectionAlreadyRegistered
)

func (outcome ValidityCorrectionSaveOutcome) String() string {
	switch outcome {
	case ValidityCorrectionSaved:
		return "SAVED"
	case ValidityCorrectionAlreadyRegistered:
		return "ALREADY_REGISTERED"
	default:
		return ""
	}
}

// VersionClosureRegistry 是按后继收尾旧版两口（截止与同起点退役，ADR-0233）的持久化面：先锁旧版那一行，再读回整册
// 判收尾成不成立，最后写一条区间更正或一次退役。截止不另立更正册，写的就是 PublicationRegistry 上那一条通道；三段都在
// 调用方的同一笔事务里。
//
// 锁要在读整册之前。收尾的判据（截止点严格落在旧版此刻的选用区间之内、后继接得住旧版此后的那一段）是对整册的一次读，
// 只靠写入那一刻的行锁（ADR-0056 决定三）守不住它：两笔对同一旧版的收尾各自读到未收尾的册、各自判过，后提交的那条
// 照样落下，留下串行执行时会被拒的状态。
type VersionClosureRegistry interface {
	CommercialPublicationView
	// LockVersionForClosure 锁住这一版的版本行，直到调用方事务结束。found=false 是本租户下没有这一版，不是故障。
	LockVersionForClosure(
		ctx context.Context,
		tenant domain.TenantID,
		kind domain.CommercialObjectKind,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (found bool, err error)
	SaveValidityCorrection(
		ctx context.Context,
		correction domain.ValidityCorrection,
	) (ValidityCorrectionSaveOutcome, error)
	// SaveVersionRetirement 登记一次同起点退役。一版只退一次：同一个决定（同一后继、同一决定引用）答`已登记`，
	// 异内容答`内容冲突`，原行不动。
	SaveVersionRetirement(
		ctx context.Context,
		retirement domain.VersionRetirement,
	) (VersionRetirementSaveOutcome, error)
}

// VersionRetirementSaveOutcome 是一次同起点退役在持久化面的落点。
type VersionRetirementSaveOutcome uint8

const (
	VersionRetirementSaveOutcomeInvalid VersionRetirementSaveOutcome = iota
	VersionRetirementSaved
	VersionRetirementAlreadyRegistered
	VersionRetirementContentConflict
)

func (outcome VersionRetirementSaveOutcome) String() string {
	switch outcome {
	case VersionRetirementSaved:
		return "SAVED"
	case VersionRetirementAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case VersionRetirementContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// PricePolicySaveOutcome 是一次商业价格政策登记在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放，`内容冲突`是同一价格规则版本被登记成另一份政策正文——含发布期
// 保全的方案方向与转换（ADR-0057）。两者都不是 error，绝不覆盖。
type PricePolicySaveOutcome uint8

const (
	PricePolicySaveOutcomeInvalid PricePolicySaveOutcome = iota
	PricePolicySaved
	PricePolicyAlreadyRegistered
	PricePolicyContentConflict
)

func (outcome PricePolicySaveOutcome) String() string {
	switch outcome {
	case PricePolicySaved:
		return "SAVED"
	case PricePolicyAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case PricePolicyContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// SettlementPolicySaveOutcome 是一次结算政策登记在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放，`内容冲突`是同一结算政策版本被登记成另一种方式或另一份六维适用范围。
// 两者都不是 error，绝不覆盖。
type SettlementPolicySaveOutcome uint8

const (
	SettlementPolicySaveOutcomeInvalid SettlementPolicySaveOutcome = iota
	SettlementPolicySaved
	SettlementPolicyAlreadyRegistered
	SettlementPolicyContentConflict
)

func (outcome SettlementPolicySaveOutcome) String() string {
	switch outcome {
	case SettlementPolicySaved:
		return "SAVED"
	case SettlementPolicyAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case SettlementPolicyContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// CreditPolicySaveOutcome 是一次信用政策正文登记在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放，`内容冲突`是同一信用政策版本被登记成另一份正文（法人、权限等级、费用
// 类型、额度或区间任一不同）。两者都不是 error，绝不覆盖。
//
// 不与 SettlementPolicySaveOutcome 共用：判据虽同，两册各自演进，共用一个类型会让其中一册
// 日后多出一格时另一册被迫认它（判据同 ChannelAccountUseSaveOutcome）。
type CreditPolicySaveOutcome uint8

const (
	CreditPolicySaveOutcomeInvalid CreditPolicySaveOutcome = iota
	CreditPolicySaved
	CreditPolicyAlreadyRegistered
	CreditPolicyContentConflict
)

func (outcome CreditPolicySaveOutcome) String() string {
	switch outcome {
	case CreditPolicySaved:
		return "SAVED"
	case CreditPolicyAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case CreditPolicyContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// SupplierAgreementSaveOutcome 是一次供应商商业协议正文登记在持久化面的落点（ADR-0031
// 同款）：`已登记`是重放，`内容冲突`是同一协议版本被登记成另一份正文（供应商、法人、
// 范围、采购定价方案或区间任一不同）。两者都不是 error，绝不覆盖。
type SupplierAgreementSaveOutcome uint8

const (
	SupplierAgreementSaveOutcomeInvalid SupplierAgreementSaveOutcome = iota
	SupplierAgreementSaved
	SupplierAgreementAlreadyRegistered
	SupplierAgreementContentConflict
)

func (outcome SupplierAgreementSaveOutcome) String() string {
	switch outcome {
	case SupplierAgreementSaved:
		return "SAVED"
	case SupplierAgreementAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case SupplierAgreementContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// CustomerServiceRuleSaveOutcome 是一次客户服务规则正文登记在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放，`内容冲突`是同一规则版本被登记成另一份正文（适用对象、责任方、范围、任一条
// 期限或任一份材料清单不同）。两者都不是 error，绝不覆盖——改规则必须发新版本，这正是 VE 采用时
// 只冻版本引用就够的依据（ADR-0104 Decision 五）。
//
// 不与 CreditPolicySaveOutcome 等共用：判据虽同，各册各自演进（判据同 ChannelAccountUseSaveOutcome）。
type CustomerServiceRuleSaveOutcome uint8

const (
	CustomerServiceRuleSaveOutcomeInvalid CustomerServiceRuleSaveOutcome = iota
	CustomerServiceRuleSaved
	CustomerServiceRuleAlreadyRegistered
	CustomerServiceRuleContentConflict
)

func (outcome CustomerServiceRuleSaveOutcome) String() string {
	switch outcome {
	case CustomerServiceRuleSaved:
		return "SAVED"
	case CustomerServiceRuleAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case CustomerServiceRuleContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// PreAcceptanceFinancialControlPolicySaveOutcome 是一次接受前财务控制策略正文登记在持久化面的落点
// （ADR-0031 同款）：`已登记`是重放，`内容冲突`是同一策略版本被登记成另一份正文（共同通过条件、任一
// 控制项的种类、范围、顺序、失败处置或责任不同，或多一行少一行）。两者都不是 error，绝不覆盖——
// 改控制项必须发新版本。
//
// 不与 CustomerServiceRuleSaveOutcome 等共用：判据虽同，各册各自演进（判据同 ChannelAccountUseSaveOutcome）。
type PreAcceptanceFinancialControlPolicySaveOutcome uint8

const (
	PreAcceptanceFinancialControlPolicySaveOutcomeInvalid PreAcceptanceFinancialControlPolicySaveOutcome = iota
	PreAcceptanceFinancialControlPolicySaved
	PreAcceptanceFinancialControlPolicyAlreadyRegistered
	PreAcceptanceFinancialControlPolicyContentConflict
)

func (outcome PreAcceptanceFinancialControlPolicySaveOutcome) String() string {
	switch outcome {
	case PreAcceptanceFinancialControlPolicySaved:
		return "SAVED"
	case PreAcceptanceFinancialControlPolicyAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case PreAcceptanceFinancialControlPolicyContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// PricePolicyCaliberSaveOutcome 是一次价格政策口径登记在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放，`内容冲突`是同一价格规则版本被登记成另一份口径（税务、汇率任一格不同，含
// 汇率格从缺席变在场；在册的是 0041 之前带体积系数的销售行时同样算异内容）。两者都不是 error，
// 绝不覆盖。
type PricePolicyCaliberSaveOutcome uint8

const (
	PricePolicyCaliberSaveOutcomeInvalid PricePolicyCaliberSaveOutcome = iota
	PricePolicyCaliberSaved
	PricePolicyCaliberAlreadyRegistered
	PricePolicyCaliberContentConflict
)

func (outcome PricePolicyCaliberSaveOutcome) String() string {
	switch outcome {
	case PricePolicyCaliberSaved:
		return "SAVED"
	case PricePolicyCaliberAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case PricePolicyCaliberContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// DeclarationSaveOutcome 是一份版本化声明正文在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放（同拥有版本同正文），`内容冲突`是同拥有版本携带不同正文——声明随
// 发布固定，改声明必须发新版本，绝不覆盖也绝不并写；两者都不是 error，事务保持可用。
type DeclarationSaveOutcome uint8

const (
	DeclarationSaveOutcomeInvalid DeclarationSaveOutcome = iota
	DeclarationSaved
	DeclarationAlreadyRegistered
	DeclarationContentConflict
)

func (outcome DeclarationSaveOutcome) String() string {
	switch outcome {
	case DeclarationSaved:
		return "SAVED"
	case DeclarationAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case DeclarationContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// CommercialPublicationView 按（租户+范围）取回该范围已发布的整册。
//
// 它是 PublicationRegistry 的只读半边。解析与权威视图只要候选集合，不该持有
// SaveVersion 及各通道的具名 Save——两端口分开的理由写在 PublicationRegistry
// 的注释里；CommercialAuthority 依赖本口，兑现那条理由（F-2）。
//
// LoadForScope 一次交回该范围**已落库的全部通道**，而不是逐通道各取一次：ViewRevision
// 由各通道的内容共同派生，两次取回之间视图一变，派生出的修订就不再对应任何一个真实时刻。
// 通道增多时扩的是那一次取回的内容，不是取回的次数。
type CommercialPublicationView interface {
	LoadForScope(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.CommercialScopeReference,
	) (*domain.CommercialRegistry, error)
}

// PublicationRegistry 是发布登记册的持久化面：已发布版本不可覆盖，键=租户+对象+
// 版本号。整册按（租户+范围）取回供解析选用——解析要的是候选集合与选用区间，逐条
// 查带不出「同范围有哪些并存版本」。
//
// 本口内嵌 CommercialPublicationView，再叠加各通道的具名 Save。写侧调用方依赖本口；
// 只需读的解析与权威视图依赖内嵌的只读口，不持有任何 Save。
//
// 本口今天承载版本册、服务产品形态册（ADR-0050）、有效性更正册（ADR-0038）、价格与
// 结算政策册（ADR-0034/0044/0057）、信用政策册与供应商协议册（票
// party-commercial-context-gaps/03）、客户服务规则册（ADR-0104），以及接受前财务控制策略册
// （ADR-0115）。端口按具名 Save 扩展，不开通用口。
type PublicationRegistry interface {
	CommercialPublicationView
	SaveVersion(
		ctx context.Context,
		version domain.CommercialVersion,
	) (PublicationSaveOutcome, error)
	// SaveServiceProduct 登记一份服务产品版本的服务形态。它不代替 SaveVersion：
	// 产品对象本身仍须按版本通道入册，这里只登记「它是哪种形态」（ADR-0050）。
	SaveServiceProduct(
		ctx context.Context,
		product domain.ServiceProduct,
	) (ServiceProductSaveOutcome, error)
	// SaveServiceProductName 登记一份服务产品版本给人看的名称。它不代替 SaveVersion，只能跟在它后面。同名是重放，换名是
	// 内容冲突、不覆盖——名称跟着版本走，换叫法发新版本。发布稿没录名称的，事后经 LabelNameRegistrar 补登到同一册。
	SaveServiceProductName(
		ctx context.Context,
		version domain.CommercialVersion,
		name domain.ServiceProductName,
	) (DeclarationSaveOutcome, error)
	// SaveValidityCorrection 登记一条区间更正。它不代替 SaveVersion，也不改写原版本
	// 键下的正文、批准与原区间（ADR-0038）。同一版本已有更正时，不同内容追加为新行。
	SaveValidityCorrection(
		ctx context.Context,
		correction domain.ValidityCorrection,
	) (ValidityCorrectionSaveOutcome, error)
	// SavePricePolicy 登记一份价格规则版本的计价正文。它不代替 SaveVersion。
	// planDirection 与 conversion 是发布当时 parcel-pricing 的答复与当时声明的转换，
	// 必须显式交出（ADR-0057）；结构体上没有这两项。
	SavePricePolicy(
		ctx context.Context,
		policy domain.CommercialPricePolicy,
		planDirection domain.PriceDirection,
		conversion domain.PlanBindingConversion,
	) (PricePolicySaveOutcome, error)
	// SaveSettlementPolicy 登记一份结算政策版本的方式与六维适用范围。它不代替 SaveVersion。
	SaveSettlementPolicy(
		ctx context.Context,
		policy domain.SettlementPolicy,
	) (SettlementPolicySaveOutcome, error)
	// SaveCreditPolicy 登记一份信用政策版本的正文：责任法人、权限等级、费用类型、额度
	// （金额或比例恰一）与区间。它不代替 SaveVersion。正文不进整册（LoadForScope）：今天
	// 没有任何解析在信用政策之间选，消费方按已选中的版本经 CreditPolicyContentView 点读
	// （票 party-commercial-context-gaps/03）。
	SaveCreditPolicy(
		ctx context.Context,
		policy domain.CreditPolicy,
	) (CreditPolicySaveOutcome, error)
	// SaveSupplierAgreement 登记一份供应商商业协议版本的正文：供应商、责任法人、适用范围、
	// 采购定价方案与区间。它不代替 SaveVersion；方向恒为 BUY 由领域类型保证，不入列。
	// 正文同样不进整册，消费方经 SupplierAgreementContentView 点读。
	SaveSupplierAgreement(
		ctx context.Context,
		agreement domain.SupplierAgreement,
	) (SupplierAgreementSaveOutcome, error)
	// SavePricePolicyCaliber 登记一份价格规则版本声明的计价口径（税务、可缺的汇率）。
	// 它不代替 SavePricePolicy，且**只能在同一事务里跟在它后面**：0022 以外键把口径钉在
	// 政策正文行上并连带方向一致——没有正文行、或口径的方向与政策方向不符，库上就进不去
	// （票 party-commercial-context-gaps/06）。口径不进整册，消费方经 PricePolicyCaliberView 点读。
	SavePricePolicyCaliber(
		ctx context.Context,
		caliber domain.PricePolicyCaliber,
	) (PricePolicyCaliberSaveOutcome, error)
	// SaveCustomerServiceRule 登记一份客户服务规则版本的正文：适用对象、责任方、范围与首发两项
	// （索赔期限、最低材料）。它不代替 SaveVersion；正文不进整册，消费方经
	// CustomerServiceRuleContentView 点读（ADR-0104 Decision 四）。壳与正文适用声明的一致性
	// 由发布编排在写入前核，本口只登记。
	SaveCustomerServiceRule(
		ctx context.Context,
		rule domain.CustomerServiceRuleVersion,
	) (CustomerServiceRuleSaveOutcome, error)
	// SavePreAcceptanceFinancialControlPolicy 登记一份接受前财务控制策略版本的正文：共同通过条件
	// 与要执行的控制项（ADR-0115）。它不代替 SaveVersion；正文不进整册，消费方经
	// PreAcceptanceFinancialControlPolicyContentView 点读。它与 SavePreAcceptanceControl 不是一回事：
	// 那一口登的是客户合同版本级「要不要」的声明（0007），本口登的是策略版本的「控制怎么做」。
	SavePreAcceptanceFinancialControlPolicy(
		ctx context.Context,
		policy domain.PreAcceptanceFinancialControlPolicy,
	) (PreAcceptanceFinancialControlPolicySaveOutcome, error)

	// 以下是六族声明表的具名 Save（syn-wall-door-audit 票 03 的写入半边）。声明正文
	// 随其拥有版本的发布一并登记，键=拥有版本完整身份；按拥有对象挂、不合并
	// （ADR-0042/0058 的归属纪律）。它们都不代替 SaveVersion：拥有版本自身仍须按版本
	// 通道入册。声明的**读**口仍在各自的只读端口上（族 B 点读，不进 ViewRevision），
	// 消费方不经本口取声明——写与读分开的理由与 CommercialPublicationView 同源（F-2）。
	SaveAsOfPolicies(
		ctx context.Context,
		declaration domain.AsOfDeclaration,
	) (DeclarationSaveOutcome, error)
	SaveAcceptanceRuleContent(
		ctx context.Context,
		content domain.AcceptanceRuleContent,
	) (DeclarationSaveOutcome, error)
	SavePendingRoutingPermission(
		ctx context.Context,
		permission domain.PendingRoutingPermission,
	) (DeclarationSaveOutcome, error)
	SavePreAcceptanceControl(
		ctx context.Context,
		declaration domain.PreAcceptanceControlDeclaration,
	) (DeclarationSaveOutcome, error)
	SaveCustomerContractContent(
		ctx context.Context,
		contract domain.CustomerContract,
	) (DeclarationSaveOutcome, error)
	// SaveContractSellPriceArrangement 登记一份客户合同版本的销售价格约定（ADR-0380 决定一）：一份有序的销售价格
	// 来源，或显式不计销售价并带依据。它不代替 SaveVersion，只能跟在它后面。来源的顺序是正文：同一组计价范围换了
	// 顺序是内容冲突，不是重放。
	SaveContractSellPriceArrangement(
		ctx context.Context,
		arrangement domain.ContractSellPriceArrangement,
	) (DeclarationSaveOutcome, error)
	SaveIntakeQualification(
		ctx context.Context,
		content domain.IntakeQualificationContent,
	) (DeclarationSaveOutcome, error)
	SaveFinalRule(
		ctx context.Context,
		content domain.FinalRuleContent,
	) (DeclarationSaveOutcome, error)
	SaveCancellationAuthority(
		ctx context.Context,
		content domain.CancellationAuthorityContent,
	) (DeclarationSaveOutcome, error)
	SaveAcceptanceRulePackage(
		ctx context.Context,
		pack domain.AcceptanceRulePackage,
	) (DeclarationSaveOutcome, error)
	// SaveAuthorityGrant 登记一个授权规则版本声明的授予（ADR-0312）。它不代替 SaveVersion，只能跟在它后面；
	// 一个版本一条授予（授权册主键即版本）。判据同其余声明表：同授予是重放，换法人、等级、范围、动作或区间是
	// 内容冲突，绝不覆盖。读口是 AuthorityGrantStore，裁定仍只走 Authorize。
	SaveAuthorityGrant(
		ctx context.Context,
		grant domain.AuthorityGrant,
	) (DeclarationSaveOutcome, error)
	// SaveContractDelegations 登记一个客户合同版本声明的全部合同委派（ADR-0116 Decision 二，0025）。
	// 它不代替 SaveVersion，且只能跟在它后面：0025 以外键把委派钉在已入册的合同版本上。判据同其余
	// 声明表：同拥有版本同一份委派是重放，换委派方、多一条少一条是内容冲突，绝不覆盖也绝不并写
	// ——改委派发新合同版本。读口在 ContractDelegationContentView / EffectiveContractDelegationView。
	SaveContractDelegations(
		ctx context.Context,
		content domain.ContractDelegationContent,
	) (DeclarationSaveOutcome, error)
	// SaveSourceDataAmendmentAllowance 登记一份接单规则包版本的资料修订允许声明（ADR-0120，0027）。判据
	// 同其余声明表：同拥有版本、同「封闭」标记、同一份格集合是重放；封闭标记不同、格多一条少一条、同格
	// 不同值都是内容冲突，绝不覆盖也绝不并写——改矩阵发新规则包版本。封闭且零格是合法的一份正文。读口
	// 在 SourceDataAmendmentAllowanceView。
	SaveSourceDataAmendmentAllowance(
		ctx context.Context,
		content domain.SourceDataAmendmentAllowanceContent,
	) (DeclarationSaveOutcome, error)
	// SaveDeliveryConditions 登记一层交付条件声明（ADR-0133 决定四；0030）：产品层挂服务产品版本，合同层挂客户合同
	// 版本并指名所收紧的产品版本。判据同其余声明表：同拥有版本、同方式集合、同两条规则引用（合同层再加同一个所
	// 收紧的产品版本）是重放；任一格不同是内容冲突，绝不覆盖也绝不并写——改条件发新版本。
	//
	// 合同层多一道：写前在同一事务里读回它指名的那一版产品层，经 DeliveryConditionContent.TightensWithin 核「只能在其
	// 内收紧」——产品层不在册、或方式集合放宽，返回 error 而不是三格之一：那是登记方的输入立不住（与领域构造门拒件
	// 同一类），不是重放也不是冲突，整项随事务回滚一行不写。核放在这里而不在用例，是因为核要产品层在手，而发布用例
	// 的声明构造刻意不读库（全部构造先于全部写入）。读口在 DeliveryConditionView（按回指），本口不另开按版本的读口。
	SaveDeliveryConditions(
		ctx context.Context,
		content domain.DeliveryConditionContent,
	) (DeclarationSaveOutcome, error)
}

type Clock interface {
	Now() time.Time
}

// PartyRegistrySaveOutcome 是一笔身份或关系登记修订在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放（同键同内容），`内容冲突`是同修订号携带不同内容——修订不可覆盖，
// 内容更正要占下一个修订号；两者都不是 error，事务保持可用。
type PartyRegistrySaveOutcome uint8

const (
	PartyRegistrySaveOutcomeInvalid PartyRegistrySaveOutcome = iota
	PartyRegistrySaved
	PartyRegistryAlreadyRegistered
	PartyRegistryContentConflict
)

func (outcome PartyRegistrySaveOutcome) String() string {
	switch outcome {
	case PartyRegistrySaved:
		return "SAVED"
	case PartyRegistryAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case PartyRegistryContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// PartyIdentityRegistry 是参与方身份与关系登记册的持久化面（CONTEXT「参与方身份」节，
// 0015 迁移四表）：键=租户+对象标识+修订，修订不可覆盖。
//
// Load* 取某身份/关系的**最新修订**：写入用例靠它做修订连续性与悬空引用检查（法人
// 与账户必须钉在已登记且届时已生效的参与方上），停用用例靠它取要停用的那笔。
// found=false = 从未登记；读取失败走 error，不得折成 found=false——那会把一次该重试
// 的故障伪装成「可以从修订 1 开始登记」。
//
// 租户是显式入参，同本包其余端口（ADR-0003）。
type PartyIdentityRegistry interface {
	// HasCompanyAt 判断合作双方中是否至少有一方是该租户在指定时刻生效的公司主体。
	HasCompanyAt(ctx context.Context, tenant domain.TenantID, holder, counterparty domain.PartyID, at time.Time) (bool, error)

	SaveBusinessParty(
		ctx context.Context,
		registration domain.BusinessPartyRegistration,
	) (PartyRegistrySaveOutcome, error)
	SaveLegalEntity(
		ctx context.Context,
		registration domain.LegalEntityRegistration,
	) (PartyRegistrySaveOutcome, error)
	SaveCustomerAccount(
		ctx context.Context,
		registration domain.CustomerAccountRegistration,
	) (PartyRegistrySaveOutcome, error)
	SaveRelationship(
		ctx context.Context,
		registration domain.PartyRelationshipRegistration,
	) (PartyRegistrySaveOutcome, error)

	LoadLatestBusinessParty(
		ctx context.Context,
		tenant domain.TenantID,
		party domain.PartyID,
	) (domain.BusinessPartyRegistration, bool, error)
	LoadLatestLegalEntity(
		ctx context.Context,
		tenant domain.TenantID,
		entity domain.LegalEntityReference,
	) (domain.LegalEntityRegistration, bool, error)
	LoadLatestCustomerAccount(
		ctx context.Context,
		tenant domain.TenantID,
		account domain.CustomerAccountID,
	) (domain.CustomerAccountRegistration, bool, error)
	LoadLatestRelationship(
		ctx context.Context,
		tenant domain.TenantID,
		relationship domain.RelationshipID,
	) (domain.PartyRelationshipRegistration, bool, error)

	IdentificationHolderLookup
}

// DirectoryRole 按单位、关系方向和角色统计尚未结束的关系。
type DirectoryRole struct {
	Scheduled  int    `json:"scheduled"`
	Role       string `json:"role"`
	Holder     bool   `json:"holder"`
	Count      int    `json:"count"`
	Candidates int    `json:"candidates"`
}

// PartyDirectory 是名录的展示资料。CompanyIDs 包含历史关联，不能把已停用的我方单位当成可另登资料的外部单位。
type PartyDirectory struct {
	Roles                                                                 []DirectoryRole
	Candidates                                                            int
	CompanyIDs, ActiveCompanyIDs, Numbers, Partners, PendingRoles, Issues []string
	CompanyID, CommonName, EnglishName, Country, City, Relationship       string
	CustomerAccounts, SupplierAgreements, Cooperating, Scheduled          int
	LastChangedAt                                                         time.Time
	LastChangedBy                                                         string
	Logo                                                                  *domain.ProfileLogo
}

// BusinessPartyRow 是业务参与方身份本体目录上列的一行：一个角色中立的参与方身份的最新
// 登记修订。
//
// 它与 GroupLegalEntityRow、PartyRelationshipRow 并列而不是并入任一方：法人册上列的是
// 「谁是责任法人」，关系册上列的是「谁与谁有什么关系」，而一个参与方**既可以不是法人、
// 也可以不在任何关系里**——被停用的那种恰恰如此。少了本册，身份生命周期的`已登记`与
// `已停用`两格在管理台没有实例可显，而本票标题那个生命周期就变成不可观察的
// （票 admin-remainder-mechanism-batch/01 的补格裁定）。
//
// Status 与停用两件的判据同 GroupLegalEntityRow：装载时点导出，零时刻不兼作「没停用」。
// 名称就在本册行上，不必左连接——法人与关系两册才需要连过来取名。
//
// Categories 是装载时点的类别（ADR-0378 决定三），与 Status 同一口径：domain.PartyCategoriesAt 的 SQL 镜像，词取
// domain.PartyCategoryWords，照词表次序，永不为空。RelationshipCounts 是它名下在用关系的段数，只是行数、不带判断。
// 行上不带导出它们的那几本册的事实，要别的时点的调用方自己去读。
type BusinessPartyRow struct {
	Directory         PartyDirectory
	TenantID          string
	PartyID           string
	PartyName         string
	Status            string
	Revision          int
	Basis             string
	EffectiveFrom     time.Time
	DeactivatedAt     time.Time
	DeactivationBasis string
	HasDeactivation   bool
	RegisteredAt      time.Time
	Categories        []string
	// ServiceCategories 是此刻生效的那一版参与方资料上登的服务类型，照 domain.PartyServiceCategoryWords 的次序；没登即空。
	ServiceCategories  []string
	RelationshipCounts PartyRelationshipCounts
	// LeadContact 与 ContactCount 取自此刻生效的那一版参与方资料：名录上摆给人打电话、发邮件的那一位，以及一共登了几位。
	// 优先日常联系、商务、其他主要联系人，最后按登记顺序。没有生效的资料或没登联系人时
	// HasLeadContact 为假、ContactCount 为零。
	LeadContact    PartyLeadContact
	HasLeadContact bool
	ContactCount   int
	// HeldToward 是它担任角色所面对的各方（在用关系的相对方，去重）：一共几家，以及按名称排的头几家的名称。段数回答
	// 「有几段关系」，这一格回答「对谁」——同一方可以有几段不同角色的关系，所以家数不等于段数。
	HeldToward PartyRelationshipCounterparties
	BusinessPartyIdentificationRow
}

// PartyLeadContact 是名录行上摆的那一位联系人；电话与邮箱各自可缺。
type PartyLeadContact struct {
	Name  string
	Phone string
	Email string
}

// PartyRelationshipCounterparties 是一个参与方担任角色所面对的各方：Parties 是去重后的家数，Names 至多带头几家的名称
// （名称查不到的带参与方标识），多出来的只算进家数。
type PartyRelationshipCounterparties struct {
	Parties int
	Names   []string
}

// PartyRelationshipCounts 是一个业务参与方名下在用（候选或已生效）关系的段数，按它站在哪一侧分：作为持有方（它对别人
// 担任角色）与作为相对方（别人对它担任角色）。
type PartyRelationshipCounts struct {
	AsHolder       RelationshipTally
	AsCounterparty RelationshipTally
}

// RelationshipTally 是一侧的段数：Live 是在用的，Candidate 是其中候选（待确认）的。
type RelationshipTally struct {
	Live      int
	Candidate int
}

// GroupLegalEntityRow 是集团与法人目录上列的一行：一个责任法人的最新登记修订，连同
// 其参与方身份的名称转写。
//
// Status 是装载时点对生命周期事实的导出（domain.IdentityLifecycle.StatusAt 的 SQL
// 镜像）：REGISTERED / EFFECTIVE / DEACTIVATED。停用两件只在 HasDeactivation 为真时
// 有意义，判据同 ServiceProductCatalogueRow.HasEffectiveEnd——零时刻是合法时刻，
// 不拿零值兼作「没停用」。
//
// PartyName 从参与方册的最新修订左连接转写；参与方册上查无此人时 HasPartyName 为假
// ——那是写入用例把门失败才会出现的悬空引用，目录如实上列不遮掩。
type GroupLegalEntityRow struct {
	TenantID          string
	LegalEntityID     string
	PartyID           string
	PartyName         string
	HasPartyName      bool
	Status            string
	Revision          int
	Basis             string
	EffectiveFrom     time.Time
	DeactivatedAt     time.Time
	DeactivationBasis string
	HasDeactivation   bool
	RegisteredAt      time.Time
	// 身份层（ADR-0145 决定一）：HasIdentityLayer 为假即这笔修订登记于本格落地之前，国家与号两格都没有，
	// 零值不兼作「国家为空」。IdentityCorrectionBasis 只在 HasIdentityCorrection 为真时有意义。
	HasIdentityLayer        bool
	RegistrationCountry     string
	LifetimeNumbers         []LifetimeRegistrationNumberRow
	HasIdentityCorrection   bool
	IdentityCorrectionBasis string
}

// LifetimeRegistrationNumberRow 是目录与修订历史上列的一个终身注册号：按目录里哪一类登记，以及号本身。
type LifetimeRegistrationNumberRow struct {
	TypeCode string
	Number   string
}

// PartyRelationshipRow 是业务参与方目录上列的一行：一段参与方关系的最新登记修订。
// 双方名称从参与方册左连接转写（HasHolderName/HasCounterpartyName 判据同上）。
// Status 是登记进来的关系状态事实（CANDIDATE/EFFECTIVE/EXPIRED/REVOKED/SUPERSEDED），
// 不随装载时钟走——关系是否还在有效区间内由消费方对区间判断，目录不代答。
type PartyRelationshipRow struct {
	ApprovalReference   string
	ApprovedAt          *time.Time
	Category            string
	TenantID            string
	RelationshipID      string
	Revision            int
	HolderID            string
	HolderName          string
	HasHolderName       bool
	CounterpartyID      string
	CounterpartyName    string
	HasCounterpartyName bool
	Role                string
	Scope               string
	Basis               string
	Status              string
	EffectiveStartsAt   time.Time
	EffectiveEndsAt     time.Time
	HasEffectiveEnd     bool
	EndedAt             time.Time
	HasEnd              bool
	EndBasis            string
	SuccessorID         string
	RegisteredAt        time.Time
	// RegisteredBy 是登记这一笔的操作者引用（domain.registrantMark）；空串即未记录——本格落地之前的行与受控命令登记的行。
	RegisteredBy string
}

// PartyIdentityCatalogueRead 是参与方身份目录的伴生列表读端口（ADR-0077）：管理台
// group-legal-entities 与 business-parties 两页的供数面。
//
// 它与 CommercialRelationCatalogueRead 分开：那边装的是商业关系的**载体**（合同、
// 协议——版本化商业对象），这边装的是**参与方身份与关系**（登记→生效→停用的身份
// 生命周期）。两类册子的行形状、状态代数与修订轴都不同，并进去 kind 参数就开始说谎。
//
// 上列对象是**最新修订**而不是全部修订：目录回答「这个租户今天有哪些身份、各处哪格」，
// 修订史是登记册的证据面，不是目录的行。租户在签名上、Limit 非正拒，判据同 ServiceProductCatalogueRead；
// 各目录方法收端点按 BusinessPartyPages、GroupLegalEntityPages、PartyRelationshipPages 解出的查询对象，
// 答一页（ADR-0144），空册答空页。
//
// 证据面另有出口：嵌入的 LegalEntityRevisionHistoryRead 与 BusinessPartyRevisionHistoryRead 各按单个
// 法人 / 参与方展开全部修订，供同一页的详情抽屉。它们嵌在这里而不另立读口参数，因为读的是同一张表、
// 同一租户作用域、供的是同一页（读口参数跟着页走）；行形状不同、也没有页大小，所以各是另一个接口而不是
// 这里多出的方法。
type PartyIdentityCatalogueRead interface {
	LegalEntityRevisionHistoryRead
	BusinessPartyRevisionHistoryRead
	ListBusinessParties(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[BusinessPartyRow], error)
	ListGroupLegalEntities(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[GroupLegalEntityRow], error)
	ListPartyRelationships(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[PartyRelationshipRow], error)
}

// ServiceProductFormRegistry 是形态登记用例的持久化面：整册装载 + 形态写入。
// 它是 PublicationRegistry 的一个切面——形态登记不该持有 SaveVersion 等其他写口
// （判据同 CommercialPublicationView 那半边的分口理由），实现方仍是同一个登记册。
type ServiceProductFormRegistry interface {
	CommercialPublicationView
	SaveServiceProduct(
		ctx context.Context,
		product domain.ServiceProduct,
	) (ServiceProductSaveOutcome, error)
}

// MappingSaveOutcome 是一笔产品—渠道映射登记修订在持久化面的落点（ADR-0031 同款，
// 判据同 PartyRegistrySaveOutcome——映射不是身份，两册不共用一个落点类型）。
type MappingSaveOutcome uint8

const (
	MappingSaveOutcomeInvalid MappingSaveOutcome = iota
	MappingSaved
	MappingAlreadyRegistered
	MappingContentConflict
)

func (outcome MappingSaveOutcome) String() string {
	switch outcome {
	case MappingSaved:
		return "SAVED"
	case MappingAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case MappingContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// ProductChannelMappingRegistry 是产品—渠道映射登记册的持久化面（0016 迁移）：
// 键=租户+映射标识+修订，修订不可覆盖。
//
// LoadLatestMapping 取某映射的**最新修订**：写入用例靠它做修订连续性检查。
// found=false = 从未登记；读取失败走 error，不得折成 found=false（判据同
// PartyIdentityRegistry 的 Load*）。
type ProductChannelMappingRegistry interface {
	SaveMapping(
		ctx context.Context,
		registration domain.ProductChannelMappingRegistration,
	) (MappingSaveOutcome, error)
	LoadLatestMapping(
		ctx context.Context,
		tenant domain.TenantID,
		mapping domain.ProductChannelMappingID,
	) (domain.ProductChannelMappingRegistration, bool, error)
}

// ProductChannelMappingRow 是渠道产品目录上列的一行：一笔产品—渠道映射的最新登记
// 修订。
//
// Channels 为空列表即显式登记的“未配置”绑定——空数组只能经领域门的显式声明进册
// （domain.UnconfiguredChannelBinding），页面据此如实显示“未配置”，那不是数据缺件。
// 行上不带状态列：映射没有独立状态代数（CONTEXT 生命周期节），是否参与新的渠道
// 决策由消费方对区间判断，目录不代答——判据同 PartyRelationshipRow 的区间那条。
type ProductChannelMappingRow struct {
	TenantID            string
	MappingID           string
	Revision            int
	ProductObjectID     string
	ProductVersionLabel string
	Channels            []string
	Basis               string
	EffectiveStartsAt   time.Time
	EffectiveEndsAt     time.Time
	HasEffectiveEnd     bool
	RegisteredAt        time.Time
}

// ProductChannelMappingCatalogueRead 是渠道产品目录的伴生列表读端口（ADR-0077）：
// 管理台「产品与渠道」页的供数面。
//
// 它不并进 ServiceProductCatalogueRead：那边上列的是**版本壳**（服务产品版本的
// 身份、区间与生命周期状态），这边上列的是**登记册信封**（产品×渠道×区间的修订）。
// 行形状与修订轴都不同，并进去 kind 参数就开始说谎（判据同
// PartyIdentityCatalogueRead 的分立那条）。
//
// 租户在签名上、Limit 非正拒，判据同 ServiceProductCatalogueRead；ListProductChannelMappings 收端点按
// ProductChannelMappingPages 解出的查询对象，答一页（ADR-0144），空册答空页。
//
// 目录行只交最新一笔修订；同一张登记册上的整条修订链由嵌入的 ProductChannelMappingRevisionHistoryRead 按单个映射展开，
// 供同一页的详情抽屉——读的是同一张表、同一租户作用域、供的是同一页（读口参数跟着页走），所以嵌在这里，判据同
// PartyIdentityCatalogueRead 对两册修订历史的安排。
type ProductChannelMappingCatalogueRead interface {
	ProductChannelMappingRevisionHistoryRead
	ListProductChannelMappings(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ProductChannelMappingRow], error)
}

// ProductChannelMappingRevisionHistoryRead 是渠道产品目录详情抽屉的修订历史读口：按一个映射标识交回登记册上的全部修订，
// 行形状与目录行同一个 ProductChannelMappingRow（每一笔都是一份完整的登记信封：产品版本、渠道绑定、依据、区间）。
//
// 映射按修订推进，调整绑定或区间是翻旧插新而不是覆盖（CONTEXT 生命周期节），历史本来就在库里；目录只交最新一笔，
// 之前各笔得有一个读口交出来，页面才答得了「这条映射改过什么」。本口按修订号升序交出整条链，不带 LIMIT（修订链是要全部交出的
// 证据面）、不导出状态（映射没有独立状态代数，每一笔各有自己的区间，给历史上每一笔算「此刻的状态」会让被顶替的旧笔
// 各自显出一格状态）。租户在签名上；不在册的映射也答空列表，不答不存在，不泄露存在性（判据同两册身份修订历史）。
type ProductChannelMappingRevisionHistoryRead interface {
	ListProductChannelMappingRevisions(
		ctx context.Context,
		tenant domain.TenantID,
		mapping domain.ProductChannelMappingID,
	) ([]ProductChannelMappingRow, error)
}

// GrantSaveOutcome 是一次授权规则登记在持久化面的落点（ADR-0031 同款）：
// `已登记`是重放，`内容冲突`是同版本号携带不同授权内容——绝不覆盖。
type GrantSaveOutcome uint8

const (
	GrantSaveOutcomeInvalid GrantSaveOutcome = iota
	GrantSaved
	GrantAlreadyRegistered
	GrantContentConflict
)

func (outcome GrantSaveOutcome) String() string {
	switch outcome {
	case GrantSaved:
		return "SAVED"
	case GrantAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case GrantContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// ContractDelegationContentView 取已唯一选出的客户合同版本声明的全部合同委派（ADR-0116 Decision 二）。
//
// 分界同 CustomerContractContentView：委派是这份合同说的话，按拥有对象点读，不进整册与 ViewRevision
// ——一次与选择无关的委派改动不该把该范围全部在途解析判成已失效。found=false = 未声明（无父行）；
// 父行在场而零子行是坏声明（NewContractDelegationContent 拒零行），走 error，不得折成 found=false
// ——那会让消费方去催一份其实已经写坏的配置。读取失败同样走 error。本口不提供任何默认委派。
//
// 裁定不走本口：它按合同点读，而运营角色代录时请求上没有合同，只有所代客户、范围与时点——那一格
// 走 EffectiveContractDelegationView。本口服务的是读回核对与日后管理台按合同看委派。
//
// 租户显式入参，同本包其余端口（ADR-0003）。显式租户必须与拥有版本同一身份。
type ContractDelegationContentView interface {
	LoadContractDelegations(
		ctx context.Context,
		tenant domain.TenantID,
		contract domain.CommercialVersion,
	) (domain.ContractDelegationContent, bool, error)
}

// EffectiveContractDelegationView 按（租户+范围+业务时点）取回当时有效的合同委派，是裁定编排
// 解实际决定方的内部协作者（ADR-0116 Decision 三）。
//
// 它与 AuthorityGrantStore 分开：授权规则答「许不许」，委派答「谁替谁」，两问各有拥有对象
// （授权规则版本 / 客户合同版本），合成一口会让「客户没委派」与「租户没登记规则」在装载
// 面上撞成同一个空切片。空切片不是错误：交给 domain.Authorize 译 ErrDelegationAbsent。读取
// 失败上抛，不得折成空切片——那会把一次该重试的故障说成「客户没委派」。
//
// 委派方、动作与等级不在本口的键上：一次装载交回该范围该时点的全部有效委派，五维匹配由
// 领域做——判据只能有一处，与 LoadEffectiveGrants 把动作、法人、等级留给 Authorize 同理。
// 「有效」按折完所挂客户合同版本收尾的委派判，折法与授予同一处（ADR-0261 决定二）。
type EffectiveContractDelegationView interface {
	LoadEffectiveDelegations(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.CommercialScopeReference,
		at time.Time,
	) ([]domain.ContractDelegation, error)
}

// AuthorityGrantStore 是授权治理册的持久化面，也是裁定编排的内部协作者。
//
// LoadEffectiveGrants 按（租户+范围+业务时点）装载当时管得着的授权。空切片交给
// domain.Authorize 译`未配置`，本口不把空折成不允许。读取失败上抛，不得折成空切片。
// 「管得着」按折完所挂授权规则版本收尾的授予判（ADR-0261 决定一）：已退役那一版与截止点之后
// 的旧版不交出，交出的授予带着折进来的截止点，由 Authorize 再按同一判据判。
//
// 公开裁定口是应用层的 AdjudicateCommercialAuthorization，不在本接口上——消费方
// 不得绕过 Authorize 四格直接拿切片自己判。
type AuthorityGrantStore interface {
	LoadEffectiveGrants(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.CommercialScopeReference,
		at time.Time,
	) ([]domain.AuthorityGrant, error)
	SaveGrant(ctx context.Context, grant domain.AuthorityGrant) (GrantSaveOutcome, error)
}

// ServiceProductCatalogueRow 是服务产品目录上列的一行:一份已入册的服务产品版本,
// 连同它登记过的服务形态。
//
// 上列对象是**版本壳**而不是形态行(ADR-0077 通例下本上下文的对照结论):CONTEXT 把
// 目录对象定义为「服务产品版本——具有独立身份和适用范围的商业定义版本」,身份、范围、
// 区间与状态都在版本壳上;形态册只答「它是哪种服务形态」,且缺席是合法的(ADR-0050:
// 产品缺席不使解析退化)。只列形态行会让未登形态的已发布产品从目录上消失——目录以
// 缺席说谎。装载方向与 LoadForScope 同派:版本侧驱动,形态左连接。
//
// HasEffectiveEnd 为假即开放结束。用显式布尔而不是零值判断:零时刻是一个合法的
// 绝对时刻,拿它兼作「没有终点」会让补历史的区间读不出来。HasForm 同理:形态未登记
// 与登记了空形态必须可分辨,后者在库上进不来,前者是本行的常态。
//
// DeliveryConditions 是这一版声明过的产品层交付条件(0030,ADR-0133 决定四;票
// admin-write-faces/25 裁读回折进目录行),nil 即这一版没有交付条件——判据同 HasForm:
// 缺席是合法的常态,不拿零值兼作「没有」。
type ServiceProductCatalogueRow struct {
	ObjectID           string
	VersionLabel       string
	Scope              string
	Status             string
	EffectiveStartsAt  time.Time
	EffectiveEndsAt    time.Time
	HasEffectiveEnd    bool
	PublishedAt        time.Time
	Form               string
	HasForm            bool
	DeliveryConditions *DeliveryConditionCatalogueRow
	// DisplayName 是这一版给人看的名称。空串即没登记：不从对象标识翻译出来。
	DisplayName string
	// ScopeName 是适用范围这串字在名册里的叫法。空串即这串范围还没有叫法。
	ScopeName string

	// 收尾回显，含义同 SupplierAgreementCatalogueRow 的同名四格（ADR-0233 决定五）：原区间仍在 Effective* 两格，不被覆盖。
	SelectionEndsAt time.Time
	HasSelectionCut bool
	RetiredAt       time.Time
	Successor       string
}

// CommercialScopeName 是范围名册的一行。没有行就是这串范围还没有叫法。
type CommercialScopeName struct {
	Scope string
	Name  string
}

// LabelSaveOutcome 是名称登记的封闭结果。换叫法不覆盖。
type LabelSaveOutcome string

const (
	LabelSaved             LabelSaveOutcome = "SAVED"
	LabelAlreadyRegistered LabelSaveOutcome = "ALREADY_REGISTERED"
	LabelContentConflict   LabelSaveOutcome = "CONTENT_CONFLICT"
	LabelNotFound          LabelSaveOutcome = "NOT_FOUND"
)

// DeliveryConditionCatalogueRow 是目录行上可缺的一节:某一版(服务产品版本的产品层,或客户
// 合同版本的合同层)声明过的交付条件——允许的方式集合(按引用字面稳定序)、两条规则引用与
// 声明时刻。TightensObjectID / TightensVersion 只在合同层在场:所收紧的服务产品版本(库上
// 由 CHECK 按层钉住)。目录上列只呈现不重建领域对象,方式与规则引用照登记的字面转写。
type DeliveryConditionCatalogueRow struct {
	Methods             []string
	RecipientScopeRule  string
	ProofOfDeliveryRule string
	TightensObjectID    string
	TightensVersion     string
	DeclaredAt          time.Time
}

// ServiceProductCatalogueRead 是服务产品目录的伴生列表读端口(ADR-0077):管理台
// 「产品与渠道」页的供数面。它不拓宽 PublicationRegistry——扩写侧接口会拆全部
// 写侧测试替身,伴生读端口另立(与 OperationsProjectionRead 不并进 ProjectionStore
// 同一条理由)。
//
// 租户在方法签名上(ADR-0077 Decision 五):目录是租户内部对象,运营查阅的授权边界
// 只有租户。Limit 必须为正;每页多大由接入面按渠道契约裁决,读口只拒绝无意义的取值。
// ListServiceProducts 收端点按 ServiceProductPages 解出的查询对象,答一页(ADR-0144);空目录如实答空页
// (ADR-0077 Decision 四):空表本身就是内容,上列不形成判断。
//
// FindServiceProduct 按身份读回一行（ADR-0361）：身份是（租户、类别、对象、版本），范围不是键——
// 库上 commercial_version 的主键正是这四格。它是列表的投影而不是第二套转写：同一段取数多两格键
// 过滤，列表上那一行与按身份读回的那一行逐字段相同。不在册与别的租户同形，答 false 不答错——
// 跨租户不泄露存在性。
type ServiceProductCatalogueRead interface {
	ListServiceProducts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ServiceProductCatalogueRow], error)
	FindServiceProduct(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ServiceProductCatalogueRow, bool, error)
}

// AssembledRuleRow 是规则包正文里一条按分类归档的规则引用的上列转写。
type AssembledRuleRow struct {
	Category  string
	Reference string
}

// FinalRuleRow 是终局规则声明里一条「责任结果 → 终局分类」的上列转写。责任结果是
// 封闭四值(0013 库上 CHECK),读回集外取值即坏数据,由装载方上抛。
type FinalRuleRow struct {
	Outcome   string
	FinalKind string
}

// AcceptanceRulePackageRow 是接单规则包正文册(0014 父子两表)上列的一行:五维适用
// 性与按分类归档的规则引用。正文照上列,不参与选择——选包仍走版本壳(ADR-0059,
// 五维不进 ViewRevision),目录读它不改变这一点。
//
// 0013 的两族阶段内容声明(收寄资格、终局规则)也挂在这份规则包上,一并上列。两族
// 各带一个「壳在不在」的布尔,理由同 CustomerContractCatalogueRow.HasContent:无父行
// 是**未声明**,有父行零子行是**明确的空**,两者在空集合上撞成同一签名而恢复动作
// 相反。0013 自注写着领域要求「至少一行」子声明、SQL 表达不了,因此有父零子在内容
// 读口是坏数据——但目录上列不重建领域对象、不形成判断,照 ListAcceptanceRulePackages
// 既有那条注释的先例如实交回空集合,拦坏数据仍归内容读口。
//
// AllowedIntakeSources 与 IntakeQualificationRefs 不合成一栏:前者不允许空、后者允许
// 显式空(真没有硬资格),两栏的「空」含义不同,合并会把这个区别抹掉。
type AcceptanceRulePackageRow struct {
	ObjectID          string
	VersionLabel      string
	ServiceProduct    string
	Contract          string
	LegalEntity       string
	Scope             string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	DeclaredAt        time.Time
	Rules             []AssembledRuleRow

	HasIntakeQualification  bool
	AllowedIntakeSources    []string
	IntakeQualificationRefs []string

	HasFinalRules bool
	FinalRules    []FinalRuleRow

	VersionStanding
}

// VersionStanding 是策略目录里以正文为行的四册（接单规则包、商业价格政策、结算政策、信用政策）从所属版本带出来的几格。
// 解析按版本的范围收窄候选，退役与截止也只记在版本上：正文行自己说不出这一版此刻还参不参选。收尾那几格的含义同
// SupplierAgreementCatalogueRow 的同名四格（ADR-0233 决定五），原区间仍在各行的 Effective* 两格，不被覆盖。
type VersionStanding struct {
	VersionScope    string
	Status          string
	SelectionEndsAt time.Time
	HasSelectionCut bool
	RetiredAt       time.Time
	Successor       string
}

// PreAcceptanceControlRow 是接受前财务控制声明册上列的一行。拥有对象是**客户合同
// 版本**而不是第 5 类策略对象(`PAR-COM-15` 列在合同版本下,库上 object_kind CHECK
// 钉在 2)——ContractObjectID/ContractVersion 因此指名合同。NotApplicableBasis 只在
// `不适用`时携带,库上 CHECK 与 requirement 绑定,这里如实转写不补。
type PreAcceptanceControlRow struct {
	ContractObjectID   string
	ContractVersion    string
	Requirement        string
	NotApplicableBasis string
	DeclaredAt         time.Time
}

// PricePolicyRow 是商业价格政策册上列的一行:方向、方案绑定与政策自己的适用范围,连同
// 它声明过的计价口径(0022,左连接)。PlanDirection 与 BindingConversion 是发布当时保全的
// 答复与声明(ADR-0057),照列转写。
//
// HasCaliber 不能省:口径随正文同笔登记是发布编排的纪律,但 0010 早于 0022 存在,历史上
// 只有正文没有口径的行是合法状态。口径各字段只在 HasCaliber 为真时有意义;其中
// TaxClassification 只在含税/未税时在场、汇率三格只在 HasFx 为真时在场——两处缺席都是口径
// 说出的真话,不是缺件,与库上 CHECK 同形。
//
// HistoricalVolumetricFactor 是 0041 迁移之前销售方向政策登下的体积系数引用,原样留册、读面
// 透出但**不参与计价**(体积系数是价卡内容,ADR-0260 决定二);0041 之后任何方向都登不进新值,
// 所以这一格只在历史行上非空。读面照实标出而不是抹掉,是让看册的人知道那一版政策当年声明过
// 什么、而计价从来没有读它。
type PricePolicyRow struct {
	ObjectID          string
	VersionLabel      string
	Direction         string
	PlanRef           string
	PlanDirection     string
	BindingConversion string
	PolicyScope       string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	RegisteredAt      time.Time

	HasCaliber                 bool
	TaxDisposition             string
	TaxClassification          string
	HistoricalVolumetricFactor string
	HasFx                      bool
	FxQuoteType                string
	FxAsOfSemantics            string
	FxAsOfPolicyVersion        string
	CaliberRegisteredAt        time.Time

	VersionStanding
}

// SettlementPolicyRow 是结算政策册上列的一行:方式与六维适用范围平铺(ADR-0044)。
type SettlementPolicyRow struct {
	ObjectID          string
	VersionLabel      string
	Method            string
	LegalEntity       string
	Counterparty      string
	ContractLabel     string
	ChargeScope       string
	Currency          string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	RegisteredAt      time.Time

	VersionStanding
}

// CreditPolicyRow 是信用政策册上列的一行：责任法人、权限等级、费用类型、额度与区间。
//
// 额度两格恰一在场（库上 CHECK 钉住），HasAmount 为真读 LimitMinor、为假读 LimitRatioBasisPoints；
// 不设「两者皆无」的第三态，读回两空或两满即坏数据，由装载方上抛。用显式布尔而不是拿零值兼作
// 「不在场」：零额度是合法的商业声明。
type CreditPolicyRow struct {
	ObjectID              string
	VersionLabel          string
	LegalEntity           string
	AuthorityLevel        string
	ChargeType            string
	HasAmount             bool
	LimitMinor            int64
	LimitRatioBasisPoints int64
	// RatioBase 是比例行声明的基数原词（ADR-0129）；金额行与 0029 之前登进去的未声明存量比例行为空串。
	RatioBase         string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	RegisteredAt      time.Time

	VersionStanding
}

// AsOfPolicyRow 是时点锚声明册上列的一行:某接单规则包版本为某类下游判断声明的
// 时点语义与政策版本。它不存时点值本身——取值由消费方逐项形成,目录照实转写。
type AsOfPolicyRow struct {
	RulePackageObjectID string
	RulePackageVersion  string
	JudgmentType        string
	SemanticsRef        string
	PolicyVersion       string
	DeclaredAt          time.Time
}

// CancellationAuthorityRow 是取消授权目录里的一行:某种请求方格被允许取消,依据
// 哪条规则。请求方是封闭二值(0013 库上 CHECK),读回集外取值即坏数据,由装载方上抛。
type CancellationAuthorityRow struct {
	Party         string
	RuleReference string
}

// AuthorizationRuleRow 是授权规则目录上列的一行:一份已入册的授权规则版本壳,连同
// 挂在它上面的取消授权目录(0013)。
//
// **缺一行不等于缺一份。** 这一族的三态比别处多一层,照 CancellationAuthorityContent
// 的规矩:目录壳缺席是**未声明**;壳在而某个请求方格没有行,是这份目录说出的真话
// (此授权规则下该请求方不许取消),不是配置缺件;壳在而一行都没有才是缺件——领域
// 要求至少一行,SQL 表达不了,因此那是坏数据。上列不重建领域对象、不形成判断,照
// ListAcceptanceRulePackages 既有那条注释的先例如实交回空集合,拦坏数据仍归内容读口。
//
// 因此消费方不能拿「数组里没有 CUSTOMER」直接当「未声明」:那两件事的恢复动作相反,
// 分它们要看 HasCancellationAuthority。DeclaredAt 同理只在该布尔为真时有意义。
type AuthorizationRuleRow struct {
	ObjectID          string
	VersionLabel      string
	Scope             string
	Status            string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	PublishedAt       time.Time

	HasCancellationAuthority bool
	DeclaredAt               time.Time
	CancellationAuthorities  []CancellationAuthorityRow

	// PricePolicyID 是这一版指名的商业价格政策，给价卡做方向授权用；空即这一版不给价卡授权。
	PricePolicyID string

	// 这一版带的授予（授予册与版本同主键，至多一行）。HasGrant 为假即这一版没有授予，Grant 各格无意义。
	HasGrant bool
	Grant    AuthorityGrantRow

	// 收尾回显，含义同 SupplierAgreementCatalogueRow 的同名四格（ADR-0233 决定五）：原区间仍在 Effective* 两格，不被覆盖。
	SelectionEndsAt time.Time
	HasSelectionCut bool
	RetiredAt       time.Time
	Successor       string
}

// AuthorityGrantRow 是授权规则版本上那条授予的上列转写：做哪个动作、授给哪个法人名下的哪个等级、在哪个范围与区间。
// 动作是领域封闭集的原词；等级是租户登记的串，目录照实转写。
type AuthorityGrantRow struct {
	Action            string
	LegalEntity       string
	Level             string
	Scope             string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
}

// ClaimDeadlineRow 是客户服务规则正文里一条索赔期限的上列转写：种类（封闭三值，0023 库上
// CHECK）× 索赔类型（空串即管全部类型，只有首次索赔期限会点名某一种）× 起算事件引用 × 整数天 × 日历引用。天数是租户登记的
// 取值，目录照实转写。
type ClaimDeadlineRow struct {
	Kind         string
	ClaimKind    string
	StartEvent   string
	DurationDays int
	Calendar     string
}

// MinimumMaterialsRow 是客户服务规则正文里一种索赔类型的最低材料清单的上列转写。清单至少
// 一项由写入把守（0023 逐条成行，没有条目行就没有这一类），目录不重建领域对象、如实转写。
type MinimumMaterialsRow struct {
	ClaimKind string
	Materials []string
}

// ClaimCompensationRow 是客户服务规则正文里一行赔付规则的上列转写：索赔类型（空串即管全部类型）× 按什么价值赔 × 比例 × 免赔与
// 上限 × 退运费比例。比例是万分比，金额是 Currency 的最小单位，零即没有这一项。
type ClaimCompensationRow struct {
	ClaimKind                string
	Basis                    string
	RatioBasisPoints         int64
	Currency                 string
	DeductibleMinor          int64
	ParcelCapMinor           int64
	KilogramCapMinor         int64
	FreightRefundBasisPoints int64
}

// CustomerServiceRuleRow 是客户服务规则目录上列的一行：一份已入册的客户服务规则版本壳，
// 连同它登记过的正文（0023，ADR-0104）。
//
// 上列对象是版本壳，判据同 AuthorizationRuleRow：壳可先入册，正文随发布登记，只列正文行会让
// 未登正文的已发布规则版本从目录上消失——而「壳在、正文不在」恰是 visibility-exception 点读答
// 未登记、两维停在未决的那个状态，目录必须让它可见（票 pc-gaps/05：本票漏了什么都不会红）。
// HasContent 因此不能省，也不能拿任一正文字段的零值兼作它；正文各字段只在 HasContent 为真时
// 有意义。ServiceProduct 与 CustomerContract 恰一在场（库上 CHECK 钉住），不设「两者皆无」的
// 第三态，读回两空或两满即坏数据，由装载方上抛。三项清单可各自为空——「这一版对期限无客户
// 差异」是正文说出的真话；三项合起来至少一项由写入把守，目录如实转写不判。
type CustomerServiceRuleRow struct {
	ObjectID          string
	VersionLabel      string
	Scope             string
	Status            string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	PublishedAt       time.Time

	HasContent       bool
	ServiceProduct   string
	CustomerContract string
	ResponsibleParty string
	RuleScope        string
	RegisteredAt     time.Time
	ClaimDeadlines   []ClaimDeadlineRow
	MinimumMaterials []MinimumMaterialsRow
	Compensations    []ClaimCompensationRow

	// 收尾回显，含义同 SupplierAgreementCatalogueRow 的同名四格（ADR-0233 决定五）：原区间仍在 Effective* 两格，不被覆盖。
	SelectionEndsAt time.Time
	HasSelectionCut bool
	RetiredAt       time.Time
	Successor       string
}

// PreAcceptanceControlItemRow 是接受前财务控制策略正文里一项控制的上列转写：种类与失败处置
// （各是封闭集，0024 库上 CHECK）× 费用范围引用 × 判断顺序 × 责任引用。目录不重建领域对象，
// 照实转写；行已按判断顺序取回。字段名照 domain.PreAcceptanceControlItem 的访问器（Kind /
// FailureDisposition），与 ClaimDeadlineRow 同一取法；受控批文与读面 JSON 用的那套词
// （control / onFailure）留在传输层。
type PreAcceptanceControlItemRow struct {
	Kind               string
	ChargeScope        string
	EvaluationOrder    int
	FailureDisposition string
	Responsibility     string
}

// PreAcceptanceFinancialControlPolicyRow 是接受前财务控制策略目录上列的一行：一份已入册的策略
// 版本壳，连同它登记过的正文（0024，ADR-0115）。
//
// 上列对象是版本壳，判据同 CustomerServiceRuleRow：壳可先入册、正文随发布登记，只列正文行会让
// 未登正文的已发布策略版本从目录上消失——而「壳在、正文不在」恰是 settlement-accounting 点读答
// `未配置`的那个状态，也是票 admin-write-faces/06 立票时「发布成功后管理台找不到它」的那个状态，
// 目录必须让它可见。HasContent 因此不能省，也不能拿 Controls 为空兼作它：领域要求至少一项，
// 有父行而零子行是坏数据，拦它归内容读口，目录如实转写不判。正文各字段只在 HasContent 为真时
// 有意义。
type PreAcceptanceFinancialControlPolicyRow struct {
	ObjectID          string
	VersionLabel      string
	Scope             string
	Status            string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	PublishedAt       time.Time

	HasContent         bool
	JointPassCondition string
	RegisteredAt       time.Time
	Controls           []PreAcceptanceControlItemRow

	// 收尾回显，含义同 SupplierAgreementCatalogueRow 的同名四格（ADR-0233 决定五）：原区间仍在 Effective* 两格，不被覆盖。
	SelectionEndsAt time.Time
	HasSelectionCut bool
	RetiredAt       time.Time
	Successor       string
}

// CommercialPolicyCatalogueRead 是商业策略目录的伴生列表读端口(ADR-0077):管理台
// commercial-policies 页的供数面,策略种类是封闭集,每种一个方法。
//
// 册子逐一列出:接单规则包正文(0014)、接受前财务控制声明(0007)、商业价格政策(0010)、
// 结算政策(0011)、时点锚声明(0005)、授权规则与它的取消授权目录(0013)、信用政策正文
// (0020)、客户服务规则版本与它的正文(0023)、接受前财务控制策略版本与它的正文(0024)。
// 没有正文册的对象类别不预留方法——预留一个空方法就是替租户拟一种它还没有的册子;正文表
// 落库时按封闭集扩方法,不开通用口。
//
// 租户在签名上、Limit 非正拒、空册答空页,判据同 ServiceProductCatalogueRead;每个 List… 收端点按
// 本种声明(AcceptanceRulePackagePages 等，每种 kind 一份)解出的查询对象,答一页(ADR-0144)。
// 各册行内自带的对象/版本标识只是引用转写,读口不跨表拼接版本壳——策略种类间不串,
// 每个方法只读自己那张册子。
//
// 有自己版本的册子各配一个按身份读回的 Find…（ADR-0361），判据同 FindServiceProduct：列表的投影，
// 同一段取数多两格键过滤。接受前财务控制声明（0007）与时点锚声明（0005）没有自己的版本——它们
// 挂在客户合同版本 / 接单规则包版本下，身份是拥有者的——所以不配 Find：给它们配一个就是替一份
// 声明造一个它没有的版本身份。
type CommercialPolicyCatalogueRead interface {
	ListAcceptanceRulePackages(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[AcceptanceRulePackageRow], error)
	ListPreAcceptanceControls(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[PreAcceptanceControlRow], error)
	ListPricePolicies(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[PricePolicyRow], error)
	ListSettlementPolicies(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[SettlementPolicyRow], error)
	ListAsOfPolicyDeclarations(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[AsOfPolicyRow], error)
	ListAuthorizationRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[AuthorizationRuleRow], error)
	ListCreditPolicies(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CreditPolicyRow], error)
	ListCustomerServiceRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CustomerServiceRuleRow], error)
	ListPreAcceptanceFinancialControlPolicies(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[PreAcceptanceFinancialControlPolicyRow], error)

	FindAcceptanceRulePackage(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (AcceptanceRulePackageRow, bool, error)
	FindPricePolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (PricePolicyRow, bool, error)
	FindSettlementPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (SettlementPolicyRow, bool, error)
	FindAuthorizationRule(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (AuthorizationRuleRow, bool, error)
	FindCreditPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (CreditPolicyRow, bool, error)
	FindCustomerServiceRule(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (CustomerServiceRuleRow, bool, error)
	FindPreAcceptanceFinancialControlPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (PreAcceptanceFinancialControlPolicyRow, bool, error)
}

// ControlBindingRow 是一份客户合同正文里对某个费用范围的财务控制约定的上列转写。
// 指名策略与显式不适用恰有一个在场(库上 CHECK 钉住,两列同空的行进不来),因此这里
// 不设「两者皆无」的第三态:读回两空即坏数据,由装载方上抛。
type ControlBindingRow struct {
	ChargeScope          string
	PolicyID             string
	InapplicabilityBasis string
}

// CustomerContractCatalogueRow 是客户与合同目录上列的一行:一份已入册的客户合同
// 版本壳,连同它登记过的正文与按费用范围的控制约定。
//
// 上列对象是版本壳,判据同 ServiceProductCatalogueRow:身份、范围、区间与状态都在
// 壳上,正文缺席是合法的。
//
// HasContent 不能省,也不能拿 len(Bindings) 兼作它。0012 迁移把这条写进了表形:
// **无正文行 = 正文未登记**,**有正文行零绑定 = 明确的空约定**——后者是合同已登记
// 且对任何费用范围都没作约定,与前者的恢复动作完全不同(前者去登记正文,后者无事
// 可做)。两态在「零绑定」上撞成同一个可观察签名,只有这个布尔分得开。
// RulePackageID 同理只在 HasContent 为真时有意义;正文行上它也可缺(0048,ADR-0376 决定三:多产品合同不指名),空串即没指名。
// DeliveryConditions 是这一版的合同层交付条件(0030,票 admin-write-faces/25),nil 即这一版
// 没有合同层声明;它与 0012 正文是两层、各自可缺,不拿一层的在场推另一层。
type CustomerContractCatalogueRow struct {
	ObjectID          string
	VersionLabel      string
	Scope             string
	Status            string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	PublishedAt       time.Time
	RulePackageID     string
	// CustomerAccountID 是这份合同指名的货主客户账户(正文一格,0037;ADR-0177 决定一)。空串即这一版没有这一格——
	// 要么正文未登记,要么是 0037 之前写下、没法补的旧行;目录如实交回空,不猜一个账户。
	CustomerAccountID string
	// ServiceProductIDs 是合同写明的可用产品，按标识排；nil 即这一版没写，不限产品。
	ServiceProductIDs  []string
	DeclaredAt         time.Time
	HasContent         bool
	Bindings           []ControlBindingRow
	DeliveryConditions *DeliveryConditionCatalogueRow
	// SellPriceArrangement 是这一版的销售价格约定（0049；ADR-0380 决定一），nil 即这一版合同没有销售价格约定——加这一层之前
	// 发布的合同都是这一种。目录如实交回 nil，不补默认，也不拿空列表顶。
	SellPriceArrangement *SellPriceArrangementCatalogueRow

	// 收尾回显，含义同 SupplierAgreementCatalogueRow 的同名四格（ADR-0233 决定五）：原区间仍在 Effective* 两格，不被覆盖。
	SelectionEndsAt time.Time
	HasSelectionCut bool
	RetiredAt       time.Time
	Successor       string
	// SigningEvidenceRegistered 说这一版旁边有没有至少一条签署证据。目录用一次 EXISTS 查出，不另查一趟。
	SigningEvidenceRegistered bool
}

// SellPriceArrangementCatalogueRow 是一份客户合同版本的销售价格约定在目录上的转写。Sources 按合同声明的顺序，
// 不按范围名排——顺序就是取价的先后；NoSellPriceBasis 非空即合同显式声明不计销售价，此时 Sources 为空。两格恰有
// 一个在场，读回两者皆有或皆无即坏数据，由装载方上抛。
type SellPriceArrangementCatalogueRow struct {
	Sources          []string
	NoSellPriceBasis string
	DeclaredAt       time.Time
}

// SupplierClaimLimitRow 是供应商协议责任条款里一行索赔期限的上列转写：索赔类型（空串即管全部类型）× 从哪天数起 × 通知天数（零即
// 没约定要先通知）× 正式提出天数 × 日历引用 × 做到哪一步算提出。
type SupplierClaimLimitRow struct {
	ClaimKind  string
	StartsFrom string
	NoticeDays int
	ClaimDays  int
	Calendar   string
	CountsWhen string
}

// SupplierAgreementCatalogueRow 是供应商协议目录上列的一行:一份已入册的供应商
// 商业协议版本壳,连同它登记过的正文(供应商、责任法人、采购定价方案、协议自己的
// 适用范围与区间,0021)。
//
// 上列对象是版本壳,判据同 CustomerContractCatalogueRow:身份、范围、区间与状态都在
// 壳上,正文缺席是合法的——壳可先入册,正文随发布登记。HasContent 因此不能省,也不能
// 拿任一正文字段的零值兼作它;正文各字段只在 HasContent 为真时有意义。方向不在行上:
// 领域里恒为 BUY、库上不成列,列一个常量等于为同一件事立第二个口径。
type SupplierAgreementCatalogueRow struct {
	Events      []SupplierDecision
	Profile     *domain.AgreementProfile
	Submitter   string
	SubmittedAt *time.Time
	Approver    string
	ApprovedAt  *time.Time
	Publisher   string

	ObjectID          string
	VersionLabel      string
	Scope             string
	Status            string
	EffectiveStartsAt time.Time
	EffectiveEndsAt   time.Time
	HasEffectiveEnd   bool
	PublishedAt       time.Time

	HasContent   bool
	Supplier     string
	LegalEntity  string
	PurchasePlan string
	// AdditionalPurchasePlans 是 PurchasePlan 之外另约定的采购价卡，按声明顺序；没约定或没有正文时为空。
	AdditionalPurchasePlans []string
	// ChargeConditions 是正文里的收费发生条件，按原因排序；这一版一个原因都没声明时为空。运输履约形成发生项时按它判，
	// 列出来是让配置的人看得见哪份协议还没声明「实际履约」——没声明的协议之下，段采用了委托也只答`未配置`。
	ChargeConditions []SupplierAgreementChargeConditionRow
	// ClaimLimits 与 Compensations 是责任条款的两张表，按索赔类型排；没约定时为空。
	ClaimLimits                []SupplierClaimLimitRow
	Compensations              []ClaimCompensationRow
	AgreementScope             string
	AgreementEffectiveStartsAt time.Time
	AgreementEffectiveEndsAt   time.Time
	HasAgreementEffectiveEnd   bool
	RegisteredAt               time.Time

	// 收尾（ADR-0233）：HasSelectionCut 时 SelectionEndsAt 是壳上最新一条区间更正的终点，此后按版本点读答未生效；Successor
	// 非空时这一版已同起点退役，自 RetiredAt 起让位给它（Status 同时是`已退役`）。原区间仍在 Effective* 两格。
	SelectionEndsAt time.Time
	HasSelectionCut bool
	RetiredAt       time.Time
	Successor       string
	// SigningEvidenceRegistered 说这一版旁边有没有至少一条签署证据。目录用一次 EXISTS 查出，不另查一趟。
	SigningEvidenceRegistered bool
}

// SupplierAgreementChargeConditionRow 是协议对一个发生原因的声明：计费时带数量形，不计费时数量形为空。
type SupplierAgreementChargeConditionRow struct {
	Reason       string
	Charged      bool
	QuantityForm string
}

// CommercialRelationCatalogueRead 是商业关系载体目录的伴生列表读端口(ADR-0077):
// 管理台 party-contracts 与 supplier-agreements 两页的供数面。
//
// 它与 CommercialPolicyCatalogueRead 分开而不并入,因为两者装的不是一类东西:那边
// 是**策略**(接单规则包、财务控制、价格、结算、时点锚),这边是**商业关系的载体**
// (客户合同、供应商协议)。合同不是一种策略——把它并进去,那个读口连同它对外的
// `kind` 参数就开始说谎,而端点路径是对外契约的一部分,日后改的代价比现在分开大。
//
// 两类各一个方法,不开按 object_kind 传参的通用口:通用口会让「本上下文支持哪几类
// 目录查阅」从代码里读不出来,而那正是封闭集要表达的东西(判据同
// CommercialPolicyCatalogueRead 的「正文表落库时按封闭集扩方法」)。
//
// 租户在签名上、Limit 非正拒,判据同 ServiceProductCatalogueRead;合同与协议的列表方法各收端点按
// CustomerContractPages、SupplierAgreementPages 解出的查询对象,答一页(ADR-0144),空册答空页。
//
// 两类各配一个按身份读回的 Find…（ADR-0361），判据同 FindServiceProduct：列表的投影，同一段取数
// 多两格键过滤，不在册与别的租户同形。
type CommercialRelationCatalogueRead interface {
	ListCustomerContracts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CustomerContractCatalogueRow], error)
	ListSupplierAgreements(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[SupplierAgreementCatalogueRow], error)
	FindCustomerContract(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (CustomerContractCatalogueRow, bool, error)
	FindSupplierAgreement(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (SupplierAgreementCatalogueRow, bool, error)
}

// ChannelAccountUseSaveOutcome 是一笔账号使用授权登记修订在持久化面的落点（ADR-0031
// 同款）。它不与 MappingSaveOutcome 共用：判据虽同，但两册各自演进，共用一个类型会让
// 其中一册日后多出一格时另一册被迫认它。
type ChannelAccountUseSaveOutcome uint8

const (
	ChannelAccountUseSaveOutcomeInvalid ChannelAccountUseSaveOutcome = iota
	ChannelAccountUseSaved
	ChannelAccountUseAlreadyRegistered
	ChannelAccountUseContentConflict
)

func (outcome ChannelAccountUseSaveOutcome) String() string {
	switch outcome {
	case ChannelAccountUseSaved:
		return "SAVED"
	case ChannelAccountUseAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case ChannelAccountUseContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// ChannelAccountUseAuthorizationRegistry 是渠道账号使用授权登记册的持久化面（0018 迁移，
// ADR-0093）：键=租户+登记标识+修订，修订不可覆盖，撤销以新修订追加。
//
// LoadLatest 取某笔授权的**最新修订**：写入用例靠它做修订连续性检查，也靠它拿到前一修订
// 交给 domain 的 Succeed——后继修订不得改换账号或授权双方，那条主键守不住。
// found=false = 从未登记；读取失败走 error，不得折成 found=false（判据同
// ProductChannelMappingRegistry.LoadLatestMapping）。
//
// LoadAuthorizedAccountUse 按**渠道账号**而非登记标识发问，服务的是另一条路：委托接受与
// 面单交易在形成新交易时必须独立校验当前授权，不复用委托接受时的快照（CONTEXT）。同一个
// 账号可以先后授给不同的被授权人，因此它交回列表而不是单值——判「此刻这一方许不许用」是
// 调用方拿 domain 的 AllowsUseAt 对时点做的事，登记册不代答，那样会把一份会过期的推导
// 固化在读口上。
type ChannelAccountUseAuthorizationRegistry interface {
	SaveChannelAccountUse(
		ctx context.Context,
		registration domain.ChannelAccountUseAuthorizationRegistration,
	) (ChannelAccountUseSaveOutcome, error)
	LoadLatest(
		ctx context.Context,
		tenant domain.TenantID,
		authorization domain.ChannelAccountUseAuthorizationID,
	) (domain.ChannelAccountUseAuthorizationRegistration, bool, error)
	LoadAuthorizedAccountUse(
		ctx context.Context,
		tenant domain.TenantID,
		account domain.ChannelAccountID,
	) ([]domain.ChannelAccountUseAuthorizationRegistration, error)
}
