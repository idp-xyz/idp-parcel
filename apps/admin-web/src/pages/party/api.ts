// 本目录 fetch 出口:服务产品、商业策略与商业关系载体目录(ADR-0077;票
// master-data-wiring/05 与 admin-web-page-wiring-frontier/01)。
// 传输与五格判读收敛在共享 catalogue-api,本文件只保留本上下文的类型与查询函数。

import type { ChargeConditionPayload } from './charge-conditions';
import type { SupplierLiabilityPayload } from './publication-draft-api';
import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import type { RegistrationResponseBody } from '../../components/registration';

export type { ApiResult } from '../catalogue-api';

/** 五本商业目录行共用的收尾回显（ADR-0233 决定五），与供应商协议行的同名三格同形：原区间不被覆盖，没收尾的版本三格缺席。 */
export interface VersionClosureEcho {
  /** 被截止的版本在此交回最新一条更正的终点。 */
  selectionEndsAt?: string;
  /** 退役回显：让位给哪一版、何时起不再参选。 */
  successorVersion?: string;
  retiredAt?: string;
}

/** 接单规则包、价格政策、结算政策、信用政策四本册的行上，这一版自己的范围、状态与收尾。读面还不带它们的服务端上这几格都缺席。 */
export interface VersionStandingEcho extends VersionClosureEcho {
  scope?: string;
  /** 正文自己也有一个适用范围的册（接单规则包）才有：版本的那一个。 */
  versionScope?: string;
  status?: string;
}

export interface ServiceProductRecord extends VersionClosureEcho {
  objectId: string;
  version: string;
  scope: string;
  status: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  publishedAt: string;
  form?: string;
  /** 这一版声明过的产品层交付条件（0030；票 admin-write-faces/25 裁读回折进目录行）。键缺席即这一版没有交付条件——页面先看键在不在。 */
  deliveryConditions?: DeliveryConditionRecord;
  /** 这一版给人看的名称。缺席即没登记，页面不从对象标识翻译。 */
  displayName?: string;
  /** 适用范围在名册里的叫法。缺席即这串范围还没有叫法。 */
  scopeName?: string;
}

// 目录行上可缺的那一节交付条件（后端 deliveryConditionBody，键名镜像受控批文）：方式集合按登记册交回的稳定序、两条规则引用、
// 声明时刻；tightens 只在合同层在场（所收紧的服务产品版本）。方式与规则引用是开放引用，页面照字面显、不译词。
export interface DeliveryConditionRecord {
  tightens?: { objectId: string; version: string };
  methods: string[];
  recipientScopeRule: string;
  proofOfDeliveryRule: string;
  declaredAt: string;
}

export interface ServiceProductListResponseBody {
  outcome: 'SERVICE_PRODUCTS_LISTED';
  products: ServiceProductRecord[];
  page: CataloguePage;
}

export type CommercialPolicyKind =
  | 'ACCEPTANCE_RULE_PACKAGE'
  | 'PRE_ACCEPTANCE_CONTROL'
  | 'PRICE_POLICY'
  | 'SETTLEMENT_POLICY'
  | 'AS_OF_POLICY'
  | 'AUTHORIZATION_RULE'
  | 'CREDIT_POLICY'
  | 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY'
  | 'CUSTOMER_SERVICE_RULE';

export interface AssembledRuleRecord {
  category: string;
  reference: string;
}

export interface FinalRuleRecord {
  outcome: string;
  finalKind: string;
}

// 两个 *Declared 布尔与合同页的 contentRegistered 同款:未声明与「声明了但为空」都
// 表现为空数组,恢复动作却相反。allowedIntakeSources 与 intakeQualificationRefs 不并
// 成一栏——前者不允许空、后者允许显式空,两栏的「空」不是同一件事。
export interface RulePackageRecord extends VersionStandingEcho {
  objectId: string;
  version: string;
  serviceProduct: string;
  /** 空串即不绑合同的本产品默认。 */
  contract: string;
  legalEntity: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  declaredAt: string;
  rules: AssembledRuleRecord[];
  intakeQualificationDeclared: boolean;
  allowedIntakeSources: string[];
  intakeQualificationRefs: string[];
  finalRulesDeclared: boolean;
  finalRules: FinalRuleRecord[];
}

export interface PreAcceptanceControlRecord {
  contractObjectId: string;
  contractVersion: string;
  requirement: string;
  notApplicableBasis?: string;
  declaredAt: string;
}

export interface PricePolicyRecord extends VersionStandingEcho {
  objectId: string;
  version: string;
  direction: string;
  planRef: string;
  planDirection: string;
  bindingConversion: string;
  policyScope: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  registeredAt: string;
  /**
   * 口径节（0022，Go `pricePolicyBody.caliberDeclared` / `caliber`，票 admin-write-faces/14）。布尔与节成对：0010 早于 0022，
   * 只有正文没有口径的行是合法状态，布尔让页面分得开「没登记口径」与「口径节缺了」。节里两处可缺的键是口径说出的真话
   * （不适用因而没有分类、不涉外币因而没有汇率），缺键即「没有」，不是空串。
   */
  caliberDeclared: boolean;
  caliber?: PricePolicyCaliberRecord;
}

export interface PricePolicyCaliberRecord {
  taxDisposition: string;
  taxClassification?: string;
  /**
   * 0041 迁移之前销售方向政策登下的体积系数引用，原样留册、**不参与计价**（体积系数是价卡内容，ADR-0260 决定二）。只在
   * 那些历史行上在场；键名不叫 volumetricFactor，是不让人把它读成现行口径的一格。
   */
  historicalVolumetricFactor?: string;
  fx?: { quoteType: string; asOfSemantics: string; asOfPolicyVersion: string };
  registeredAt: string;
}

export interface SettlementPolicyRecord extends VersionStandingEcho {
  objectId: string;
  version: string;
  method: string;
  legalEntity: string;
  counterparty: string;
  contractLabel: string;
  chargeScope: string;
  currency: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  registeredAt: string;
}

export interface AsOfPolicyRecord {
  rulePackageObjectId: string;
  rulePackageVersion: string;
  judgmentType: string;
  semanticsRef: string;
  policyVersion: string;
  declaredAt: string;
}

export interface CancellationAuthorityRecord {
  party: string;
  ruleReference: string;
}

// cancellationAuthorityDeclared 这个布尔在本族比别处更要紧:数组里少一个请求方**不是**
// 少一份声明,而是这份目录说出的真话(该请求方不许取消)。三态因此是「未声明 / 已声明
// 且该方允许 / 已声明但该方不许」,页面必须先看布尔才知道手上这份空缺属于哪一种。
export interface AuthorizationRuleRecord extends VersionClosureEcho {
  objectId: string;
  version: string;
  scope: string;
  status: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  publishedAt: string;
  cancellationAuthorityDeclared: boolean;
  declaredAt?: string;
  cancellationAuthorities: CancellationAuthorityRecord[];
  /** 这一版指名的价格政策，给价卡做方向授权用；缺席即不给价卡授权。 */
  pricePolicy?: string;
  /** 这一版带的授予；缺席即这一版没有授予。 */
  authorityGrant?: AuthorityGrantRecord;
}

/** 授权规则版本上的那条授予：动作是封闭集原词，等级是租户写下的串，照原词显示。 */
export interface AuthorityGrantRecord {
  action: string;
  legalEntity: string;
  level: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
}

// 信用政策册（0020_credit_policy.sql）。额度两键**恰一在场**：金额行只有 limitMinor（最小货币
// 单位），比例行只有 limitRatioBasisPoints（基点）。后端用指针而不用 omitempty 的整数，是因为
// 零额度是合法声明（「授予零信用」）——前端同样不得拿 0 当缺席；两键都缺才是响应不合契约。
// 比例行带 ratioBase（ADR-0129，0029 一列）；0029 之前登进去的存量比例行没有它，读面如实示为「未声明」。
// 授权层级与费用类型是开放引用集，按原词展示。
export interface CreditPolicyRecord extends VersionStandingEcho {
  objectId: string;
  version: string;
  legalEntity: string;
  authorityLevel: string;
  chargeType: string;
  limitMinor?: number;
  limitRatioBasisPoints?: number;
  ratioBase?: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  registeredAt: string;
}

// 接受前财务控制策略册（0024，ADR-0115）。上列的是策略**版本壳**，正文左连接：contentRegistered
// 与合同页同款显式布尔——「壳在、正文不在」是合法状态（发布得出来、正文还没登），正是票
// admin-write-faces/06 立票时管理台看不见的那一格，页面不拿 content 的有无去推它。正文里的
// controls 一律在场且按判断顺序排列，至少一项由写入把守；控制项键名与受控 CLI 批文同名。
export interface PreAcceptanceControlItemRecord {
  control: string;
  chargeScope: string;
  order: number;
  onFailure: string;
  responsibility: string;
}

export interface PreAcceptanceFinancialControlPolicyRecord extends VersionClosureEcho {
  objectId: string;
  version: string;
  scope: string;
  status: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  publishedAt: string;
  contentRegistered: boolean;
  content?: {
    jointPassCondition: string;
    registeredAt: string;
    controls: PreAcceptanceControlItemRecord[];
  };
}

