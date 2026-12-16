// 参与方与商业目录查阅词表。kind 取值与传输层封闭集同词;中文取 CONTEXT 原词。

import type { CommercialPolicyKind, CommercialRegistrationKind } from './api';
import { labelFor } from '../../vocabulary/status';
import { priceDirectionLabels } from '../../vocabulary/price-card';

// 服务形态封闭集今天两格。LABEL_CHANNEL_SERVICE 此前在这里列过又被撤下,因为那时服务端
// 产生不出来:domain.ServiceProductForm 只认 NETWORK_SERVICE,填进快照会被受理门拒绝。
// ADR-0088 把 PAR-COM-12 由范围裁剪改为纳入,领域封闭集与迁移 CHECK(0017 放宽 0008 立下的
// service_product_form_closed)都已扩到两格,这一格因此装回来——**撤下时那条纪律照旧成立**:
// 词表与同屏那句提示必须一起改,一格词表配一句「只有一格」的提示会让操作者照读面填、
// 而回来的是拒绝。
export const serviceFormLabels: Record<string, string> = {
  NETWORK_SERVICE: '网络服务产品',
  LABEL_CHANNEL_SERVICE: '面单渠道服务',
};

// 状态词表都是用语词典（vocabulary/status.ts）的薄包装：词与色调只在词典一处定义，这里只留本册会出现的码，让筛选项、
// 类型派生与 codeFilterOptions 有一张封闭的键表可用。
export const commercialStatusLabels: Record<string, string> = statusTable(['DRAFT', 'PUBLISHED', 'EFFECTIVE', 'EXPIRED', 'CUT_OFF', 'RETIRED', 'SUPERSEDED']);

function statusTable<Code extends string>(codes: readonly Code[]): Record<Code, string> {
  return Object.fromEntries(codes.map((code) => [code, labelFor(code)])) as Record<Code, string>;
}

export const policyKindLabels: Record<CommercialPolicyKind, string> = {
  ACCEPTANCE_RULE_PACKAGE: '接单规则包',
  PRE_ACCEPTANCE_CONTROL: '接受前财务控制',
  PRICE_POLICY: '商业价格政策',
  SETTLEMENT_POLICY: '结算政策',
  // PC CONTEXT 全名「接受判断时点选择策略」；册按钮上取短名，全名在册说明里。
  AS_OF_POLICY: '接受判断时点策略',
  AUTHORIZATION_RULE: '授权规则',
  CREDIT_POLICY: '信用政策',
  // 与「接受前财务控制」是两本册不是一本的两个名字：那一本列合同的「要不要」声明，这一本列策略
  // 版本自己的「控制怎么做」正文（ADR-0115）。中文里把「策略」点出来，让两个 chip 在同一屏分得开。
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: '接受前财务控制策略',
  // PC CONTEXT 原词。VE 那侧的通知义务、索赔类型覆盖两本册与本册正文归谁,pc-gaps/05 记着要走 ADR;这里只列
  // PC 这一侧的正文(适用对象、责任方、索赔期限、最低材料),册名不带「VE」也不带「索赔」,不替那个所有权裁决开口。
  CUSTOMER_SERVICE_RULE: '客户服务规则',
};

export const commercialPolicyKinds: CommercialPolicyKind[] = [
  'ACCEPTANCE_RULE_PACKAGE',
  'PRE_ACCEPTANCE_CONTROL',
  'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
  'PRICE_POLICY',
  'SETTLEMENT_POLICY',
  'AS_OF_POLICY',
  'AUTHORIZATION_RULE',
  'CREDIT_POLICY',
  'CUSTOMER_SERVICE_RULE',
];

/**
 * 每本册列的是什么、什么时候看它。页面在选中的册下方原样显示这一句。
 *
 * 读的人是配置员与查阅员，所以只讲业务：发布类别码与声明通道不上屏。册（`?kind=`）与发布类别码是两条
 * 分类轴、刻意不对齐（后端 query_commercial_policies.go 头注）；照册名抄类别码进发布快照会被拒，那份对照
 * 只对 JSON 发布那一签有用，写在 `registrationSnapshotHints.publication` 里，不在这里重复。
 *
 * 随所属版本发布、没有自己版本的两本（接受前财务控制、接受判断时点策略）要说出来，否则「版本」列
 * 会被读成这一册自己的版本。
 */