// 客户服务规则册（0023，ADR-0104）。上列的是规则**版本壳**，正文左连接：contentRegistered 与接受前财务
// 控制策略册同款显式布尔——「壳在、正文不在」是合法状态，且正是 visibility-exception 点读答未登记、两维
// 停在未决的那个状态，页面不拿 content 的有无去推它。正文里 serviceProduct / customerContract **恰一在场**
// （后端 omitempty 让另一键不长出来）：同一个标识串作产品与作合同是两件事，前端不得把两键折成一格「对象」；
// 两键皆无或皆有是响应不合契约。三张子表一律在场——无客户差异的那一项是空数组，那是正文说出的真话，不是
// 缺键；几项合起来至少一项由写入把守。期限种类是封闭集（FIRST_CLAIM / MATERIAL_SUPPLEMENT / CONCLUSION_REVIEW），
// 起算事件、日历、索赔类型与材料条目都是引用（目录归 visibility-exception），按原词展示。
export interface ClaimDeadlineRecord {
  kind: string;
  /** 首次索赔期限给某一种索赔类型单列时点名的类型；缺席即管全部类型。 */
  claimKind?: string;
  startEvent: string;
  durationDays: number;
  calendar: string;
}

export interface MinimumMaterialsRecord {
  claimKind: string;
  materials: string[];
}

/** 一行赔付规则：比例是万分比，金额是 currency 的最小单位；缺席的格就是规则没写。 */
export interface ClaimCompensationRecord {
  claimKind?: string;
  basis: string;
  ratioBasisPoints?: number;
  currency?: string;
  deductibleMinor?: number;
  parcelCapMinor?: number;
  kilogramCapMinor?: number;
  freightRefundBasisPoints: number;
}

export interface CustomerServiceRuleRecord extends VersionClosureEcho {
  objectId: string;
  version: string;
  scope: string;
  status: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  publishedAt: string;
  contentRegistered: boolean;
  content?: {
    serviceProduct?: string;
    customerContract?: string;
    responsibleParty: string;
    scope: string;
    registeredAt: string;
    claimDeadlines: ClaimDeadlineRecord[];
    minimumMaterials: MinimumMaterialsRecord[];
    claimCompensations: ClaimCompensationRecord[];
  };
}

// 响应体按 kind 判别:各册子的行形状互不相同(传输层注释原话),合成一个字段并集
// 会让页面在错误的形状上「读得通」。kind 由服务端随响应回显,这里以它作判别子。page 各种共用一格。
export type CommercialPolicyListResponseBody = { page: CataloguePage } & (
  | { outcome: 'COMMERCIAL_POLICIES_LISTED'; kind: 'ACCEPTANCE_RULE_PACKAGE'; policies: RulePackageRecord[] }
  | { outcome: 'COMMERCIAL_POLICIES_LISTED'; kind: 'PRE_ACCEPTANCE_CONTROL'; policies: PreAcceptanceControlRecord[] }
  | { outcome: 'COMMERCIAL_POLICIES_LISTED'; kind: 'PRICE_POLICY'; policies: PricePolicyRecord[] }
  | { outcome: 'COMMERCIAL_POLICIES_LISTED'; kind: 'SETTLEMENT_POLICY'; policies: SettlementPolicyRecord[] }
  | { outcome: 'COMMERCIAL_POLICIES_LISTED'; kind: 'AS_OF_POLICY'; policies: AsOfPolicyRecord[] }
  | { outcome: 'COMMERCIAL_POLICIES_LISTED'; kind: 'AUTHORIZATION_RULE'; policies: AuthorizationRuleRecord[] }
  | { outcome: 'COMMERCIAL_POLICIES_LISTED'; kind: 'CREDIT_POLICY'; policies: CreditPolicyRecord[] }
  | {
      outcome: 'COMMERCIAL_POLICIES_LISTED';
      kind: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY';
      policies: PreAcceptanceFinancialControlPolicyRecord[];
    }
  | { outcome: 'COMMERCIAL_POLICIES_LISTED'; kind: 'CUSTOMER_SERVICE_RULE'; policies: CustomerServiceRuleRecord[] }
);

export interface ControlBindingRecord {
  chargeScope: string;
  policyId?: string;
  inapplicabilityBasis?: string;
}

// contentRegistered 是服务端给的显式布尔,页面不拿 bindings.length 去推它:**没登记
// 正文**与**登记了正文但零约定**都表现为空数组,而两者的恢复动作相反(前者去登记正文,
// 后者无事可做)。少了这个布尔,两态在页面上只能撞成同一句话。
export interface CustomerContractRecord extends VersionClosureEcho {
  objectId: string;
  version: string;
  scope: string;
  status: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  publishedAt: string;
  contentRegistered: boolean;
  /** 这一版旁边有没有至少一条签署证据。缺键与 false 都是还没有。 */
  signingEvidenceRegistered?: boolean;
  rulePackageId?: string;
  /** 合同指名的货主客户账户（正文一格）；正文未登记或 0037 之前写下的旧行缺席。 */
  customerAccountId?: string;
  /** 合同写明的可用产品。键缺席即这一版没写，不限产品；写了就至少一个，按标识排。 */
  serviceProductIds?: string[];
  declaredAt?: string;
  bindings: ControlBindingRecord[];
  /** 合同层交付条件（第三层，票 25），与 0012 正文各自可缺：键缺席即这一版没有合同层声明，不由 contentRegistered 推。 */
  deliveryConditions?: DeliveryConditionRecord;
  /**
   * 销售价格约定（ADR-0380）。键缺席即这一版合同没有这一格（旧规范化版本）：页面写「计价范围取自结算账户的采用登记」，
   * 不拿空列表去推。sources 按合同声明的顺序；noSellPriceBasis 在场即显式不计销售价。
   */
  sellPriceArrangement?: SellPriceArrangementRecord;
}

export interface SellPriceArrangementRecord {
  sources: { pricingScope: string }[];
  noSellPriceBasis?: string;
}

export interface CustomerContractListResponseBody {
  outcome: 'CUSTOMER_CONTRACTS_LISTED';
  contracts: CustomerContractRecord[];
  page: CataloguePage;
}

// 供应商协议册（0021 正文；读口逐键透出见后端 supplierAgreementBody 注释，票 admin-write-faces/19 在这里镜像）。
// 上列的是协议**版本壳**，正文左连接：contentRegistered 与合同页同款显式布尔——壳在正文缺是合法状态（壳可先
// 入册，正文随发布登记），页面不拿正文键的有无去推它：**没登记正文**与**登记了正文但某键为空**都可能表现为
// 键缺席，恢复动作相反（前者去发布正文，后者是响应不合契约、要查写侧），页面必须先看布尔。正文各键只在布尔
// 为真时在场（与 Go 侧 omitempty 同形）；agreementEffectiveEndsAt 在正文在场时也可缺，协议区间无上界是合法声明。
// 方向不在这里：领域恒为 BUY、库上不成列，后端刻意不透，前端转写一个常量等于为同一件事立第二个口径。
export interface SupplierAgreementRecord {
  profile?: import('./agreement-management').AgreementProfile;
  events?: import('./agreement-management').AgreementEvent[];
  submitter?: string;
  approver?: string;
  publisher?: string;
  submittedAt?: string;
  approvedAt?: string;
  objectId: string;
  version: string;
  scope: string;
  status: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  publishedAt: string;
  contentRegistered: boolean;
  /** 这一版旁边有没有至少一条签署证据。缺键与 false 都是还没有。 */
  signingEvidenceRegistered?: boolean;
  supplier?: string;
  legalEntity?: string;
  purchasePlan?: string;
  /** purchasePlan 之外另约定的采购价卡，按声明顺序；没约定缺席。 */
  additionalPurchasePlans?: string[];
  /** 收费发生条件，按原因排序；一个都没声明时缺席。 */
  chargeConditions?: ChargeConditionPayload[];
  /** 责任条款；整节没约定时缺席。 */
  liability?: SupplierLiabilityPayload;
  agreementScope?: string;
  agreementEffectiveStartsAt?: string;
  agreementEffectiveEndsAt?: string;
  registeredAt?: string;
  /** 收尾回显（ADR-0233）：被截止的版本在此交回最新一条更正的终点；没截止过缺席。 */
  selectionEndsAt?: string;
  /** 退役回显：让位给哪一版、何时起不再参选；没退役缺席。 */
  successorVersion?: string;
  retiredAt?: string;
}

export interface SupplierAgreementListResponseBody {
  outcome: 'SUPPLIER_AGREEMENTS_LISTED';
  agreements: SupplierAgreementRecord[];
  page: CataloguePage;
}

// 法人身份层在答复里的四格（ADR-0145 决定一、二；后端 identityLayerBody，目录行与修订历史行共用）。
// identityLayerRegistered 是显式布尔：为假即这笔修订登记于身份层落地之前，国家与号都没有，页面如实写
// identityLayerAbsentNote，不拿空数组去推。更正依据只在这笔修订是身份更正时在场。
export interface IdentityLayerRecord {
  identityLayerRegistered: boolean;
  registrationCountry?: string;
  lifetimeRegistrationNumbers?: LifetimeRegistrationNumberRecord[];
  identityCorrectionBasis?: string;
}

/** 一个终身注册号：类型码取自注册号类型目录的身份层（按注册国家 / 地区解），号原样。 */
export interface LifetimeRegistrationNumberRecord {
  typeCode: string;
  number: string;
}

// 注册号类型目录一行（ADR-0145 决定一；后端 registrationNumberTypeBody）：类型的最新修订。layer 是封闭两词
// IDENTITY（终身注册号）/ PROFILE（资料层的号），两层各只收自己那一类。停用两件只在已停用时在场——看键在不在，
// 不拿空串推。
export interface RegistrationNumberTypeRecord {
  tenantId: string;
  countryCode: string;
  typeCode: string;
  revision: number;
  typeName: string;
  layer: string;
  formatPattern: string;
  /** 校验位算法的原词；不核对校验位时没有这一格。 */
  checkDigit?: string;
  basis: string;
  status: string;
  effectiveFrom: string;
  deactivatedAt?: string;
  deactivationBasis?: string;
  registeredAt: string;
}

export interface RegistrationNumberTypeListResponseBody {
  outcome: string;
  registrationNumberTypes: RegistrationNumberTypeRecord[];
  page: CataloguePage;
}

// 法人资料（ADR-0145 决定三；后端 legalEntityProfileRevisionBody 与 legalEntityProfileEffectiveRevisionBody）：修订历史行、
// 按时点解析答出的那一笔、登记口的一项共用这几格，读写两个方向一个样子。invoicingRegistered 是显式布尔：为假即这笔修订
// 不带开票资料，页面照写，不拿 invoiceTitle 缺席去推。
export interface RegisteredAddressRecord {
  country: string;
  lines: string[];
  /** 单列的城市、省州（地址上的写法）与邮编；没填的缺席，街道门牌仍在 lines 里。 */
  city?: string;
  subdivision?: string;
  postalCode?: string;
}

export interface TaxRegistrationNumberRecord {
  /** 点名的发号国家 / 地区（中国公司的德国 EORI 填 DE）；缺席即公司自己的注册国家 / 地区。 */
  countryCode?: string;
  typeCode: string;
  number: string;
  /** 有效期的最后一天（YYYY-MM-DD）；缺席即长期有效。 */
  validUntil?: string;
}

/** 公司概况：法律形式、成立日期（YYYY-MM-DD）、注册资本与上级公司（同租户另一个公司主体的编码）。各格都可缺。 */
export interface CompanyFactsRecord {
  commonName?: string;
  englishName?: string;
  legalForm?: string;
  incorporationDate?: string;
  registeredCapital?: { amount: string; currency: string };
  parentLegalEntityId?: string;
}

/** 公司标志：PNG 或 JPEG，data 是图的字节的标准 base64。 */
export interface ProfileLogoRecord {
  mediaType: string;
  data: string;
}

/** 公司自己的联系方式：总机电话、对外邮箱、网址。与具名的联系人分开；三格都可缺，整个值缺席即这一版不带。 */
export interface ProfileChannelsRecord {
  phone?: string;
  email?: string;
  website?: string;
}

export type ContactPurpose = 'GENERAL' | 'BUSINESS' | 'OPERATIONS' | 'FINANCE' | 'LEGAL';
export interface LegalEntityRepresentativeRecord {
  kind: 'LEGAL_REPRESENTATIVE' | 'RESPONSIBLE_PERSON';
  name: string;
}

export interface ContactSocialAccountRecord {
  platform: string;
  account: string;
}

export interface LegalEntityContactRecord {
  name: string;
  email?: string;
  phone?: string;
  department?: string;
  position?: string;
  purposes?: ContactPurpose[];
  primaryFor?: ContactPurpose[];
  socialAccounts?: ContactSocialAccountRecord[];
}

// 收款账户（ADR-0359 决定三；后端 domain.LegalEntityBankAccount）：法人自己的银行账户，随资料修订版本化。currency 是这个账户
// 收哪种钱，不是结算币种的决定——结算币种仍由结算政策解析。可缺的格缺席即没填，读写两个方向一个样子。
export interface LegalEntityBankAccountRecord {
  label?: string;
  holderName: string;
  bankName: string;
  accountNumber: string;
  swiftCode?: string;
  bankAddress?: string;
  currency: string;
  note?: string;
  /** 境内清算用的行号：联行号（CNAPS）、ABA、Sort Code、BSB。 */
  clearingCode?: string;
  /** 跨境汇款经手的中间行。 */
  intermediaryBankName?: string;
  intermediarySwiftCode?: string;
  /** 真即这个账户是它那个币种的默认收款账户；一个币种至多一个。 */
  defaultForCurrency?: boolean;
}

/** 开票抬头的一个语言版本（ADR-0359 决定四）：language 是 BCP 47 语言标签（zh-Hans、en、zh-Hant），title 是该语言的抬头。 */
export interface LocalizedInvoiceTitleRecord {
  language: string;
  title: string;
}

export interface LegalEntityProfileContent {
  revision: number;
  basis: string;
  effectiveFrom: string;
  registeredAddress: RegisteredAddressRecord;
  taxRegistrationNumbers: TaxRegistrationNumberRecord[];
  invoicingRegistered: boolean;
  invoiceTitle?: string;
  /** 主抬头的语言与其余语言的抬头都挂在主抬头上：没有主抬头就没有开票资料，「资料不全」的判据仍只看主抬头。 */
  invoiceTitleLanguage?: string;
  invoiceTitles?: LocalizedInvoiceTitleRecord[];
  contacts: LegalEntityContactRecord[];
  representative?: LegalEntityRepresentativeRecord;
  officeAddress?: RegisteredAddressRecord;
  correspondenceAddress?: RegisteredAddressRecord;
  /** 缺席即这一版不带收款账户；旧修订读作「未登记收款账户」，不回填（ADR-0359 决定三）。 */
  bankAccounts?: LegalEntityBankAccountRecord[];
  channels?: ProfileChannelsRecord;
  companyFacts?: CompanyFactsRecord;
  logo?: ProfileLogoRecord;
}

export interface LegalEntityProfileRevisionRecord extends LegalEntityProfileContent {
  tenantId: string;
  legalEntityId: string;
  registeredAt: string;
  /** 登记这一笔的操作者（发行方#sub）；册上没记就缺席（registrant.ts）。 */
  registeredBy?: string;
}

// 参与方资料（ADR-0369；后端 businessPartyProfileRevisionBody）：往来单位的资料修订。子格与法人资料同形，各项都可缺——注册地址
// 也可缺，所以不借 LegalEntityProfileContent；names 是其他语言名称。集合格 taxRegistrationNumbers 与 contacts 总是数组。
export interface LocalizedPartyNameRecord {
  language: string;
  name: string;
}

export interface BusinessPartyProfileRevisionRecord {
  commonName?: string;
  logo?: ProfileLogoRecord;
  tenantId: string;
  partyId: string;
  revision: number;
  basis: string;
  effectiveFrom: string;
  registeredAt: string;
  /** 登记这一笔的操作者（发行方#sub）；册上没记就缺席（registrant.ts）。 */
  registeredBy?: string;
  names?: LocalizedPartyNameRecord[];
  registeredAddress?: RegisteredAddressRecord;
  officeAddress?: RegisteredAddressRecord;
  correspondenceAddress?: RegisteredAddressRecord;
  taxRegistrationNumbers: TaxRegistrationNumberRecord[];
  invoicingRegistered: boolean;
  invoiceTitle?: string;
  invoiceTitleLanguage?: string;
  invoiceTitles?: LocalizedInvoiceTitleRecord[];
  contacts: LegalEntityContactRecord[];
  bankAccounts?: LegalEntityBankAccountRecord[];
  channels?: ProfileChannelsRecord;
  /** 服务类型（presentation.ts 的 partyServiceCategoryLabels），照词表次序；这一版没登即缺席。 */
  serviceCategories?: string[];
}

/** effectiveRevision 只在此刻有一笔生效时在场：哪一笔由服务端按领域判法答，页面不另抄一份。 */
export interface BusinessPartyProfileRevisionListResponseBody {
  outcome: string;
  partyId: string;
  effectiveRevision?: number;
  revisions: BusinessPartyProfileRevisionRecord[];
}

/** 通讯录的一行：一家单位此刻生效的那一版资料里的名称与联系人，不带开票资料与收款账户。 */
export interface BusinessPartyContactRecord {
  partyId: string;
  /** 抄自资料的哪一版。 */
  profileRevision: number;
  names?: LocalizedPartyNameRecord[];
  contacts: LegalEntityContactRecord[];
}

export interface BusinessPartyContactListResponseBody {
  outcome: string;
  parties: BusinessPartyContactRecord[];
  page: CataloguePage;
}

export interface LegalEntityProfileRevisionListResponseBody {
  outcome: string;
  legalEntityId: string;
  revisions: LegalEntityProfileRevisionRecord[];
}

// 按时点解析（ADR-0145 决定五、六）：PROFILE_INCOMPLETE 是明确的非成功，随答 incompleteCause；effectiveRevision 只在那一刻
// 有生效的修订时在场——资料不全里「没有开票资料」那一格也带着它。
export interface LegalEntityProfileResolutionResponseBody {
  outcome: string;
  legalEntityId: string;
  at: string;
  incompleteCause?: string;
  effectiveRevision?: LegalEntityProfileContent;
}