export const policyKindSources: Record<CommercialPolicyKind, string> = {
  ACCEPTANCE_RULE_PACKAGE: '接单时按哪些规则检查一票货：要核对的资料、允许从哪里收寄、收寄资格，以及怎样算服务完结。',
  PRE_ACCEPTANCE_CONTROL:
    '每份客户合同对「接受前要不要做财务控制」的声明。它随合同一起发布，「版本」列是所属合同的版本；控制具体怎么做，看「接受前财务控制策略」册。',
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY:
    '接受前财务控制策略的各个版本：要执行哪些控制项、怎样算共同通过。合同上「明确不做控制」的声明不在这里，看「接受前财务控制」册。',
  PRICE_POLICY: '售价、成本各用哪一张价卡，以及含税与否、汇率怎么取。',
  SETTLEMENT_POLICY: '结算政策的各个版本及其正文。',
  AS_OF_POLICY:
    '接受判断时点选择策略：每类接受判断按哪个时点取依据。它随接单规则包一起发布，「版本」列是所属规则包的版本。',
  AUTHORIZATION_RULE:
    '授权规则的各个版本。一版可以指名一份价格政策给价卡做方向授权，正文再声明取消授权目录或授予一个动作（人工复核、主动拒绝、受控关闭、重开等），二者取其一。',
  CREDIT_POLICY: '信用政策的各个版本及其正文；额度按金额或按比例，二者只取其一。',
  CUSTOMER_SERVICE_RULE:
    '客户服务规则的各个版本：适用于哪个服务产品或客户合同、由谁负责，各种索赔期限从哪件事起算、给几天，每种索赔类型至少要交哪几件材料。',
};

// 商业方向封闭三格(domain CommercialDirection),中文与计价方向同词——同一个方向概念不因出现在不同页而换名,
// 所以直接取用语词典那一份(vocabulary/price-card 的 priceDirectionLabels),不另抄。
export const commercialDirectionLabels: Readonly<Record<string, string>> = priceDirectionLabels;

// 税务口径封闭三格（domain TaxDisposition，CONTEXT「必须声明含税、未税或税务不适用」）。没有第四格：缺席是「未声明」，
// 由服务端点名，不折成不适用。
export const taxDispositionLabels: Record<string, string> = {
  TAX_INCLUSIVE: '含税',
  TAX_EXCLUSIVE: '未税',
  TAX_NOT_APPLICABLE: '税务不适用',
};

// 授权等级是租户的开放引用；系统自己会拿去对的那两个有说法，别的照原词显示。
export const authorityLevelLabels: Record<string, string> = {
  OPERATION_DECISION_HOLDER: '运营决定',
  WAREHOUSE_FULFILLMENT_AGENT: '仓配代办',
};

// 方案绑定转换封闭两格（domain PlanBindingConversion，ADR-0057）。NONE 是「明说不转换」，与「没写」是两回事——表单不预选。
export const planBindingConversionLabels: Record<string, string> = {
  NONE: '不转换（政策方向与方案方向一致）',
  FROZEN_BUY_EVALUATION: '引用一次已冻结的采购评价（只许售价政策绑成本方案）',
};

// 结算方式封闭两格(domain SettlementMethod)。
export const settlementMethodLabels: Record<string, string> = {
  PREPAID: '预付',
  TERMS: '账期',
};

// 比例额度的基数封闭两格(domain CreditRatioBase, ADR-0129)。只是中文装饰：码从词表读口来，表单不内置枚举；
// 词表没收录的码原样示出。
export const creditRatioBaseLabels: Record<string, string> = {
  POSTED_BALANCE: '入账余额',
  PRIOR_PERIOD_CONFIRMED_CHARGES: '上一结算周期已确认费用合计',
};

// 接受前财务控制要求封闭两格(domain PreAcceptanceControl)。
export const controlRequirementLabels: Record<string, string> = {
  REQUIRED: '要做',
  NOT_APPLICABLE: '不用做',
};

// 策略正文的三个封闭集（domain PreAcceptanceControlKind / ControlFailureDisposition / JointPassCondition，
// ADR-0115）。控制种类里没有「无控制」不是漏配词：那一句由合同声明，正文表上 CHECK 就进不去。
export const controlKindLabels: Record<string, string> = {
  PREPAID_FREEZE: '预付冻结',
  CREDIT_CHECK: '信用校验',
};

export const controlFailureDispositionLabels: Record<string, string> = {
  REJECT: '拒绝',
  AUTHORIZED_DISPOSITION: '进入授权处置',
};

export const jointPassConditionLabels: Record<string, string> = {
  ALL_CONTROLS_PASS: '全部控制通过',
};

// 索赔期限种类封闭三格（domain ClaimDeadlineKind），中文逐字取 visibility-exception CONTEXT「客户首次索赔期限、
// 资料补充期限和结论复核期限是三个独立期限」。起算事件、日历、索赔类型与材料不在这里：它们是开放引用（解释权在
// VE），本台不替它们造词，按引用原词展示。
export const claimDeadlineKindLabels: Record<string, string> = {
  FIRST_CLAIM: '客户首次索赔期限',
  MATERIAL_SUPPLEMENT: '资料补充期限',
  CONCLUSION_REVIEW: '结论复核期限',
};