// 参与方身份两册（票 admin-remainder-mechanism-batch/01）。partyNameKnown 与合同页
// contentRegistered 同款显式布尔：法人钉着的参与方在册上查无此人是写入门失败才会
// 出现的悬空，页面按缺席如实显示，不拿空串去推、不补占位文本。
export interface GroupLegalEntityRecord extends IdentityLayerRecord {
  tenantId: string;
  legalEntityId: string;
  /** 封闭词转写：本册今天只有 RESPONSIBLE_LEGAL_ENTITY 一格（经营组织没有登记面）。 */
  kind: string;
  partyId: string;
  partyName?: string;
  partyNameKnown: boolean;
  /** 装载时点对生命周期事实的导出：REGISTERED / EFFECTIVE / DEACTIVATED。 */
  status: string;
  revision: number;
  basis: string;
  effectiveFrom: string;
  deactivatedAt?: string;
  deactivationBasis?: string;
  registeredAt: string;
}

export interface GroupLegalEntityListResponseBody {
  outcome: 'GROUP_LEGAL_ENTITIES_LISTED';
  entities: GroupLegalEntityRecord[];
  page: CataloguePage;
}

// 责任法人修订链上的一笔（票 admin-web-group-legal-entities/03；后端 legalEntityRevisionBody）。与目录行
// GroupLegalEntityRecord 同源不同物：没有 status（每一笔各有自己的生效与停用时点，给历史上的每一笔算
// 「此刻的状态」会让被顶替的旧笔各自显出一格状态）、没有 partyName（名称在参与方册上不随法人修订走）。
// 停用两件只在已停用那一笔在场——页面看键在不在，不拿空串推。partyId 每笔都在：法人钉着哪个参与方身份
// 是这一笔修订的内容，两笔之间改了什么由页面并排显，读口不做 diff。
export interface LegalEntityRevisionRecord extends IdentityLayerRecord {
  tenantId: string;
  legalEntityId: string;
  partyId: string;
  revision: number;
  basis: string;
  effectiveFrom: string;
  deactivatedAt?: string;
  deactivationBasis?: string;
  registeredAt: string;
  /** 登记这一笔的操作者（发行方#sub）；册上没记就缺席（registrant.ts）。 */
  registeredBy?: string;
}

// 顶层回显 legalEntityId：换一个法人时上一问的答案可能后到，页面据此核对答的是不是此刻问的那个法人，
// 不拿数组首笔去推（空数组没有首笔）。revisions 按修订号升序；法人不在册答 200 + []（票 03 按 ADR-0022 裁：
// 能力在、册在、只是没有这一个身份），不是 404。
export interface LegalEntityRevisionListResponseBody {
  outcome: 'LEGAL_ENTITY_REVISIONS_LISTED';
  legalEntityId: string;
  revisions: LegalEntityRevisionRecord[];
}

// 方向由持有方→相对方的字段次序表达（CONTEXT：方向由「哪一方对哪一方持有该角色」
// 表达，不另设标志位）。status 是登记进来的关系状态事实（CANDIDATE/EFFECTIVE/
// EXPIRED/REVOKED/SUPERSEDED），不随装载时钟走。
export interface PartyRelationshipRecord {
 approvedAt?:string;
 approvalReference?:string;
  category?: 'DIRECT'|'INTERNAL'|'DELIVERY'|'LEGACY';
  tenantId: string;
  relationshipId: string;
  revision: number;
  holderId: string;
  holderName?: string;
  holderNameKnown: boolean;
  counterpartyId: string;
  counterpartyName?: string;
  counterpartyNameKnown: boolean;
  role: string;
  scope: string;
  basis: string;
  status: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  endedAt?: string;
  endBasis?: string;
  successorId?: string;
  registeredAt: string;
  /** 登记这一笔的操作者（发行方#sub）；册上没记就缺席（registrant.ts）。 */
  registeredBy?: string;
}

export interface PartyRelationshipListResponseBody {
  outcome: 'PARTY_RELATIONSHIPS_LISTED';
  relationships: PartyRelationshipRecord[];
  page: CataloguePage;
  /** 分面计数（ADR-0378 决定六）：本册点名的是 `status`。 */
  facets?: CatalogueFacets;
}

// 参与方身份本体册（票 admin-remainder-mechanism-batch/01 的补格裁定）。它与法人册、
// 关系册并列：一个参与方既可以不是法人、也可以不在任何关系里，被停用的那种恰恰如此，
// 少了本册，身份生命周期的「已登记」与「已停用」两格在管理台没有实例可显。
//
// status 按装载时点导出（REGISTERED / EFFECTIVE / DEACTIVATED）；停用两件只在已停用时
// 在场。这里没有 partyNameKnown：名称就在本册行上，不像法人与关系那样要左连接过来。
/** 往来单位在一个外部系统里的一个编码（ADR-0367 决定三）：purpose 是封闭三词 CUSTOMER / SUPPLIER / PARTY。 */
export interface ExternalReferenceRecord {
  system: string;
  purpose: string;
  code: string;
}

/**
 * 往来单位一笔修订的识别信息（ADR-0367；后端 businessPartyIdentificationBody），目录行与修订历史行共用。四格都可缺：
 * identityLayerRegistered 为假或缺席（这几格落地之前的构建不交它）即这笔修订没带号；外部编码零项时整格缺席。
 */
export interface BusinessPartyIdentificationRecord {
  identityLayerRegistered?: boolean;
  registrationCountry?: string;
  lifetimeRegistrationNumbers?: LifetimeRegistrationNumberRecord[];
  identityCorrectionBasis?: string;
  externalReferences?: ExternalReferenceRecord[];
}

/** 一家单位在关系册上某一侧的段数：`live` 是在用的（候选与已生效），`candidate` 是其中候选（待确认）的。 */
export interface PartyRelationshipTallyRecord {
  live: number;
  candidate: number;
}

// 资料摘要与身份原件分开，避免将关联公司的注册号写回单位身份。
export interface PartyDirectory {
  roles: { holder: boolean; role: string; count: number; candidates: number; scheduled: number }[];
  candidates: number;
  companyIds: string[];
  activeCompanyIds: string[];
  companyId?: string;
  commonName?: string;
  englishName?: string;
  logo?: ProfileLogoRecord;
  country?: string;
  numbers: string[];
  city?: string;
  partners: string[];
  pendingRoles: string[];
  issues: string[];
  relationship: 'NONE' | 'CANDIDATE' | 'EFFECTIVE' | 'SCHEDULED' | 'ENDED';
  cooperating: number;
  scheduled: number;
  customerAccounts: number;
  supplierAgreements: number;
  lastChangedAt: string;
  lastChangedBy?: string;
}
export interface BusinessPartyRecord extends BusinessPartyIdentificationRecord {
  directory?: PartyDirectory;
  tenantId: string;
  partyId: string;
  partyName: string;
  status: string;
  revision: number;
  basis: string;
  effectiveFrom: string;
  deactivatedAt?: string;
  deactivationBasis?: string;
  registeredAt: string;
  /**
   * 类别（ADR-0378 决定三）：它此刻持有的各个参与方角色，被未停用的责任法人钉着的另有 `OUR_COMPANY`，一项都不成立时只有
   * `NO_ROLE`；永不为空。是装载时点的读数，与同一行的 `status` 同一口径。判定在后端一处，管理台只照着摆
   * （business-party-list.ts 的 partyRolesOf、partyIsOurCompany）。
   */
  categories: string[];
  /** 此刻生效的那一版资料上登的服务类型，照词表次序；没登是空数组。 */
  serviceCategories: string[];
  /** 它名下的关系段数，作为持有方（它担任角色）与作为相对方各记；只是行数，不带判断。 */
  relationshipCounts: { asHolder: PartyRelationshipTallyRecord; asCounterparty: PartyRelationshipTallyRecord };
  /**
   * 此刻生效的那一版资料上的联系人里摆给名录的那一位：优先日常联系、商务及其他主要联系人，其次按登记顺序；没登联系人
   * 即缺席。contactCount 是那一版一共登了几位。
   */
  leadContact?: { name: string; phone?: string; email?: string };
  contactCount: number;
  /** 它担任角色所面对的各方（在用关系的相对方去重）：parties 是家数，names 至多带头几家的名称，按名称排。 */
  heldToward: { parties: number; names: string[] };
}

export interface BusinessPartyListResponseBody {
  outcome: 'BUSINESS_PARTIES_LISTED';
  parties: BusinessPartyRecord[];
  page: CataloguePage;
  /** 分面计数（ADR-0378 决定六）：本册点名的是 `categories`、`serviceCategories` 与 `status`。 */
  facets?: CatalogueFacets;
}

// 业务参与方修订链上的一笔（票 admin-web-group-legal-entities/12；后端 businessPartyRevisionBody）。与目录行
// BusinessPartyRecord 同源不同物：没有 status，理由同 LegalEntityRevisionRecord。**有 partyName**——这是本册比
// 法人修订行多出的一格：名称登在参与方册自己的行上、随修订走，「名称从哪份换到哪份」正是两笔之间改了什么的
// 一部分；法人修订行不带名称是因为名称不在法人册上，两者是表形的差别不是口径分歧。停用两件只在已停用那一笔
// 在场——页面看键在不在，不拿空串推。读口不做 diff，两笔之间改了什么由页面并排显。
export interface BusinessPartyRevisionRecord extends BusinessPartyIdentificationRecord {
  tenantId: string;
  partyId: string;
  partyName: string;
  revision: number;
  basis: string;
  effectiveFrom: string;
  deactivatedAt?: string;
  deactivationBasis?: string;
  registeredAt: string;
  /** 登记这一笔的操作者（发行方#sub）；册上没记就缺席（registrant.ts）。 */
  registeredBy?: string;
}

// 顶层回显 partyId，revisions 按修订号升序，参与方不在册答 200 + []——三条与 LegalEntityRevisionListResponseBody
// 同裁决（票 12 沿票 03 按 ADR-0022）。
export interface BusinessPartyRevisionListResponseBody {
  outcome: 'BUSINESS_PARTY_REVISIONS_LISTED';
  partyId: string;
  revisions: BusinessPartyRevisionRecord[];
}

// 货主客户账户册（票 admin-write-faces/04）——ADR-0003 三级边界的第三级。账户面向一个货主
// 客户建立、必须显式关联其客户参与方（PC CONTEXT），所以它与法人册同形而不与身份本体册
// 同形：名称不在本册行上，从参与方册左连接转写，customerPartyNameKnown 为假是写入门失败
// 才会出现的悬空引用。status 按装载时点导出（REGISTERED / EFFECTIVE / DEACTIVATED），
// 表上没有状态列。
export interface CustomerAccountRecord {
  tenantId: string;
  accountId: string;
  customerPartyId: string;
  customerPartyName?: string;
  customerPartyNameKnown: boolean;
  status: string;
  revision: number;
  basis: string;
  effectiveFrom: string;
  deactivatedAt?: string;
  deactivationBasis?: string;
  registeredAt: string;
  /** 登记这一笔的操作者（发行方#sub）；册上没记就缺席（registrant.ts）。 */
  registeredBy?: string;
}

export interface CustomerAccountListResponseBody {
  outcome: 'CUSTOMER_ACCOUNTS_LISTED';
  accounts: CustomerAccountRecord[];
  page: CataloguePage;
}

// 产品—渠道映射册（票 admin-remainder-mechanism-batch/02）。channels 为空数组即显式
// 登记的“未配置”绑定——那是登记者说出的商业声明（该产品尚无可用渠道候选），不是
// 数据缺件，页面据此如实显示。行上没有状态字段：映射没有独立状态代数，是否参与新的
// 渠道决策由消费方对有效区间判断。
export interface ProductChannelMappingRecord {
  tenantId: string;
  mappingId: string;
  revision: number;
  productObjectId: string;
  productVersionLabel: string;
  channels: string[];
  basis: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  registeredAt: string;
}

export interface ProductChannelMappingListResponseBody {
  outcome: 'PRODUCT_CHANNEL_MAPPINGS_LISTED';
  mappings: ProductChannelMappingRecord[];
  page: CataloguePage;
}

/** 一个映射的整条修订链，按修订号升序；顶层回显映射标识，供抽屉核对答的是不是此刻问的那个映射。 */
export interface ProductChannelMappingRevisionListResponseBody {
  outcome: 'PRODUCT_CHANNEL_MAPPING_REVISIONS_LISTED';
  mappingId: string;
  revisions: ProductChannelMappingRecord[];
}

// 修订历史按映射取，映射标识在路径上而不在查询串，与目录口共用同一个 Intake——判据同 listBusinessPartyRevisions。
export function listProductChannelMappingRevisions(
  mappingId: string,
): Promise<ApiResult<ProductChannelMappingRevisionListResponseBody>> {
  return exchangeMasterData<ProductChannelMappingRevisionListResponseBody>(
    `/commercial-product-channel-mappings/${encodeURIComponent(mappingId)}/revisions`,
  );
}

// 渠道产品册：映射、账号使用授权与择优取数指着的那一串渠道标识在这里有正文。provider 是渠道服务方（卖这项服务、开面单、
// 开账单的那一方，经渠道商买的就是渠道商）；carrier 是标称承运商，只供人看与筛，可缺。行上没有状态：停用是带结束时刻的
// 修订，还收不收新的引用由消费方对区间判断，判据同映射册。
export interface ChannelProductRecord {
  tenantId: string;
  channelProductId: string;
  revision: number;
  name: string;
  providerPartyId: string;
  carrierPartyId?: string;
  basis: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  registeredAt: string;
}

export interface ChannelProductListResponseBody {
  outcome: 'CHANNEL_PRODUCTS_LISTED';
  channelProducts: ChannelProductRecord[];
  page: CataloguePage;
}

export interface ChannelProductRevisionListResponseBody {
  outcome: 'CHANNEL_PRODUCT_REVISIONS_LISTED';
  channelProductId: string;
  revisions: ChannelProductRecord[];
}