// 收寄来源封闭二值(domain DeclaredIntakeSource),对应 parcel-shipment 来源联合的两格。
export const intakeSourceLabels: Record<string, string> = {
  NODE_INTAKE: '节点收寄',
  OFFSITE_PICKUP: '场外揽收',
};

// 终局责任结果封闭六值(domain DeclaredResponsibilityOutcome):网络服务四格,加面单服务的非取消终局与终局失败两格。中文取 CONTEXT 原词。
export const finalOutcomeLabels: Record<string, string> = {
  EFFECTIVE_DELIVERY: '有效送达',
  RETURN_COMPLETED: '退回完成',
  SERVICE_TERMINATED: '服务终止',
  REGULATORY_DISPOSITION: '监管处置',
  LABEL_SERVICE_COMPLETED: '面单服务非取消终局',
  LABEL_SERVICE_FAILED: '面单服务终局失败',
};

// 取消请求方封闭二值(domain DeclaredCancellationParty)。
export const cancellationPartyLabels: Record<string, string> = {
  CUSTOMER: '客户',
  OPERATIONS: '运营',
};

// 授权动作(domain AuthorizedAction)。码由服务端词表给,这里只配中文;词表新加一格而这里没配时原样显码。
export const authorizedActionLabels: Record<string, string> = {
  MANUAL_REVIEW: '人工复核',
  ACTIVE_REJECTION: '主动拒绝',
  SOURCE_DATA_AMENDMENT: '资料修订',
  CONTROLLED_CLOSURE: '受控关闭',
  REOPENING: '受控重开',
  WAREHOUSE_FULFILLMENT_AGENCY: '仓配代办',
};

// 下面四张身份族词表的键在类型上是封闭的（`as const` + `keyof typeof`，与 domain/status.tsx 的 domainStatusTones
// 同一写法）：列表模块的筛选码类型、停用表单的种类类型都从键派生，不在别处再抄一份联合——词表扩一格，派生处
// 自动跟上（票 admin-web-group-legal-entities/09 评审 N4）。仍可当 Record<string, string> 传给 labelOf。

// 参与方身份生命周期封闭三格(domain IdentityStatus)。与 commercialStatusLabels 分表:
// 身份状态按时点导出,商业对象状态是发布生命周期,同词 EFFECTIVE 在两套代数里含义
// 不同,并表会让一套的封闭性替另一套背书。
// 词取词典（REGISTERED 上屏是「待生效」，理由在 vocabulary/status.ts）；这里只定本册的三格键。
export const identityStatusLabels = statusTable(['REGISTERED', 'EFFECTIVE', 'DEACTIVATED'] as const);

export type IdentityStatusCode = keyof typeof identityStatusLabels;

// 参与方关系生命周期封闭五格(domain RelationshipStatus),中文取 CONTEXT 原词。
// 词取词典（CANDIDATE 上屏是「待确认」）；这里只定本册的五格键。
export const relationshipStatusLabels = statusTable(['CANDIDATE', 'EFFECTIVE', 'EXPIRED', 'REVOKED', 'SUPERSEDED'] as const);

export type RelationshipStatusCode = keyof typeof relationshipStatusLabels;

// 参与方角色封闭集(domain PartyRole)。屏幕上一律是名词——句子读作「甲 对 乙 担任 客户」，角色是甲的身份，不是一个动作。
export const partyRoleLabels = {
  CUSTOMER: '客户',
  SUPPLIER: '供应商',
  CARRIER_AGENT: '承运商代理',
  RESELLER: '转售商',
  ACCOUNT_HOLDER: '渠道账号持有方',
  // 屏幕上叫「授权代送方」：网点作业页说的是「送货」「授权代送关系」，同一样东西两页一个叫法。领域词仍是授权交付方。
  AUTHORIZED_DELIVERING_PARTY: '授权代送方',
} as const satisfies Record<string, string>;

export type PartyRoleCode = keyof typeof partyRoleLabels;

/**
 * 选角色时每一项下面那句话（2026-12-15 定）：说清这一个角色是什么意思、登了之后还要办什么。除授权代送方之外，角色只是
 * 「它是我们的什么」这一句分类，登记册不拿它判任何事——接单看客户账户，成本与对账看供应商协议，用别人的承运商账号看渠道
 * 产品页的账号使用授权——所以每句话都把真正起作用的那一册点出来，免得人以为选了角色就办完了。
 * 转售商站在买我们服务的那一侧：它替自己的客户下单，照样要客户账户。
 */
export const partyRoleHints: Record<PartyRoleCode, string> = {
  CUSTOMER: '它向我们买服务，我们向它收款。要接它的单，还要给它开客户账户。',
  SUPPLIER: '我们向它买服务、向它付款：运输、清关、仓储等。成本与对账按供应商协议算。',
  CARRIER_AGENT: '它不是承运商本身，而是替某家承运商卖运力或开账号的代理；我们经它用那家承运商的服务，同样签供应商协议。',
  RESELLER: '它买我们的服务，再卖给它自己的客户（同行、下级代理）。它也要下单，所以照客户办：开客户账户、签合同。',
  ACCOUNT_HOLDER: '承运商的账号登在它名下，我们用这个账号出面单。能不能用、用到什么范围，另在「渠道产品」页的账号使用授权里登。',
  AUTHORIZED_DELIVERING_PARTY: '它可以替某个客户账户把货送到我们的网点。范围要指定客户账户，可以再限定到一个网点。',
};

/** 站在买我们服务那一侧的角色：新单位的建议编码、详情上「还没有客户账户」的提示都照它。 */
export const customerSideRoles: readonly string[] = ['CUSTOMER', 'RESELLER'];

/**
 * 服务类型封闭集（domain PartyServiceCategory），键的次序就是词表次序：我们向这家单位买的是哪一类服务。它是供应商目录上的
 * 分类，只给名录筛选与找人用——某一件包裹的某一段实际由谁承运，由运输履约按段判，不读这一格。
 */
export const partyServiceCategoryLabels = {
  END_TO_END: '全程服务',
  EXPRESS_POSTAL: '快递与邮政',
  AIR_LINEHAUL: '空运干线',
  OCEAN_LINEHAUL: '海运干线',
  ROAD_LINEHAUL: '陆运干线',
  RAIL_LINEHAUL: '铁路干线',
  PICKUP_DRAYAGE: '揽收与短驳',
  LAST_MILE: '末端派送',
  CUSTOMS_BROKERAGE: '报关清关',
  WAREHOUSING: '仓储',
  CHANNEL_PROVIDER: '渠道商',
  INSURANCE: '保险',
  OTHER: '其他',
} as const satisfies Record<string, string>;

export type PartyServiceCategoryCode = keyof typeof partyServiceCategoryLabels;

/** 勾选时每一项下面那句话：说清这一项与相邻几项怎么分，免得一家单位被勾成它不单卖的东西。 */
export const partyServiceCategoryHints: Record<PartyServiceCategoryCode, string> = {
  END_TO_END: '门到门、专线小包，一家对整票负责（一票到底）',
  EXPRESS_POSTAL: '快递公司与邮政，自有网络从收寄到投递',
  AIR_LINEHAUL: '航空公司或空运代理的干线运力',
  OCEAN_LINEHAUL: '船公司或海运代理的干线运力',
  ROAD_LINEHAUL: '卡车干线、跨境陆运',
  RAIL_LINEHAUL: '班列等铁路运力',
  PICKUP_DRAYAGE: '上门揽收、拖车、短途转运',
  LAST_MILE: '只做目的地派送',
  CUSTOMS_BROKERAGE: '报关行、清关代理',
  WAREHOUSING: '仓库与海外仓',
  CHANNEL_PROVIDER: '用自己的账号转卖承运商的服务',
  INSURANCE: '货运保险',
  OTHER: '上面都不是',
};

export const partyServiceCategoryCodes = Object.keys(partyServiceCategoryLabels) as PartyServiceCategoryCode[];

/** 一组服务类型写成一行字（名录行、右栏）：照词表次序，顿号隔开；一项没有为空串。 */
export function serviceCategoriesText(codes: readonly string[] | undefined): string {
  return orderedServiceCategories(codes ?? [])
    .map((code) => labelOf(partyServiceCategoryLabels, code))
    .join('、');
}

/** 照词表次序排一组服务类型；词表外的词（后端先发了新词、页面还没跟上）排在最后、原样留着。 */
export function orderedServiceCategories(codes: readonly string[]): string[] {
  const rank = (code: string) => {
    const index = (partyServiceCategoryCodes as string[]).indexOf(code);
    return index < 0 ? partyServiceCategoryCodes.length : index;
  };
  return [...new Set(codes)].sort((left, right) => rank(left) - rank(right));
}

// 外部系统编码的用途封闭集（domain ExternalReferencePurpose，ADR-0367 决定三）：说这个码是对方系统里哪一本主档的码。
export const externalReferencePurposeLabels = {
  CUSTOMER: '客户编码',
  SUPPLIER: '供应商编码',
  PARTY: '往来单位编码',
} as const satisfies Record<string, string>;