export function listChannelProducts(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ChannelProductListResponseBody>> {
  return exchangeMasterData<ChannelProductListResponseBody>(catalogueRequestPath('/commercial-channel-products', conditions, after));
}

export function listChannelProductRevisions(channelProductId: string): Promise<ApiResult<ChannelProductRevisionListResponseBody>> {
  return exchangeMasterData<ChannelProductRevisionListResponseBody>(
    `/commercial-channel-products/${encodeURIComponent(channelProductId)}/revisions`,
  );
}

// 渠道账号使用授权册：账号持有人（grantor）允许本公司（grantee）在一段期间、一个范围里用它在某个渠道产品上的账号。status
// 只有 PUBLISHED 与 REVOKED；自然到期不是状态，由有效区间对时点判。撤销两格只在撤销后在场。
export interface ChannelAccountUseRecord {
  tenantId: string;
  authorizationId: string;
  revision: number;
  account: string;
  grantor: string;
  grantee: string;
  channel: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  status: 'PUBLISHED' | 'REVOKED';
  publishedAt: string;
  revokedAt?: string;
  revocationBasis?: string;
  registeredAt: string;
}

export interface ChannelAccountUseListResponseBody {
  outcome: 'CHANNEL_ACCOUNT_USES_LISTED';
  channelAccountUses: ChannelAccountUseRecord[];
  page: CataloguePage;
}

export function listChannelAccountUses(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ChannelAccountUseListResponseBody>> {
  return exchangeMasterData<ChannelAccountUseListResponseBody>(catalogueRequestPath('/commercial-channel-account-uses', conditions, after));
}

/** 一笔授权的整条修订链：改过几次有效期、撤销的依据与时刻都在里面。 */
export interface ChannelAccountUseRevisionListResponseBody {
  outcome: 'CHANNEL_ACCOUNT_USE_REVISIONS_LISTED';
  authorizationId: string;
  revisions: ChannelAccountUseRecord[];
}

export function listChannelAccountUseRevisions(authorizationId: string): Promise<ApiResult<ChannelAccountUseRevisionListResponseBody>> {
  return exchangeMasterData<ChannelAccountUseRevisionListResponseBody>(
    `/commercial-channel-account-uses/${encodeURIComponent(authorizationId)}/revisions`,
  );
}

// 本文件的目录读口都已迁到 ADR-0144（票 catalogue-read-pagination-rollout/11）：收条件与游标，答复带 page。两样都可缺——缺即
// 第一页、缺省序、不筛，表单候选与名称转写这些不翻页的调用方照旧拿到第一页。可排维与筛选维以读口的声明为准，这里不抄一份。
export function listServiceProducts(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ServiceProductListResponseBody>> {
  return exchangeMasterData<ServiceProductListResponseBody>(
    catalogueRequestPath('/commercial-service-products', conditions, after),
  );
}

export interface ScopeNameRecord {
  scope: string;
  name: string;
}

export function listScopeNames(): Promise<ApiResult<{ outcome: string; scopes: ScopeNameRecord[] }>> {
  return exchangeMasterData('/commercial-scope-names');
}

export function registerScopeName(scope: string, name: string): Promise<ApiResult<{ outcome: string }>> {
  return postMasterData('/commercial-scope-name-registrations', { scope, name });
}

export function registerDisplayName(objectId: string, version: string, name: string): Promise<ApiResult<{ outcome: string }>> {
  return postMasterData('/commercial-service-product-display-name-registrations', { objectId, version, name });
}

/**
 * 策略目录一问的条件。kind 是册子选择器（ADR-0144 决定四）：保持原义、不兼作筛选维，但与检索、筛选、排序并在同一组条件里——
 * 游标摘要覆盖它，页面的条件签名也就覆盖它，换册即回第一页。
 */
export type CommercialPolicyConditions = CatalogueConditions & {
  readonly selectors: { readonly kind: CommercialPolicyKind };
};

export function commercialPolicyConditions(
  kind: CommercialPolicyKind,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): CommercialPolicyConditions {
  return { ...conditions, selectors: { kind } };
}

export function listCommercialPolicyPage(
  conditions: CommercialPolicyConditions,
  after: string | null = null,
): Promise<ApiResult<CommercialPolicyListResponseBody>> {
  return exchangeMasterData<CommercialPolicyListResponseBody>(
    catalogueRequestPath('/commercial-policies', conditions, after),
  );
}

/** 某一种的第一页、缺省序、不筛：表单候选与已知版本用它。 */
export function listCommercialPolicies(
  kind: CommercialPolicyKind,
): Promise<ApiResult<CommercialPolicyListResponseBody>> {
  return listCommercialPolicyPage(commercialPolicyConditions(kind));
}

/**
 * 每一类一个模块级读函数。取数层按读函数本身认缓存（query/answers.ts 的 loaderKey），各页、各表单都从这里取同一个函数，
 * 同一类的册面才是同一份缓存；各自现写一个箭头，同一册就各读各的、各存一份。
 */
export const commercialPolicyLoaders: {
  readonly [Kind in CommercialPolicyKind]: () => Promise<ApiResult<CommercialPolicyListResponseBody>>;
} = {
  ACCEPTANCE_RULE_PACKAGE: () => listCommercialPolicies('ACCEPTANCE_RULE_PACKAGE'),
  PRE_ACCEPTANCE_CONTROL: () => listCommercialPolicies('PRE_ACCEPTANCE_CONTROL'),
  PRICE_POLICY: () => listCommercialPolicies('PRICE_POLICY'),
  SETTLEMENT_POLICY: () => listCommercialPolicies('SETTLEMENT_POLICY'),
  AS_OF_POLICY: () => listCommercialPolicies('AS_OF_POLICY'),
  AUTHORIZATION_RULE: () => listCommercialPolicies('AUTHORIZATION_RULE'),
  CREDIT_POLICY: () => listCommercialPolicies('CREDIT_POLICY'),
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: () => listCommercialPolicies('PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY'),
  CUSTOMER_SERVICE_RULE: () => listCommercialPolicies('CUSTOMER_SERVICE_RULE'),
};

// 合同与协议各走自己的路径,不并进 /commercial-policies 的 kind 分派:那个参数分的是
// 「商业规则与策略」一页里的五个页签,而这两样是管理台上两张独立的页(裁决与理由在
// 后端 query_commercial_relations.go 的文件注释)。
export function listCustomerContracts(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<CustomerContractListResponseBody>> {
  return exchangeMasterData<CustomerContractListResponseBody>(
    catalogueRequestPath('/commercial-customer-contracts', conditions, after),
  );
}

export function listSupplierAgreements(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<SupplierAgreementListResponseBody>> {
  return exchangeMasterData<SupplierAgreementListResponseBody>(
    catalogueRequestPath('/commercial-supplier-agreements', conditions, after),
  );
}

// 集团与法人、业务参与方各走自己的路径，判据与合同/协议同一条：管理台上两张独立的
// 页一页一入口，且两册的状态代数不同（身份状态按时点导出、关系状态是登记事实），
// 折进一个带 kind 的入口会让两种状态在同一响应形状里相互冒充。
export function listGroupLegalEntities(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<GroupLegalEntityListResponseBody>> {
  return exchangeMasterData<GroupLegalEntityListResponseBody>(
    catalogueRequestPath('/commercial-group-legal-entities', conditions, after),
  );
}

// 修订历史按法人取，法人标识在路径上而不在查询串：它定位的是资源本身（这个法人的历史），不是在一份列表上
// 挑格；与目录口共用同一个 Intake（隔离读准入随 commercialCatalogue 一格换值），墙前照旧答 403。
export function listLegalEntityRevisions(
  legalEntityId: string,
): Promise<ApiResult<LegalEntityRevisionListResponseBody>> {
  return exchangeMasterData<LegalEntityRevisionListResponseBody>(
    `/commercial-group-legal-entities/${encodeURIComponent(legalEntityId)}/revisions`,
  );
}

// 法人资料的修订历史与按时点解析（票 legal-entity-profile/03、05），法人标识在路径上，判据同 listLegalEntityRevisions。
export function listLegalEntityProfileRevisions(
  legalEntityId: string,
): Promise<ApiResult<LegalEntityProfileRevisionListResponseBody>> {
  return exchangeMasterData<LegalEntityProfileRevisionListResponseBody>(
    `/commercial-group-legal-entities/${encodeURIComponent(legalEntityId)}/profile-revisions`,
  );
}

// 参与方资料的修订历史（ADR-0369），往来单位标识在路径上；答复带此刻有效那一笔的修订号。
export function listBusinessPartyProfileRevisions(
  partyId: string,
): Promise<ApiResult<BusinessPartyProfileRevisionListResponseBody>> {
  return exchangeMasterData<BusinessPartyProfileRevisionListResponseBody>(
    `/commercial-business-parties/${encodeURIComponent(partyId)}/profile-revisions`,
  );
}

// 跨单位找联系人用：一行一家往来单位，公司主体所在的单位不在里面（它的联系人登在公司主体上）。
export function listBusinessPartyContacts(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<BusinessPartyContactListResponseBody>> {
  return exchangeMasterData<BusinessPartyContactListResponseBody>(
    catalogueRequestPath('/commercial-business-party-contacts', conditions, after),
  );
}

// 时点走查询串 at（RFC 3339）：问的是同一个资源在那一刻的样子，不是另一个资源。
export function resolveLegalEntityProfile(
  legalEntityId: string,
  at: string,
): Promise<ApiResult<LegalEntityProfileResolutionResponseBody>> {
  return exchangeMasterData<LegalEntityProfileResolutionResponseBody>(
    `/commercial-group-legal-entities/${encodeURIComponent(legalEntityId)}/profile-resolution?at=${encodeURIComponent(at)}`,
  );
}

// 登记表单的国家与号类型候选从这里取（票 legal-entity-profile/04 第 1 项），按层与国家由读口收窄（registration-number-type-
// candidates.ts）。只是候选：目录里有没有这一国家、号合不合那一类的格式，登记时由服务端按目录判（ADR-0145 决定一），表单不据此拦。
export function listRegistrationNumberTypes(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<RegistrationNumberTypeListResponseBody>> {
  return exchangeMasterData<RegistrationNumberTypeListResponseBody>(
    catalogueRequestPath('/commercial-registration-number-types', conditions, after),
  );
}

// 注册号类型的参考配置（后端 registrationNumberTypeReferenceBody）：随产品发布的各国家 / 地区的类型。产品不带任何目录条目，
// 本公司要先采用其中几类（或自己登记），登记公司主体和往来单位时才有类型可选。答的是产品内容，各公司看到的一样。
export interface RegistrationNumberTypeReferenceItemRecord {
  typeCode: string;
  name: string;
  /** IDENTITY（终身注册号）/ PROFILE（资料层的号）。 */
  layer: string;
  format: string;
  /** 校验位算法的原词；不核对校验位时没有这一格。 */
  checkDigit?: string;
  /** 随参考配置发布的合成样例，不指向任何真实主体。 */
  samples: string[];
}

export interface RegistrationNumberTypeReferenceRecord {
  /** 「标识@版本」，采用时原样填进登记口的 adopt。 */
  reference: string;
  countryCode: string;
  version: number;
  title: string;
  source: string;
  types: RegistrationNumberTypeReferenceItemRecord[];
}

export interface RegistrationNumberTypeReferenceListResponseBody {
  outcome: string;
  references: RegistrationNumberTypeReferenceRecord[];
}

export function listRegistrationNumberTypeReferences(): Promise<ApiResult<RegistrationNumberTypeReferenceListResponseBody>> {
  return exchangeMasterData<RegistrationNumberTypeReferenceListResponseBody>('/commercial-registration-number-type-references');
}

// 随产品发布的全部参考配置（后端 referenceConfigurationBody）：规则包里引提交条件、时点语义的格从这里列候选。
export interface ReferenceConfigurationRecord {
  /** `REFCFG-1:标识@版本`，原样填进引用格。 */
  citation: string;
  identifier: string;
  version: number;
  title: string;
}

export interface ReferenceConfigurationListResponseBody {
  outcome: string;
  references: ReferenceConfigurationRecord[];
}

export function listReferenceConfigurations(): Promise<ApiResult<ReferenceConfigurationListResponseBody>> {
  return exchangeMasterData<ReferenceConfigurationListResponseBody>('/commercial-reference-configurations');
}

// 随产品发布的产品模板（后端 productTemplateBody）：给某一类服务产品起草接单规则包的起点，只带与租户无关的几格。各码与
// 引用串是发布载荷里原样用的词；三张表恒为数组。
export interface ProductTemplateRecord {
  citation: string;
  identifier: string;
  version: number;
  title: string;
  note: string;
  serviceForm: string;
  acceptanceRulePackage: {
    rules: { category: string; reference: string }[];
    applicableGroups: string[];
    asOfPolicies: { judgment: string; semantics: string }[];
  };
}

export interface ProductTemplateListResponseBody {
  outcome: string;
  templates: ProductTemplateRecord[];
}

export function listProductTemplates(): Promise<ApiResult<ProductTemplateListResponseBody>> {
  return exchangeMasterData<ProductTemplateListResponseBody>('/commercial-product-templates');
}

/**
 * 登记一笔注册号类型修订（后端 registrationjson.RegistrationNumberTypeDocument）。两种写法二选一：带 adopt 是采用参考配置，
 * 名称、层、格式与依据取自那一版，这四格不许另写；不带是本公司自己登记，四格都要给。修订 1 是登记，其后是内容更正，
 * 更正不许改层。
 */
export interface RegistrationNumberTypeRegistrationPayload {
  countryCode: string;
  typeCode: string;
  revision: number;
  effectiveFrom: string;
  adopt?: string;
  name?: string;
  layer?: string;
  format?: string;
  /** 校验位算法的原词；不核对就不带。采用项不带（取自参考配置）。 */
  checkDigit?: string;
  basis?: string;
}

/** 两个写口共用的答复：outcome 是 REGISTERED / DEACTIVATED / ALREADY_REGISTERED / CONTENT_CONFLICT / NOT_ACCEPTED / NOT_FOUND，未受理时 cause 带一句原因。 */
export interface RegistrationNumberTypeWriteResponseBody {
  outcome: string;
  cause?: string;
}

/** 线格式是批文外壳里恰好一项（与受控批量口同形）；租户取自登录身份，载荷里不带。 */
export function registerRegistrationNumberType(
  payload: RegistrationNumberTypeRegistrationPayload,
): Promise<ApiResult<RegistrationNumberTypeWriteResponseBody>> {
  return postMasterData<RegistrationNumberTypeWriteResponseBody>('/commercial-registration-number-type-registrations', { types: [payload] });
}

/** 停用是修订链上的新一笔：revision 是册上最新修订加一，错位即拒。停用之后这一类不再收新修订，也不能再启用。 */
export interface RegistrationNumberTypeDeactivationPayload {
  countryCode: string;
  typeCode: string;
  revision: number;
  basis: string;
  at: string;
}

export function deactivateRegistrationNumberType(
  payload: RegistrationNumberTypeDeactivationPayload,
): Promise<ApiResult<RegistrationNumberTypeWriteResponseBody>> {
  return postMasterData<RegistrationNumberTypeWriteResponseBody>('/commercial-registration-number-type-deactivations', {
    deactivations: [payload],
  });
}

export function listPartyRelationships(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<PartyRelationshipListResponseBody>> {
  return exchangeMasterData<PartyRelationshipListResponseBody>(
    catalogueRequestPath('/commercial-party-relationships', conditions, after),
  );
}

export function listBusinessParties(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<BusinessPartyListResponseBody>> {
  return exchangeMasterData<BusinessPartyListResponseBody>(
    catalogueRequestPath('/commercial-business-parties', conditions, after),
  );
}

// 修订历史按参与方取，参与方标识在路径上而不在查询串，与目录口共用同一个 Intake——判据同 listLegalEntityRevisions。
export function listBusinessPartyRevisions(
  partyId: string,
): Promise<ApiResult<BusinessPartyRevisionListResponseBody>> {
  return exchangeMasterData<BusinessPartyRevisionListResponseBody>(
    `/commercial-business-parties/${encodeURIComponent(partyId)}/revisions`,
  );
}

// 客户账户册与客户合同同页分签却各走自己的入口：合同上列的是商业版本壳（草稿→发布→
// 退役），账户上列的是参与方身份的登记修订（登记→生效→停用），两套状态代数不同——判据
// 与上面身份/关系两口分立那条同一句。
//
// 本册读口已迁到 ADR-0144（票 catalogue-read-pagination/02）：收条件与游标，答复带 page。两样都可缺——缺即第一页、缺省序、
// 不筛，不翻页的调用方照旧拿到第一页。可排维与筛选维以读口的声明为准，这里不抄一份。
export function listCustomerAccounts(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<CustomerAccountListResponseBody>> {
  return exchangeMasterData<CustomerAccountListResponseBody>(
    catalogueRequestPath('/commercial-customer-accounts', conditions, after),
  );
}

// 货主客户账户的接单依据（领域名「解析键」）：这个账户接单时按哪个范围、哪个公司主体、要哪几种商业依据去找。一个账户按版本登，
// 改就是登新的一版，旧版留着；行存在委托那一侧，口在本上下文。结算两节只在必需依据含结算政策 / 信用政策时在场。
export interface ResolutionKeyVersionRecord {
  version: number;
  /** 从什么时候提交的委托起用；缺席是第一版，从来都作数。 */
  effectiveFrom?: string;
  registeredAt: string;
  registeredBy?: string;
  scope: string;
  legalEntity: string;
  requiredBases: string[];
  settlement?: { counterparty: string; chargeScope: string; currency: string };
  credit?: { level: string; chargeType: string };
}

export interface ResolutionKeyRecord {
  customerAccountId: string;
  /** 服务端按读的那一刻答的：此刻提交的委托用哪一版。 */
  currentVersion: number;
  /** 各版，新的在前。 */
  versions: ResolutionKeyVersionRecord[];
}

export interface ResolutionKeyListResponseBody {
  outcome: 'RESOLUTION_KEYS_LISTED';
  keys: ResolutionKeyRecord[];
}

/** 一个账户一行、各版在行里，读口不分页。 */
export function listResolutionKeys(): Promise<ApiResult<ResolutionKeyListResponseBody>> {
  return exchangeMasterData<ResolutionKeyListResponseBody>('/commercial-resolution-keys');
}

/** 依据里找到的一份：哪一类的哪一版。 */
export interface AcceptanceBasisRecord {
  kind: string;
  objectId: string;
  version: string;
}

/** 一个服务产品的依据找得齐找不齐。产品缺席是接单依据不要服务产品，或范围里没有在用的产品。 */
export interface AcceptanceCheckResultRecord {
  serviceProduct?: string;
  /** 解析结局的原词（Go `ResolutionOutcome`）。 */
  resolution: string;
  reason?: string;
  /** 全找齐了才有：服务端不交出找了一半的结果。 */
  adopted: AcceptanceBasisRecord[];
  missing: string[];
  conflicting: string[];
  /** 要先找到合同才能去找的那几种，合同没找到时还没有问过。 */
  awaitingContract: string[];
}

export interface AcceptanceCheckRecord {
  customerAccountId: string;
  /** 按接单依据的哪一版核的。 */
  keyVersion: number;
  results: AcceptanceCheckResultRecord[];
}

export interface AcceptanceCheckListResponseBody {
  outcome: 'ACCEPTANCE_CHECKS_LISTED';
  checkedAt: string;
  checks: AcceptanceCheckRecord[];
}

/** 每个登了接单依据的账户，此刻提交的委托找不找得齐依据；和接单时用的是同一套判法。只读。 */
export function listAcceptanceChecks(): Promise<ApiResult<AcceptanceCheckListResponseBody>> {
  return exchangeMasterData<AcceptanceCheckListResponseBody>('/commercial-acceptance-checks');
}

/** 只核一个账户：录单选产品时问的就是这一户此刻哪些产品接得了、其余差什么。没登接单依据的账户，checks 是空的。 */
export function checkAcceptanceOf(customerAccountId: string): Promise<ApiResult<AcceptanceCheckListResponseBody>> {
  return exchangeMasterData<AcceptanceCheckListResponseBody>(`/commercial-acceptance-checks?${new URLSearchParams({ customerAccountId })}`);
}

export const resolutionKeyRegistrationEndpoint = '/commercial-resolution-key-registrations';

/** 载荷是受控 CLI `register-resolution-key` 那一份去掉 tenantId；租户取登录身份。 */
export function registerResolutionKey(payload: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(resolutionKeyRegistrationEndpoint, payload);
}

// 映射目录不并进 /commercial-service-products：那边上列版本壳（自票 25 起外加一节可缺的产品层交付条件），
// 这边上列登记册信封（产品×渠道×区间的修订），行形状与修订轴不同（后端读口注释同一条裁决）。
export function listProductChannelMappings(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ProductChannelMappingListResponseBody>> {
  return exchangeMasterData<ProductChannelMappingListResponseBody>(
    catalogueRequestPath('/commercial-product-channel-mappings', conditions, after),
  );
}

// ——以下为在线登记口（ADR-0085，票 admin-write-faces/02 商业片）。
//
// **今天这些请求必然答 403 ACCESS_CHANNEL_NOT_CONFIGURED**，那是诚实答案不是接线缺陷：
// 写准入不另立形（决定一），登记端点挂的是字面量 UnconfiguredIntake{}，与其余命令面同等
// `PAR-INT-01` 证据；墙降当天由装配点换真 Intake 即点亮，本文件一行不用改。
//
// **请求体形状此刻没有契约。** 决定三把「渠道原始载荷 → 登记快照」的翻译划给渠道接入
// 契约、随 `PAR-INT-01` 提供，所以这里不发明字段：页面收的是登记快照 JSON 本体，与受控
// 登记口 `parcel-commercial <子命令> -input` 吃的同一份形状，原样作请求体送出。真渠道
// 接线时以渠道契约为准重谈，不得反过来把这里当成已发布的 Schema。
//
// 与网络那一族还差一格：网络的在线口与 CLI 共用 registrationjson 那份译装，形状被编译期
// 钉住；商业的译装在 cmd/parcel-commercial 的 package main 里，两口只锁得到同一个登记
// 用例。快照形状对不对，今天只有 CLI 文档与人工核对在守（缺口记在票 02 的商业片
// Comment）。

/**
 * 登记种类封闭集。取值与传输层的端点构造函数一一对应；`publication` 之外的种类词与受控
 * CLI 的子命令同源。
 */
export type CommercialRegistrationKind =
  | 'publication'
  | 'business-party'
  | 'legal-entity'
  | 'legal-entity-profile'
  | 'business-party-profile'
  | 'customer-account'
  | 'party-relationship'
  | 'identity-deactivation'
  | 'service-product-form'
  | 'product-channel-mapping'
  | 'channel-product'
  | 'channel-account-use'
  | 'channel-account-use-revocation';

/**
 * 逐类登记端点。路径取「读口册名 + 该类种类词 + -registrations」，与网络、关务、VE
 * 三族同一条命名约定。
 *
 * 发布那一个是例外，取 `/commercial-publications` 不带 `-registrations`：本上下文的动词
 * 是发布，答案代数说的也是发布（`已发布已生效`/`已计划生效`），叫成登记会让它与身份、
 * 映射两族的登记答案混为一谈。它也只有一个端点而不是按对象类别铺一排——服务产品、
 * 规则包、合同、协议与各类策略是同一个发布用例的输入，类别在快照的版本规格里。
 */
export const commercialRegistrationEndpoints: Record<CommercialRegistrationKind, string> = {
  publication: '/commercial-publications',
  'business-party': '/commercial-business-party-registrations',
  'legal-entity': '/commercial-legal-entity-registrations',
  'legal-entity-profile': '/commercial-legal-entity-profile-registrations',
  'business-party-profile': '/commercial-business-party-profile-registrations',
  'customer-account': '/commercial-customer-account-registrations',
  'party-relationship': '/commercial-party-relationship-registrations',
  'identity-deactivation': '/commercial-party-identity-deactivations',
  'service-product-form': '/commercial-service-product-form-registrations',
  'product-channel-mapping': '/commercial-product-channel-mapping-registrations',
  'channel-product': '/commercial-channel-product-registrations',
  'channel-account-use': '/commercial-channel-account-use-registrations',
  'channel-account-use-revocation': '/commercial-channel-account-use-revocations',
};

/**
 * 一类一个端点，本函数按种类取路径而不是裂成八个同形包装。
 *
 * 传输层那边逐类各立一个端点构造函数与一个 Intake 接口，为的是让「把一类的译装接到另一
 * 类的端点上」在编译期就红；那条保护在这里没有落点——快照本体在前端是未翻译的 JSON，
 * 分不分函数都一样送得出去。判据与网络页的 registerNetworkCatalogVersion 同一条。
 */
export function previewNewBusinessParty(snapshot: unknown) {
  return postMasterData<RegistrationResponseBody>('/commercial-business-party-previews', snapshot);
}

export function registerCommercial(
  kind: CommercialRegistrationKind,
  snapshot: unknown,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(commercialRegistrationEndpoints[kind], snapshot);
}

/**
 * 发布答案代数（`application.PublishCommercialAuthorityOutcome` 原名），逐格中文。
 *
 * 本表与下面的声明落点表由「商业规则与策略」页的受控发布签消费（票 admin-write-faces/03 的
 * 裁决：对象类别词表与该页的册词是两条分类轴，处置是把对应关系写在签上与册名旁，而不是对齐
 * 词表或另开纯写页）。两表跟着端点走而不是跟着页面走，所以留在这里。
 *
 * `已计划生效`单列而不并进`已发布已生效`：它入了册，但生效边界未开，**不得用于生产
 * 解析**——两格折成一句「已发布」，操作者会以为这一版此刻就在算数。
 *
 * `发布未决`是答案不是失败：草稿与来源原样保留、一个字节没写，续办是去确认批准角色或
 * 先发布被引对象；折成「提交失败」会让人以为重试有用。
 */
export const publicationOutcomeLabels: Record<string, string> = {
  PUBLISHED_EFFECTIVE: '已发布，已生效：这一版现在起作用。',
  PLANNED_EFFECTIVE: '已发布，尚未生效：到生效时点后才起作用。',
  REPLAYED: '已发布过同样的内容：原版本不变，这次没有新建版本。',
  CONTENT_CONFLICT: '内容冲突：这个版本号已发布过不同的内容，原版本不变。请重新预览，系统会排下一个版本号。',
  PENDING: '发布暂未完成：批准角色还没确认，或正文引用的对象还没发布。没有写入任何内容。',
  SIGNING_EVIDENCE_REQUIRED: '还不能发布：这一版要先登记签署证据。版本没有入册。',
};

/**
 * 声明通道落点的逐格中文（`ports.DeclarationSaveOutcome` 原名）。
 *
 * 与 publicationOutcomeLabels 分表而不并进去：两套代数有重名格。`CONTENT_CONFLICT` 在
 * 版本那一栏说的是同键异内容、改内容要发新版本号；在声明这一栏说的是同一个拥有版本
 * 携带了不同正文——声明随发布固定，改声明必须发新版本，事后补不进去。并表会让其中
 * 一种顶着另一种的中文显示出来。
 */
export const declarationLandingLabels: Record<string, string> = {
  SAVED: '已登记',
  ALREADY_REGISTERED: '这一版已登记过同样的正文，原正文不变。',
  CONTENT_CONFLICT: '内容冲突：这一版已带了不同的正文。正文随发布固定，要改请发新版本。',
};

/**
 * 参与方身份与关系的登记答案代数（`application.PartyRegistryOutcome` 原名）。
 *
 * `未找到`只出现在停用：要停用的身份从未登记。它不是「路由不存在」——能力在、册也在，
 * 登记方要去查的是册面。
 */
export const partyIdentityOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记。',
  DEACTIVATED: '已停用：停用记为新的一笔修订，之前的修订不变。',
  ALREADY_REGISTERED: '已登记过同样的内容，原修订不变。',
  CONTENT_CONFLICT: '内容冲突：这个修订号已登记过不同的内容。要更正，请用下一个修订号登记。',
  NOT_ACCEPTED: '未受理：登记册没有接受这一笔，原因见下。没有写入任何内容。',
  NOT_FOUND: '没有找到这个身份：要停用的对象从未登记。',
};

/** 法人资料登记口的答案代数（`application.LegalEntityProfileRegistrationOutcome` 原名）。资料没有停用，没有 DEACTIVATED。 */
export const legalEntityProfileOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记：新修订从它的生效时点起取代前一修订。',
  ALREADY_REGISTERED: '已登记过同样的资料，原修订不变。',
  CONTENT_CONFLICT: '内容冲突：这个修订号已登记过不同的资料。资料修订不能覆盖，要改请用下一个修订号。',
  NOT_ACCEPTED: '未受理：法人不存在、修订号对不上、地址国家与身份不一致或登记号不合要求等。没有写入任何内容。',
};

/** 参与方资料登记口的答案代数（`application.BusinessPartyProfileOutcome` 原名，ADR-0369）。 */
export const businessPartyProfileOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记：新的一版从它的生效时间起取代上一版。',
  ALREADY_REGISTERED: '已登记过同样的资料，原版本不变。',
  CONTENT_CONFLICT: '没有保存：这家单位的资料刚登了新的一版。请先取消，再打开重新改，免得盖掉那一版改的内容。',
  NOT_ACCEPTED: '未受理：登记册没有接受这一版，原因见下。没有写入任何内容。',
};

// ——参与方关系的结束口（票 ps-external-mark-relations/17）。关系详情抽屉上的「撤销」「到期」两个动作打到这里；替代先只开
// 写口与受控批量口（end-party-relationships），界面另议，所以这里不列它的路径。
//
// 载荷与受控 CLI end-party-relationships 的批文逐字同形（服务端 registrationjson.PartyRelationshipEndingBatchDocument），
// 去掉整批的 tenantId：租户取操作者认证结果，载荷里带了即拒。

/** 一段关系的两种结束。路径名与服务端端点表同一行；不并进 CommercialRegistrationKind——那是登记签各册的封闭集。 */
export const partyRelationshipEndingEndpoints = {
  revocation: '/commercial-party-relationship-revocations',
  expiration: '/commercial-party-relationship-expirations',
} as const;

export type PartyRelationshipEndingAction = keyof typeof partyRelationshipEndingEndpoints;

export function endPartyRelationship(
  action: PartyRelationshipEndingAction,
  payload: unknown,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(partyRelationshipEndingEndpoints[action], payload);
}

/**
 * 结束口的答案代数（`application.PartyRegistryOutcome` 原名，结束口答得出的那几格），逐格中文。`ENDED` 是本次落下终止
 * 修订；重放与冲突照身份族；`NOT_FOUND` 在这里说的是关系不在册。
 */
export const partyRelationshipEndingOutcomeLabels: Record<string, string> = {
  ENDED: '已结束，以前的登记都保留',
  ALREADY_REGISTERED: '已经这样结束过了，没有再写',
  CONTENT_CONFLICT: '它已经以别的时间或依据结束了，一段只能结束一次',
  NOT_ACCEPTED: '没有结束成：时间晚于现在、早于登记时间，或它刚被别人改过。核对时间，或刷新后再试',
  NOT_FOUND: '查不到这一段',
};

// ——旧版收尾的两口（票 party-commercial-uiux/16，ADR-0233）。同一对象换版后旧版只经显式收尾离开新的选择：后继晚于旧版起点的
// 走截止，同起点的走退役。两种各一口，服务端不替登记方挑；界面按两版起点的先后选口，并在确认框里说明落下的是哪一种。
//
// 载荷与受控 CLI register-version-closures 的批文逐字同形（registrationjson.VersionClosureBatchDocument），去掉整批的
// tenantId：租户取操作者认证结果，载荷里带了即拒；在线口各收自己那一节恰一项。

/** 路径名与服务端端点表同一行；键名同批文的节名（cuts / retirements）去掉复数。不并进 CommercialRegistrationKind。 */
export const versionClosureEndpoints = {
  cut: '/commercial-version-successor-cuts',
  retirement: '/commercial-version-retirements',
} as const;

export type VersionClosureMode = keyof typeof versionClosureEndpoints;

/** 收尾口的答复：登记族共用的几格之外，回显落下（或重放认出）的那一次收尾；未受理时这几格缺席。 */
export interface VersionClosureResponseBody extends RegistrationResponseBody {
  correctedStartsAt?: string;
  correctedEndsAt?: string;
  successorVersion?: string;
  retiredAt?: string;
}

export function closeCommercialVersion(
  mode: VersionClosureMode,
  payload: unknown,
): Promise<ApiResult<VersionClosureResponseBody>> {
  return postMasterData<VersionClosureResponseBody>(versionClosureEndpoints[mode], payload);
}