/**
 * 参与方按它持有的角色称呼（客户、供应商、承运商代理……），角色词取关系册的封闭集，不另造一套「类型」。一个角色都没有（候选与
 * 已生效的关系都算角色）、又不是我方公司时，说「未担任角色」。这个词同时是类型筛选的一个选项，所以用一句短话而不是「—」。
 *
 * 原来叫「暂无合作关系」（票 business-parties-object-page/04），改掉是因为它对一种单位是假话（票 business-party-redesign/15）：
 * 只当别人关系里相对方的单位——比如我方对它持有渠道账号的承运方——自己不担任角色，名下却有在用的关系。类型说的是它担任什么
 * 角色，没有就照实说没担任；它名下有没有关系由「合作关系」一列说。
 */
export const partyTypeFallbackLabel = '未担任角色';

export function partyTypeLabel(roles: readonly string[]): string {
  if (roles.length === 0) return partyTypeFallbackLabel;
  return roles.map((role) => labelOf(partyRoleLabels, role)).join(' / ');
}

/**
 * 版本号给人看时说「第 N 版」：首笔也是第 1 版，不说「第 1 次更新」——运营的人数的是版本，不是更新次数
 * （spec 公司主体 UX「统一用语」）。列表主列不显它，只在变更记录与事实条上出现；技术详情里仍是裸数字。
 */
export function updateOrdinalLabel(revision: number): string {
  return `第 ${revision} 版`;
}

// 法人册对象类型今天只有一格(传输层 kindResponsibleLegalEntity):经营组织没有
// 登记面,如实不上列,不预开空格。
export const legalEntityKindLabels: Record<string, string> = {
  RESPONSIBLE_LEGAL_ENTITY: '公司主体',
};

// 责任法人身上有两条版本轴——身份登记的「登记记录」与公司资料的「资料版本」（ADR-0145 决定三），各自从 1 编号，同一屏
// 常常一起出现。轴名由对象页的签与区块标题承担（workspace-tabs.ts 的 profile-versions / identity-revisions 两签），版本号
// 本身短写「第 N 版」；签名盖不住轴名的位置（事实条、概要句）用带轴名的长写，不写裸 rN——「r1」与「生效修订 r2」读不出
// 哪个是哪条轴。业务参与方只有身份一条轴，那几页照旧写裸 rN，不用这几个。
export const identityRecordNoun = '登记记录';
export const profileVersionNoun = '资料版本';

/** 登记记录的短写「第 N 版」：用在「登记记录」签内，轴名由签承担。 */
export function identityRevisionLabel(revision: number): string {
  return updateOrdinalLabel(revision);
}

/** 资料版本的短写「第 N 版」：用在「资料版本」签内。 */
export function profileRevisionLabel(revision: number): string {
  return updateOrdinalLabel(revision);
}

/** 长写「登记记录 · 第 N 版」，给签名盖不住轴名的位置。 */
export function identityRecordLabel(revision: number): string {
  return `${identityRecordNoun} · ${updateOrdinalLabel(revision)}`;
}

/** 长写「资料版本 · 第 N 版」，同上。 */
export function profileVersionLabel(revision: number): string {
  return `${profileVersionNoun} · ${updateOrdinalLabel(revision)}`;
}

// 可停用的身份种类封闭集（application.PartyIdentityKind 的名称镜像 identityKindFromName），中文取界面上的叫法：法人在 CONTEXT 里叫「责任法人」，
// 页面一律叫「公司主体」。
// 关系不在内：关系的终止走撤销 / 到期 / 替代，不叫停用（DeactivatePartyIdentityCommand 注释）。停用表单的种类
// 下拉只从这里派生，不另抄一份封闭集。
export const identityKindLabels = {
  BUSINESS_PARTY: '业务参与方',
  LEGAL_ENTITY: '公司主体',
  CUSTOMER_ACCOUNT: '货主客户账户',
} as const satisfies Record<string, string>;

export type IdentityKind = keyof typeof identityKindLabels;

// 法人与客户账户的「名称」在参与方册上转写而来；转不到是写入门失败才会出现的悬空引用，如实标出让人去查写侧，
// 不补占位文本冒充名称。两页的列、抽屉与三册候选转写说的是同一件事，同一句话只在这里一处。界面上参与方册叫
// 「往来单位」（navigation 的 business-parties 页名），这句照页名说，让人知道去哪一页查。
export const partyNameUnknownNote = '往来单位里查不到这家单位';

/**
 * 修订登记于身份层落地之前（identityLayerRegistered 为假）时身份两格的话；不填假值，句子只在这一处。
 * 说「还没有这两格」不说「没填」：那时格子本身不存在，不是登记的人漏了。
 */
export const identityLayerAbsentNote = '这一版登记时还没有这两格';

/**
 * 法人资料按时点解析的五格（ADR-0145 决定五、六；后端 domain.LegalEntityProfileResolution 原名）。句子是给运营与
 * 财务看的结论（spec 公司主体 UX「统一用语」）：说能不能开票，不说「解析」「修订」；原因码另有一句，接在后面。
 */
export const profileResolutionOutcomeLabels: Record<string, string> = {
  RESOLVED: '可开票：当前有生效资料且开票资料齐全',
  PROFILE_INCOMPLETE: '资料不全：缺开票抬头，开票会被拒',
  LEGAL_ENTITY_NOT_REGISTERED: '公司不在册',
  LEGAL_ENTITY_NOT_EFFECTIVE: '主体未生效：这个日期公司还没有生效',
  LEGAL_ENTITY_DEACTIVATED: '主体已停用：这个日期公司已经停用',
};

/** 资料不全的两种原因。 */
export const profileIncompleteCauseLabels: Record<string, string> = {
  NO_EFFECTIVE_REVISION: '这个日期没有生效的资料',
  NO_INVOICING_DETAILS: '生效的那一版没有开票抬头',
};

export const problemCodeNotes: Record<string, string> = {
  METHOD_NOT_ALLOWED: '请求方法不被该端点允许。这是调用方式问题,不是业务答案。',
  // 一句覆盖读写两侧：problemNote 只拿得到 code，分不出这个 400 来自目录读口（kind）还是登记口（载荷形状），
  // 只写读口那半会让登记被拒的人读到与真相无关的原因。成因对照 isolated_write_intake.go 里包
  // ErrMalformedRequest 的那几道判断；服务端带 detail 之后这一句只需收短。
  MALFORMED_REQUEST:
    '请求的格式不对，原样重发不会改变结果。常见原因：带了 tenantId、有不认识的键、一次粘了多项或一项都没有、' +
    '修订号不是整数、时间格式不对、可选词不在范围内、标识或依据为空，或 JSON 后面还多了内容。',
  INTAKE_FAILED: '接入解析未能完成,本次没有形成任何业务答案,可稍后重试。',
  NO_ANSWER_FORMED: '服务端处理未能完成,本次没有形成任何业务答案,可稍后重试。',
  // 只可能来自登记写面：服务端交回了一个没有名字的答案，那是实现坏了，不是一种新的
  // 业务结果。续办与 NO_ANSWER_FORMED 同为去查服务端记录，但成因不同，因此不合并。
  UNNAMED_OUTCOME: '服务端交回了没有名字的答案。这是服务端实现缺陷,不是业务结果,请报障。',
};

export function problemNote(code: string): string {
  return problemCodeNotes[code] ?? '未知错误码。请携带关联标识查询服务端记录。';
}

export function labelOf(table: Record<string, string>, code: string): string {
  return table[code] ?? code;
}

// ——以下为登记签的页面口径（ADR-0085，票 admin-write-faces/02 商业片）。

/**
 * 八类登记签的标题。册名与本文件上方的查阅词表同词——同一本册不因换到写签而换名。
 *
 * 发布那一格说「发布」不说「登记」：UC-PC-001 的动词就是发布，答案代数也是发布的
 * （已生效/已计划生效/未决），改叫登记会让操作者拿它与身份、映射两族的登记答案对齐。
 */
export const registrationTitles: Record<CommercialRegistrationKind, string> = {
  publication: '发布新版本',
  'business-party': '新增往来单位',
  'legal-entity': '新增公司主体',
  'legal-entity-profile': '更新公司资料',
  'business-party-profile': '更新往来单位资料',
  'customer-account': '新增客户账户',
  'party-relationship': '建立合作关系',
  'identity-deactivation': '停用',
  'service-product-form': '登记服务形态',
  'product-channel-mapping': '登记产品可用渠道',
  'channel-product': '登记渠道产品',
  'channel-account-use': '登记账号使用授权',
  'channel-account-use-revocation': '撤销账号使用授权',
};

// 登记快照形状的提示句。各类共用的开头由一处拼出：抄几遍会让「这一签是什么」那句在其中一遍被改时悄悄分叉。
//
// 这一签的定位按 ADR-0101 决定一：JSON 快照签是受控批量口的在线镜像，给熟悉登记格式的人用，不是配置员的主路径。
// 「一次一项，不是整批」要说：把受控 CLI 的整批粘进来会被拒，而拒绝理由只说形状不对，看不出自己多包了一层。
//
// 「不要带 tenantId」只给在线口已放行的那几签：身份族的隔离 Intake（`refuseSelfReportedTenant`）对载荷里的
// tenantId 键在场即拒、含 null——租户由接入渠道填入，不采信自报（ADR-0100 决定二）。发布口与产品渠道族那几签的
// 提示句照批文形状说，等那几口放行时随其票改。
const tenantGridFilledByChannel = '不要带 tenantId：租户由你的登录身份决定，带了（含 null）会被拒。';

function snapshotHint(fields: string, options?: { tenantGridFilledByChannel: true }): string {
  return (
    '这是高级入口：粘贴一项登记的 JSON，一次一项，不是整批。' +
    (options?.tenantGridFilledByChannel ? tenantGridFilledByChannel : '') +
    fields
  );
}

/**
 * 各类登记快照的形状提示。逐类把键名与封闭集词列出来：未知键一律被译装拒绝（打错的键
 * 静默丢弃会让操作员以为登进去的比实际多），而封闭集里的词打错在类名上看不出来。
 *
 * 身份三册与关系册都不收「改内容」：更正占下一个修订号翻旧插新，停用走 identity-
 * deactivation 那一签形成新修订。这句写进提示，是因为读面上「最新登记修订」那一格最
 * 容易被读成「改这一行」。
 */
export const registrationSnapshotHints: Record<CommercialRegistrationKind, string> = {
  publication: snapshotHint(
    '一项的键：tenantId、kind、objectId、version、scope、contentDigest、effectiveStartsAt、' +
      'approval{reference,source,approvedAt}、approvalRoleStanding，可选 effectiveEndsAt、references、declarations。' +
      'kind 是发布类别码，共十个：SERVICE_PRODUCT、CUSTOMER_CONTRACT、SUPPLIER_AGREEMENT、ACCEPTANCE_RULE_PACKAGE、' +
      'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY、PRICE_RULE、SETTLEMENT_POLICY、CREDIT_POLICY、AUTHORIZATION_RULE、' +
      'CUSTOMER_SERVICE_RULE。类别码与本台的页名、册名不是一一对应：前三类分别显示在服务产品、客户与合同、' +
      '供应商协议三页；其余七类显示在「商业规则与策略」页对应的册里（PRICE_RULE 显示在商业价格政策册；' +
      'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY 显示在接受前财务控制策略册，它与「接受前财务控制」册是两本，' +
      '后者列的是随客户合同发布的声明；CUSTOMER_SERVICE_RULE 显示在客户服务规则册）。本页不替你填写或检查 kind。' +
      'declarations 里的各项（如 AS_OF_POLICY、PRE_ACCEPTANCE_CONTROL、RULE_PACKAGE_BODY、PRICE_POLICY_BODY）不是 kind：' +
      '它们没有自己的版本，随所属版本一起发布。声明只能随发布一起登记，发布后要改须发新版本。',
  ),
  'business-party': snapshotHint(
    'businessParties 数组里一项的键：partyId、name、revision、basis、effectiveFrom；' +
      '识别信息可带 registrationCountry、lifetimeRegistrationNumbers[{typeCode, number}]、identityCorrectionBasis、' +
      'externalReferences[{system, purpose, code}]（一笔修订是整份内容，不带已登的号即是去掉；改号或去号要带更正依据）。' +
      '首笔修订号必须是 1，之后必须连续；跳号说明你看到的列表已过时，会被拒，不会替你猜。',
    { tenantGridFilledByChannel: true },
  ),
  'legal-entity': snapshotHint(
    'legalEntities 数组里一项的键：legalEntityId、partyId、revision、basis、effectiveFrom；' +
      '身份部分可带 registrationCountry、lifetimeRegistrationNumbers[{typeCode, number}]、identityCorrectionBasis' +
      '（首笔登记两格缺一不可；更正依据只在更正修订上填）。' +
      '所钉的业务参与方必须已登记，且在法人生效时已生效。',
    { tenantGridFilledByChannel: true },
  ),
  'business-party-profile': snapshotHint(
    'profiles 数组里一项的键：partyId、revision、basis、effectiveFrom；资料各项都可缺：names[{language, name}]、registeredAddress、' +
      'officeAddress、correspondenceAddress、taxRegistrationNumbers、invoiceTitle 及其语言版本、contacts、bankAccounts、channels{phone, email, website}。' +
      '三种地址都可带 city、subdivision、postalCode；登记号可带 validUntil（YYYY-MM-DD）；收款账户可带 clearingCode、intermediaryBankName、' +
      'intermediarySwiftCode、defaultForCurrency（一个币种至多一个）。' +
      '我方公司的往来单位不登这份资料，它的资料在公司主体上。',
    { tenantGridFilledByChannel: true },
  ),
  'legal-entity-profile': snapshotHint(
    'profiles 数组里一项的键：legalEntityId、revision、basis、effectiveFrom，可选 registeredAddress{country, lines}、' +
      'taxRegistrationNumbers[{countryCode, typeCode, number}]（countryCode 只在号是别的国家 / 地区发的时候带）、channels{phone, email, website}、invoiceTitle、contacts[{name, email, phone, department, position, purposes, primaryFor}]、representative{kind, name}、officeAddress 与 correspondenceAddress{country, lines}。三种地址都可带 city、subdivision、postalCode；' +
      '登记号可带 validUntil（YYYY-MM-DD）；bankAccounts 一项可带 clearingCode、intermediaryBankName、intermediarySwiftCode、defaultForCurrency（一个币种至多一个）；' +
      'companyFacts{legalForm, incorporationDate, registeredCapital{amount, currency}, parentLegalEntityId}（上级公司须已登记、不能绕回自己）；' +
      'logo{mediaType, data}（PNG 或 JPEG 的 base64，至多 48 KB）。新修订从它的生效时点起' +
      '取代前一修订，可以登记未来生效的修订；注册地址的国家须与法人身份上的注册国家 / 地区一致。不填 invoiceTitle 表示' +
      '这一笔不带开票资料，填空字符串会被拒。',
    { tenantGridFilledByChannel: true },
  ),
  'customer-account': snapshotHint(
    'customerAccounts 数组里一项的键：accountId、customerPartyId、revision、basis、effectiveFrom。' +
      '所指的业务参与方要求同法人登记；不能绑定别的租户的参与方。' +
      '登记结果显示在客户与合同页的「客户账户」签。',
    { tenantGridFilledByChannel: true },
  ),
  'party-relationship': snapshotHint(
    'relationships 数组里一项的键：relationshipId、revision、holder、counterparty、role、scope、basis、effectiveStartsAt，' +
      '可选 effectiveEndsAt 与 approval{reference,approvedAt}。' +
      'role 只能取 CUSTOMER、SUPPLIER、CARRIER_AGENT、RESELLER、ACCOUNT_HOLDER 之一。' +
      '不带 approval 登记为候选关系，批准另登一笔新修订。',
    { tenantGridFilledByChannel: true },
  ),
  'identity-deactivation': snapshotHint(
    'deactivations 数组里一项的键：kind、id、revision、basis、at。' +
      'kind 只能取 BUSINESS_PARTY、LEGAL_ENTITY、CUSTOMER_ACCOUNT 之一；关系不在其中，' +
      '关系的结束走撤销、到期或替代，不叫停用。revision 是停用这一笔的修订号（列表上最新的修订号 + 1）；' +
      '对不上说明有人刚登过一笔，或你看到的列表已过时。' +
      '公司主体与客户账户也在这里停用，结果分别显示在「公司主体」页、「客户与合同」页的「客户账户」签。',
    { tenantGridFilledByChannel: true },
  ),
  'service-product-form': snapshotHint(
    '不要带 tenantId：租户由登录身份决定。forms 数组里一项的键：productId、version、form，外加整批的 scope。' +
      'form 只能取 NETWORK_SERVICE（网络服务产品）或 LABEL_CHANNEL_SERVICE（面单渠道服务）。' +
      '所指的产品版本必须已发布且已生效：挂在未生效或已结束的版本上永远不会被选中。',
  ),
  'product-channel-mapping': snapshotHint(
    'mappings 数组里一项的键：mappingId、revision、productId、productVersion、channels、basis、effectiveStartsAt，' +
      '可选 effectiveEndsAt；外加整批的 tenantId 与 scope。' +
      '不带 channels 算漏填；写 [] 才表示「这个产品暂无可用渠道」。映射钉在它的产品版本上：' +
      '要改指别的产品，登记一个新的映射标识，而不是本映射的新修订。' +
      'channels 里每一个都要是已登记、在 effectiveStartsAt 那一刻有效的渠道产品。',
  ),
  'channel-product': snapshotHint(
    'channelProducts 数组里一项的键：channelProductId、revision、name、provider、basis、effectiveStartsAt，' +
      '可选 carrier 与 effectiveEndsAt。provider 是渠道服务方（往来单位编号），carrier 是标称承运商；两者都要在往来单位册上、' +
      '没有停用。首笔修订号是 1，之后连续；停用是登下一笔并带上 effectiveEndsAt。',
    { tenantGridFilledByChannel: true },
  ),
  'channel-account-use': snapshotHint(
    '一笔的键：authorizationId、revision、account、grantor、grantee、channel、scope、effectiveStartsAt、' +
      'technicalStanding、businessStanding、publishedAt，可选 effectiveEndsAt。technicalStanding 取 TECHNICALLY_AVAILABLE 或 ' +
      'TECHNICALLY_UNAVAILABLE；businessStanding 取 BUSINESS_AUTHORIZED 或 BUSINESS_UNAUTHORIZED，后者不登，答业务未授权。' +
      'channel 要是已登记、在 effectiveStartsAt 那一刻有效的渠道产品。',
    { tenantGridFilledByChannel: true },
  ),
  'channel-account-use-revocation': snapshotHint(
    '一笔的键：authorizationId、basis、revokedAt。不带授权正文，正文从册上最新一笔取回。',
    { tenantGridFilledByChannel: true },
  ),
};

