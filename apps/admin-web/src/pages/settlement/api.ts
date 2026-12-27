// 本文件是 settlement-accounting 上下文的 fetch 出口：费用与计费、对账单、收付款核销、
// 经营核算四页共四个查阅端点（票 admin-skeleton-closure-batch/04），加收付款核销页登记签
// 的两个登记端点（票 sa-cc/31）。形状以 internal/settlementaccounting/adapters/http 下四个
// query_settlement_* 与 register_external_funds_fact 为准，此处只做镜像不虚构。传输与五格判读
// 收敛在共享 catalogue-api，本文件只保留本上下文的类型与查询 / 登记函数。
//
// 各端点合在这一个文件而不按页面分份：四页同属一个上下文、镜像的是同一个 Go 包，
// 拆开就会有几处各自维护同一批字段，而 Go 那侧改一个键时只会有一处跟上。对账单与收付款
// 核销两页曾落在 pages/governance/ 时也是从此处引入的，归位本目录后这条理由不变。
//
// 各列表读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/08、14）：游标、排序、筛选维与 `q` 经 catalogueRequestPath
// 拼进查询串，答复多一格 page；不带条件即裸路径，答第一页。各册点名了哪些维只在 internal/settlementaccounting/ports 的
// catalogue_pages.go 一处。账单册的精确检索只带选择器，请求一字不变；对账单行与账单行两个取行端点不是目录读，也不变。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import type { RegistrationResponseBody } from '../../components/registration';
import type { RangedAuditAnswer, RangedAuditPayload } from './supplier-bill-audit';
import type { SettlementParameterRow } from './parameters';

export type { ApiResult } from '../catalogue-api';

/**
 * 按册分派的三个读口（费用、对账、经营）一问的条件：registry 选哪本册，是选择器——保持原义、不兼作筛选维，但同样进游标摘要
 * （ADR-0144 决定四），换册即回第一页。
 */
export type RegistryConditions<Registry extends string> = CatalogueConditions & {
  readonly selectors: { readonly registry: Registry };
};

export function registryConditions<Registry extends string>(
  registry: Registry,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): RegistryConditions<Registry> {
  return { ...conditions, selectors: { registry } };
}

// —— 费用与计费页（GET /settlement-charges）——

/** 费用册封闭四格，与传输层 ?registry= 分派同词。 */
export type ChargeRegistry = 'customer-charge' | 'supplier-expected-cost' | 'supplier-cost' | 'unbilled-supplier';

/**
 * 一种已到达的确认依据。「到了哪几种」与「这类费用要哪一种」是两张表两个答案，
 * 服务端分两格上列不代算交集，页面同样不算——「确认条件已满足」不该有第三条成立路径。
 */
export interface ChargeConfirmationBasisRecord {
  basisKind: string;
  basis: string;
  recordedAt: string;
}

/**
 * 一条客户费用。币种三件组（原币、合同结算币、换算依据）是从同一个评价采用来的一组，
 * 整组重述不拆散；同币种时 conversionStep 整键不出现，那是「这一步不存在」的正面形状。
 *
 * requiredBasisKind 缺席表示该费用项目在确认条件目录里没有行，与「配了但依据没到」
 * （有 requiredBasisKind 而 confirmationBases 里没有那一种）是两格，续办不同：前者要人去配
 * 条件，后者要人去催依据。confirmedAt 未确认时整键不出现，不为它编造零时刻。
 *
 * 确认时固定的七项（责任法人、结算相对方、收付方向、结算账户、合同或责任依据、主要计费
 * 范围、来源事实）随 ADR-0087 决定一入册，未确认行整键不出现——与 confirmedAt 同一处置，
 * 那是「这一行还没确认」的正面形状，不是缺数据。**页面不得为它们补默认值或由别处推断**：
 * CONTEXT 那句明禁「通过当前组织、当前客户属性或报表筛选临时推断」。
 */
export interface CustomerChargeRecord {
  charge: string;
  feeItem: string;
  evaluation: string;
  /** 封闭三格 ESTIMATED / PROVISIONAL / CONFIRMED；词表在 presentation.ts。 */
  stage: string;
  /** 走到哪、差什么，读面现算的封闭词（ports.CustomerChargeProgress）；老的读口不给时缺席。 */
  progress?: string;
  originalCurrency: string;
  originalAmount: string;
  settlementCurrency: string;
  settlementAmount: string;
  conversionStep?: string;
  confirmationBasis?: string;
  responsibleEntity?: string;
  counterparty?: string;
  /** 封闭二格 RECEIVABLE / PAYABLE；是**收付**方向不是借贷方向，词表在 presentation.ts。 */
  chargeDirection?: string;
  settlementAccount?: string;
  contractBasis?: string;
  primaryChargingScope?: string;
  sourceFact?: string;
  /** 形成这笔费用的计价请求指名的包裹；确认前来源事实还空着时，靠它认出是哪一票。老的读口不给时缺席。 */
  parcels?: string[];
  /** 确认时才固定到这一行的结算相对方（形成时已登在确认事实册上）；确认后整键不出现，以 counterparty 为准。 */
  pendingCounterparty?: string;
  formedAt: string;
  confirmedAt?: string;
  requiredBasisKind?: string;
  /** 结算归属日；确认时形成，此后不变（ADR-0269）。 */
  attributionDate?: string;
  /** 所在的未作废对账单号；缺席即还没出账。登记争议时按它列出一张单上的费用。 */
  billedOn?: string;
  /** 这一笔预估已被替代、不再确认时为 true，否则整键不出现。 */
  superseded?: boolean;
  /** 后一代预估替代了这一笔时在场。新评价合计为零而没有后继时只有 superseded 在场。 */
  supersededBy?: string;
  adjustments: CustomerChargeAdjustment[];
  /** 计价重量：评价进位之后、据以查表的那一个。不是实重。 */
  pricedWeight?: string;
  pricedWeightUnit?: string;
  /** 评价用的实重与尺寸出自哪里：actual-measurement 或 declared-measurement。评价没有测量事实时下面几格都缺席。 */
  weightSource?: string;
  actualWeight?: string;
  actualWeightUnit?: string;
  /** 尺寸三边，由长到短。申报没报尺寸时缺席。 */
  dimensionSides?: string[];
  dimensionUnit?: string;
  /** 出自实测且评价恰好采用一条称重量方时，那条的来源身份。 */
  measurementSource?: string;
  confirmationBases: ChargeConfirmationBasisRecord[];
}

export interface CustomerChargeAdjustment {
  adjustment: string;
  kind: string;
  direction: string;
  settlementAmount: string;
  /** 造成这笔调整的销售评价。商业让利没有。 */
  evaluation?: string;
  /** 商业让利凭的那份授权；别的种类没有。 */
  authorization?: string;
  /** 按包裹结局计收的那一种才有：按原费用的万分之几收。 */
  finalOutcomeRateBps?: number;
  formedAt?: string;
  /** 带走它的那张未作废对账单；缺席即还没出账。 */
  billedOn?: string;
  /** 与费用行同一组计价重量与来源；评价读不出时整组缺席。 */
  pricedWeight?: string;
  pricedWeightUnit?: string;
  weightSource?: string;
  actualWeight?: string;
  actualWeightUnit?: string;
  dimensionSides?: string[];
  dimensionUnit?: string;
  measurementSource?: string;
}

/**
 * 一版供应商预期成本。没有阶段键——整册属预估口径（CONTEXT「预期成本属预估口径，从不进
 * 对账单」），那是册级事实不是行级取值。priorVersion 与 correctionReason 成对缺席表示首版：
 * 计价纠错换版本、原版本保留，一份成本的历史因此是多行而不是一行被改写。
 */
export interface SupplierExpectedCostRecord {
  version: string;
  occurrence: string;
  occurrenceReason: string;
  occurrenceVersion: string;
  occurredAt: string;
  feeItem: string;
  purchaseRuleVersion: string;
  agreement: string;
  /** 这一版所依协议的供应商（ADR-0358 决定一）；本次改动之前形成、还没补记的旧行不带，读作未记。 */
  supplier?: string;
  evaluation: string;
  originalCurrency: string;
  originalAmount: string;
  settlementCurrency: string;
  settlementAmount: string;
  conversionStep?: string;
  priorVersion?: string;
  correctionReason?: string;
  /** 只随失效纠错版本出现：它依的发生项已失效，这一版说的是那份成本不再成立，不能拿来对账（ADR-0232 决定七）。 */
  withdrawn?: boolean;
  /** 接着纠正这一版的那一版；链头上缺席。 */
  replacedBy?: string;
  recordedAt: string;
  /** 所依那一版发生项的范围、事实依据与成员（包裹或集装单元），只供人认出是哪一票、哪一段；发生项读不到时缺席。 */
  occurrenceScope?: string;
  occurrenceBasis?: string;
  occurrenceMembers?: string[];
}

/** 对着一笔成本的一行账单（ports.SupplierCostBillLine）；整行被拒绝的不在里面。 */
export interface SupplierCostBillRecord {
  claim: string;
  claimVersion: string;
  supplierBillNumber?: string;
  line: string;
  claimedAmount: string;
  rejectedAmount: string;
}

/**
 * 该付给供应商的一笔成本（ports.SupplierCostRow）：系统照协议算的只列在用的那一版，与人工登记的合在一本里。金额是最小币单位的整数串；
 * 只有一种来源才有的几格，另一种来源上缺席。supplier 缺席是较早形成、没记下是哪家的。
 */
export interface SupplierCostRecord {
  version: string;
  manual: boolean;
  supplier?: string;
  feeItem: string;
  reason: string;
  currency: string;
  amount: string;
  occurredAt: string;
  recordedAt: string;
  parcels: string[];
  declaration?: string;
  scope?: string;
  occurrenceBasis?: string;
  legalEntity?: string;
  agreement?: string;
  basis?: string;
  original?: string;
  enteredBy?: string;
  withdrawalReason?: string;
  withdrawnBy?: string;
  withdrawnAt?: string;
  /** AWAITING_BILL / ON_BILL / PAYABLE / SUPPLIER_UNRECORDED / WITHDRAWN。 */
  progress: string;
  billedAmount: string;
  payableAmount: string;
  bills: SupplierCostBillRecord[];
}

export interface SupplierCostListResponseBody {
  outcome: 'SUPPLIER_COSTS_LISTED';
  costs: SupplierCostRecord[];
  page: CataloguePage;
  /** 各步各几笔（progress）。 */
  facets?: CatalogueFacets;
}

/** 还有成本没上账单的一家供应商、一种币种（ports.UnbilledSupplierRow）。 */
export interface UnbilledSupplierRecord {
  supplier: string;
  currency: string;
  costCount: number;
  costAmount: string;
  manualCount: number;
  earliestAt: string;
  latestAt: string;
}

export interface UnbilledSupplierListResponseBody {
  outcome: 'UNBILLED_SUPPLIERS_LISTED';
  suppliers: UnbilledSupplierRecord[];
  page: CataloguePage;
}

export interface CustomerChargeListResponseBody {
  outcome: 'CUSTOMER_CHARGES_LISTED';
  charges: CustomerChargeRecord[];
  page: CataloguePage;
  /** 走到每一步的各有几笔（progress）。 */
  facets?: CatalogueFacets;
}

export interface SupplierExpectedCostListResponseBody {
  outcome: 'SUPPLIER_EXPECTED_COSTS_LISTED';
  costs: SupplierExpectedCostRecord[];
  page: CataloguePage;
}

// registry → 结果格的对照，判据同 customs 目录的同名对照表：调用侧按 registry 收窄后拿到
// 单格类型，不必写空分支。
interface ChargeBodyByRegistry {
  'customer-charge': CustomerChargeListResponseBody;
  'supplier-expected-cost': SupplierExpectedCostListResponseBody;
  'supplier-cost': SupplierCostListResponseBody;
  'unbilled-supplier': UnbilledSupplierListResponseBody;
}

/** 收哪些键见 ports.CustomerChargePages、SupplierExpectedCostPages、SupplierCostPages 与 UnbilledSupplierPages。 */
export function listSettlementCharges<Registry extends ChargeRegistry>(
  conditions: RegistryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<ChargeBodyByRegistry[Registry]>> {
  return exchangeMasterData<ChargeBodyByRegistry[Registry]>(catalogueRequestPath('/settlement-charges', conditions, after));
}

// —— 对账单页（GET /settlement-statements）——

/** 对账册封闭三格，与传输层 ?registry= 分派同词。 */
export type StatementRegistry = 'customer-statement' | 'supplier-bill-reception' | 'unbilled-account';

/**
 * 一项异议。裁定三件（结论、依据、时刻）同在或同缺；未裁定时三键皆不出现，页面不代填
 * 「待处理」——那会把「还没人裁」写成一个看起来已经有人处置过的结论。异议挂在单上而不改
 * 单的总额：无争议部分继续确认、开票、付款或核销。
 */
export interface StatementDisputeRecord {
  /** 争议标识：页面在首次提交前生成的幂等键，进技术详情，不当争议号给人看。 */
  dispute: string;
  /**
   * 争议号（ADR-0355）：服务端登记时按单据编号规则取的单据号，页面以它为主标识。与 documentNumberAbsence 恰出其一——没有争议号
   * 的不答空串、不拿争议标识顶。
   */
  documentNumber?: string;
  /** 没有争议号的原因：ISSUED_BEFORE_NUMBERING（上线前开立）或 NUMBERING_TIME_ZONE_NOT_CONFIGURED；界面说法取 vocabulary/document-numbering 的 documentNumberAbsenceNote。 */
  documentNumberAbsence?: string;
  charge: string;
  disputedAmount: string;
  reason: string;
  openedAt: string;
  /** 封闭四格 ACCEPTED / PARTIALLY_ACCEPTED / REJECTED / PENDING_REVIEW；词表在 presentation.ts。 */
  resolution?: string;
  resolutionRef?: string;
  resolvedAt?: string;
}

/**
 * 一笔后续账期纳入。没有金额键——金额永远在费用或调整本体上，纳入只拥有关系。
 * adjustment 缺席是 LATE_CHARGE 的正面形状（迟到费用不得指名调整），不是漏登。
 */
export interface SubsequentInclusionRecord {
  inclusion: string;
  /** 封闭二格 ADJUSTMENT / LATE_CHARGE；词表在 presentation.ts。 */
  kind: string;
  originalPeriod: string;
  subsequentPeriod: string;
  charge: string;
  adjustment?: string;
  includedAt: string;
}

/**
 * 一张已发布对账单。lineCount、adjustmentCount 与 compensationCount 是费用、调整与赔付各几行，不是金额：明细归
 * 详情面，但「这张单里有几行」与「一行都没有」得分得开。总额不由行数派生，两者各自照实
 * 转写——总额严格等于所含明细之和是写口的不变量，读侧重算一遍只会在两处各说一套。
 *
 * voidBasis 与 voidedAt 成对缺席表示未作废。作废不删行不改总额、替代单用新单号，所以
 * 「已作废」是这一行上的留痕而不是它的消失。
 */
export interface CustomerStatementRecord {
  statementNumber: string;
  account: string;
  period: string;
  currency: string;
  totalAmount: string;
  lineCount: number;
  adjustmentCount: number;
  compensationCount: number;
  publishedAt: string;
  legalEntity?: string;
  counterparty?: string;
  /** 已经核到这张单上的净额；退给客户的单上是负数。 */
  receivedAmount?: string;
  settled?: boolean;
  /** 走到哪：DISPUTED / OUTSTANDING / SETTLED / VOIDED，见 ports.CustomerStatementProgress。 */
  progress?: string;
  voidBasis?: string;
  voidedAt?: string;
  disputes: StatementDisputeRecord[];
  subsequentInclusions: SubsequentInclusionRecord[];
}

/**
 * 一份供应商账单主张。auditAuthorityConfigured 照实转写而不折成「可审核」：授权未配置时
 * 审核停在未决，不默认放行也不虚构授权人；译成一个动作可用性就是在读面上替审核步骤
 * 做了那个判断。它是接收那一刻的快照，之后不更新；auditAuthorityConfiguredNow 是读这一刻审核授权册上有没有这一组——审核步骤
 * 在审核那一刻读的是后者，所以「现在审核会不会停在授权未配置」看它。
 *
 * 账单册的几样汇总（票 document-numbering/11）只是求和与计数：classificationCounts 以逐行匹配分类原名作键（MATCHED、
 * QUANTITY_VARIANCE……，界面词经 vocabulary/status），没有的分类没有键；matchedWithoutPayableCount 是已对上而还没有审核应付的
 * 行数，不说它们审得了。金额是最小币单位的整数串。
 */
export interface SupplierBillReceptionRecord {
  /**
   * 主张身份：内部标识与幂等键，页面在首次提交前随机生成（supplier-bill-audit.ts 的 newClaimId），不是给人看的号。票 11 期间录的
   * 主张标识形如「供应商/账单号」，永久留在册上（ADR-0357 决定一）。
   */
  claim: string;
  claimVersion: string;
  supplier: string;
  legalEntity: string;
  period: string;
  currency: string;
  lineCount: number;
  matchCount: number;
  totalClaimedAmount: string;
  classificationCounts: Record<string, number>;
  payableLineCount: number;
  payableAmount: string;
  matchedWithoutPayableCount: number;
  /** 已拒绝、仍在争议中、还没有任何审核结果的金额（ADR-0357）；已通过的就是 payableAmount。 */
  rejectedAmount: string;
  openDisputeAmount: string;
  undecidedAmount: string;
  /** 供应商账单号（外部标识，服务端的账单号册）；缺席读作未记——旧行由 supplier-bills.ts 的 billNumberOf 从主张标识取号显示。 */
  supplierBillNumber?: string;
  auditAuthorityConfigured: boolean;
  auditAuthorityConfiguredNow: boolean;
  /** 这一版走到哪：AWAITING_AUDIT / NO_AUDITOR / DISPUTED / AUDITED / REPLACED。 */
  progress?: string;
  /** 此刻审核授权册上登的那一位「发行方#sub」；早先登成角色名的照册上的字。 */
  auditor?: string;
  /** 此刻登的再批的人：超过升级金额的行由他定付。 */
  escalationApprover?: string;
  /** 这一版此刻等谁定：没审完的看没审的各行，审完了还争着的看争着的各行；没有要定的时缺席。 */
  waitsFor?: string[];
  /** 同一份主张更新的那一版；只在 REPLACED 时有。 */
  replacedBy?: string;
  /** 账单到达的业务时刻（录入的人照来件写），不是落库时刻。 */
  receivedAt: string;
  /** 被追加的原主张；缺席即不是追加主张。 */
  supplementsClaim?: string;
  /** 经管理台接收这一份的操作者 `OPERATOR/<发行方>#<sub>`；缺席即这一份不记提交方。 */
  operationEvidence?: string;
  recordedAt: string;
}

export interface CustomerStatementListResponseBody {
  outcome: 'CUSTOMER_STATEMENTS_LISTED';
  statements: CustomerStatementRecord[];
  page: CataloguePage;
  /** 各步各几张，只有 progress 一维。 */
  facets?: CatalogueFacets;
}

/**
 * 还有钱没出账的一个应收账户（ports.UnbilledAccountRow）。金额是最小币单位的整数串：adjustmentAmount 是借减贷的净额，
 * compensationAmount 为正是抵给客户的。nextClosing 与 nextCutAt 只在会自己出单时有。
 */
export interface UnbilledAccountRecord {
  account: string;
  legalEntity: string;
  counterparty: string;
  currency: string;
  chargeCount: number;
  chargeAmount: string;
  earliestAttribution?: string;
  latestAttribution?: string;
  /** 还没有归属日的几笔，出单时当场判。 */
  unattributedCount: number;
  adjustmentCount: number;
  adjustmentAmount: string;
  compensationCount: number;
  compensationAmount: string;
  /** SCHEDULED / NO_CYCLE / NO_ARRANGEMENT / NO_MOMENT。 */
  autoCut: string;
  nextClosing?: string;
  nextCutAt?: string;
}
export interface UnbilledAccountListResponseBody {
  outcome: 'UNBILLED_ACCOUNTS_LISTED';
  accounts: UnbilledAccountRecord[];
  page: CataloguePage;
}

/** 账单册缺省按收到时间倒序；truncated 与 page.next 不为空同义，页面读 page。 */
export interface SupplierBillReceptionListResponseBody {
  outcome: 'SUPPLIER_BILL_RECEPTIONS_LISTED';
  truncated: boolean;
  receptions: SupplierBillReceptionRecord[];
  page: CataloguePage;
  /** 各步各几张（progress）。 */
  facets?: CatalogueFacets;
}

interface StatementBodyByRegistry {
  'customer-statement': CustomerStatementListResponseBody;
  'supplier-bill-reception': SupplierBillReceptionListResponseBody;
  'unbilled-account': UnbilledAccountListResponseBody;
}

/** 收哪些键见 ports.CustomerStatementPages、SupplierBillReceptionPages 与 UnbilledAccountPages。 */
export function listSettlementStatements<Registry extends StatementRegistry>(
  conditions: RegistryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<StatementBodyByRegistry[Registry]>> {
  return exchangeMasterData<StatementBodyByRegistry[Registry]>(catalogueRequestPath('/settlement-statements', conditions, after));
}

/**
 * 「这家供应商的这个账单号，这次登的是第几版、落在哪份主张上」的答复。版本由系统排、不由人起：登记表单不摆可填的版本一格，
 * 照 `nextVersion` 与 `claim` 送。排法只在服务端一处；账单册是分页读的，页面自己数会漏掉页外那几版。
 */
export interface SupplierBillNumberingBody {
  outcome: 'SUPPLIER_BILL_NUMBERING_READ';
  supplier: string;
  supplierBillNumber: string;
  /** 这个账单号已标识的主张；不出现即这是一张新账单，主张标识由页面自己起。 */
  claim?: string;
  nextVersion: string;
  /** 这份主张已接收的各版，按登记先后。 */
  takenVersions: string[];
}

export function readSupplierBillNumbering(supplier: string, billNumber: string): Promise<ApiResult<SupplierBillNumberingBody>> {
  return exchangeMasterData<SupplierBillNumberingBody>(
    `/settlement-supplier-bill-numbering?${new URLSearchParams({ supplier, billNumber }).toString()}`,
  );
}

/**
 * 账单册的精确检索（按主张、供应商、供应商账单号，逐字比，在全册里找；给了账单号时供应商比的是号的分配方）：登记表单找别的页上的
 * 原账单、选中的账单不在这一页时右栏读回它，都用它——`q` 是包含匹配，会带进同前缀的别的账单。三个参数在读口登为选择器、保持原义。
 * 账单号只认服务端的账单号册：票 11 期间「供应商/账单号」形的旧主张没进册，要按主张身份找。
 */
export function findSupplierBillReceptions(filter: {
  claim?: string;
  supplier?: string;
  supplierBillNumber?: string;
}): Promise<ApiResult<SupplierBillReceptionListResponseBody>> {
  const params = new URLSearchParams({ registry: 'supplier-bill-reception' });
  if (filter.claim) params.set('claim', filter.claim);
  if (filter.supplier) params.set('supplier', filter.supplier);
  if (filter.supplierBillNumber) params.set('supplierBillNumber', filter.supplierBillNumber);
  return exchangeMasterData<SupplierBillReceptionListResponseBody>(`/settlement-statements?${params.toString()}`);
}

/**
 * 挂着未了结争议的客户对账单：至少挂着一项还没有终局结果（未处理或待复核）的争议的单。disputedCount 是整个队列的张数，不随页、
 * 也不随检索词变；statements 是其中一页，行形与对账单册同一份。何为未了结、为何不数相对方待确认，以 internal/settlementaccounting/ports
 * 的 DisputedCustomerStatements 为准，此处只做镜像。truncated 与 page.next 不为空同义，页面读 page。
 */
export interface DisputedCustomerStatementListResponseBody {
  outcome: 'DISPUTED_CUSTOMER_STATEMENTS_LISTED';
  disputedCount: number;
  truncated: boolean;
  statements: CustomerStatementRecord[];
  page: CataloguePage;
}

/** 收哪些键见 ports.DisputedCustomerStatementPages；首页待办只数 disputedCount，不带条件调。 */
export function listDisputedCustomerStatements(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<DisputedCustomerStatementListResponseBody>> {
  return exchangeMasterData<DisputedCustomerStatementListResponseBody>(
    catalogueRequestPath('/settlement-disputed-statements', conditions, after),
  );
}

// —— 收付款核销页（GET /settlement-funds-applications）——

/**
 * 一条真实收付映射。映射不是核销——事实接收、金额责任确认、真实到账与核销是不同结果，
 * 所以映射与核销分两个数组，不合成一格。
 */
export interface FundsMappingRecord {
  mapping: string;
  /** 封闭集，词表在 presentation.ts 的 settlementTargetKindLabels。 */
  targetKind: string;
  target: string;
  basis: string;
  mappedAt: string;
  /** 目标那一头的往来单位，和那张单给人看的号；查不到的缺席。 */
  party?: string;
  number?: string;
}

/** 一次核销分给一处的那一份：冲减 DEBIT，加回 CREDIT。 */
export interface SettlementAllocationRecord {
  mapping: string;
  targetKind: string;
  target: string;
  direction: string;
  amount: string;
}

/**
 * 一次核销，allocations 是它分到的各处。
 * reversalBasis 与 reversedAt 成对缺席表示未撤销——撤销形成可追溯的反向关系，不删除原核销历史。
 */
export interface SettlementApplicationRecord {
  application: string;
  appliedAmount: string;
  basis: string;
  appliedAt: string;
  allocationCount: number;
  allocations?: SettlementAllocationRecord[];
  reversalBasis?: string;
  reversedAt?: string;
}

/**
 * 一笔已采用的外部资金事实。appliedAmount 与 reversedAmount 是两笔各算各的和，不是一个净额：
 * 前者只加未撤销的核销，后者只加已撤销的，unappliedAmount = amount − appliedAmount。三个数
 * 摆开是因为「从未核销过」与「核销过又撤销了」在一个净额上长着同一张脸，而这两态的续办相反。
 *
 * kind 照实透出不译成收付方向：收到了钱与付出了钱各只有一格，折成收／付两向会把「付款失败」与「资金退回」也压进去。
 */
export interface ExternalFundsFactRecord {
  fact: string;
  source: string;
  /** 来源没写付款人的缺席。 */
  payer?: string;
  /** 没有要再分的了：核完的、付款没成的、整笔替客户保管的、退给客户已经记到账上的。 */
  settled?: boolean;
  /** 没撤销的核销分到、而已经作废的那几张对账单。 */
  voidedStatements?: string[];
  /** 封闭集是 domain.FundsFactKind；词表在 vocabulary/status.ts。 */
  kind: string;
  currency: string;
  amount: string;
  version: string;
  occurredAt: string;
  corrects?: string;
  correctedAt?: string;
  /**
   * 采用链头那一版的提交方（ADR-0236 决定三）：经管理台手工采用时是 `OPERATOR/<发行方>#<sub>`；缺席是那一路不记提交方
   * （集成客户端或受控 CLI 送入），不是「无人提交」。
   */
  operationEvidence?: string;
  appliedAmount: string;
  reversedAmount: string;
  unappliedAmount: string;
  /**
   * 这条事实经对账单或账户映射落到的客户应收作用域个数（ADR-0283）：1 即除核到应付、贷项或金额本体的部分外都记入那一个
   * 作用域的入账余额，大于 1 即按核销记入，每个作用域只记指向它的分配。
   */
  customerScopes: number;
  /**
   * 落到几个作用域时还没分到任何一个作用域头上的累计未分配：收款的这一截哪个作用域都不记，退回的这一截每个作用域都
   * 先扣；落到一个或零个作用域时为 "0"。
   */
  unscopedUnappliedAmount: string;
  applicationCount: number;
  mappings: FundsMappingRecord[];
  applications: SettlementApplicationRecord[];
}

export interface ExternalFundsFactListResponseBody {
  outcome: 'EXTERNAL_FUNDS_FACTS_LISTED';
  facts: ExternalFundsFactRecord[];
  page: CataloguePage;
}

/**
 * 资金事实册只有一本，故本函数不收分派参数——封闭集为一时参数只会造出一个恒定值
 * （判据同 listCodSubledgers）。资金冻结册不在本端点：冻结是接受前财务控制的产物，
 * 与真实收付是两条链。收哪些键见 ports.ExternalFundsFactPages。
 */
export function listSettlementFundsApplications(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ExternalFundsFactListResponseBody>> {
  return exchangeMasterData<ExternalFundsFactListResponseBody>(
    catalogueRequestPath('/settlement-funds-applications', conditions, after),
  );
}

// —— 经营核算页（GET /settlement-operating-results）——

/** 经营册封闭两格，与传输层 ?registry= 分派同词。 */
export type OperatingRegistry = 'operating-result' | 'cost-allocation';

/**
 * 一个组成项：来源金额身份、在本口径下的角色、对指标的封闭二向与金额。
 *
 * role 随 ADR-0087 决定三入册并由服务端照册透出——**不是页面判出来的**。此前元素上没有
 * 角色维，要归栏就得由读侧先猜某个 source 属于哪一类，而那正是 CONTEXT 硬要求「审核应付
 * 与贷项按各自借贷方向分别计入一次、不得净含贷项」想让人看见的东西；现在册上说得出，
 * 页面照它分组即可，仍然不自行判断、不代贴标签。
 *
 * 取值按口径分组（预估／已确认／已结算各有自己的采用物），集外取值原样回显。
 */
export interface OperatingComponentRecord {
  source: string;
  /** 封闭八格，按口径分组；词表在 presentation.ts。 */
  role: string;
  /** 封闭二格 INCREASES / DECREASES；词表在 presentation.ts。 */
  effect: string;
  amount: string;
  /** 只在按本位币换算过的那一项上有；amount 已是本位币。 */
  conversion?: OperatingComponentConversion;
  /** 只在从共享金额分来的那一项上有；amount 是分到这一件的份额。 */
  allocation?: OperatingComponentAllocation;
  /** 下面四键是读口对着来源查回、给人认这一项用的：供应商参与方编码、费用项目码、计的段或报关批次。查不到的整键缺席。 */
  supplier?: string;
  feeItem?: string;
  segment?: string;
  declaration?: string;
}

/** 分摊留痕：sourceAmount 是来源金额（最小单位，原币）；weight / totalWeight 是十进制权重，按重带 unit、按收入时 unit 是币种。按收入分摊而本会话看不全客户时，sourceAmount 与 totalWeight 缺席。 */
export interface OperatingComponentAllocation {
  allocation: string;
  allocationVersion: string;
  sourceAmount?: string;
  currency: string;
  rule: string;
  form: string;
  weight: string;
  totalWeight?: string;
  unit?: string;
}

/** 换算留痕：原币金额是最小单位计数串，rate 是 1 单位原币折多少本位币。 */
export interface OperatingComponentConversion {
  originalCurrency: string;
  originalAmount: string;
  series: string;
  seriesVersion: string;
  rate: string;
  at: string;
}

/**
 * 一份经营结果快照。margin 照库上那一列透出不重算：派生它的门在写口，读侧再算一遍就成了
 * 第二处定义。负毛利即经营损失，不另立一键——同一个数按正负分两键会让「零」落进两键都
 * 不占的缝里。
 */
export interface OperatingResultRecord {
  scope: string;
  period: string;
  /** 封闭三格 ESTIMATED / CONFIRMED / SETTLED；词表在 presentation.ts。 */
  basis: string;
  currency: string;
  margin: string;
  version: string;
  asOf: string;
  corrects?: string;
  recordedAt: string;
  components: OperatingComponentRecord[];
}

/** 归因到某个分析对象的一份份额。 */
export interface AllocationPortionRecord {
  target: string;
  amount: string;
}

/**
 * 一次成本分摊。unallocatedAmount 照实透出：已分摊与未分摊之和严格等于来源金额是写口的
 * 不变量，未分摊余额是第一类结果不是尾差——没有合格对象或分母为零时来源金额整笔留在这里
 * 等新依据。portions 为空数组即「全额未分摊」。
 */
export interface CostAllocationRecord {
  allocation: string;
  source: string;
  /** 在哪一侧：预估或应收的客户费用、预期成本、审核应付、供应商贷项；不是照直接毛利的规则分的没有。 */
  side?: string;
  sourceAmount: string;
  currency: string;
  rule: string;
  /** 下面四键同组成项上的那几格：读口对着来源查回，查不到的整键缺席。 */
  supplier?: string;
  feeItem?: string;
  segment?: string;
  declaration?: string;
  unallocatedAmount: string;
  version: string;
  allocatedAt: string;
  corrects?: string;
  recordedAt: string;
  portions: AllocationPortionRecord[];
}

/** 答不出毛利的当前答案。不带 margin：缺一侧、成本不全、待判断都不是算出来的毛利。 */
export interface DirectOperatingDispositionRecord {
  scope: string;
  basis: string;
  /** INDETERMINATE 判不出 / INCOMPLETE_COST 成本不全 / PENDING_JUDGMENT 待判断。 */
  disposition: string;
  /** 为什么答不出，封闭几个词（服务端 application.DirectOperatingReason）；这一格加上之前写下的答案没有。 */
  reason?: string;
  /** 缺的是某几段时点名那几段，各带它缺的那一样（SEGMENT_ 开头的原因词）；预期成本还没形成时点名停着的那几项发生项。 */
  segments?: DirectOperatingSegmentGap[];
  recordedAt: string;
}

/** 网络服务包裹走过、还到不了成本的一段；或预期成本还没形成的一项发生项（reason 为 SUPPLIER_COST_UNFORMED）。 */
export interface DirectOperatingSegmentGap {
  /** 段号。停着的发生项不是实际履约的（订舱、取消、失败尝试）时为空串。 */
  segment: string;
  reason: string;
  /** 只在预期成本还没形成时有：停着的那一项发生项。 */
  occurrence?: string;
  /** 只在报关费还没落定时有（CUSTOMS_HANDLER_UNSTATED、CUSTOMS_CHARGE_UNRESOLVED）：那一个报关批次，这时 segment 是空串。 */
  declaration?: string;
}

/** 还没走完的那份重算请求：何时记下（再登一次会重置），本次已重算几件。读口不估还剩几件。 */
export interface DirectOperatingRederiveRecord {
  requestedAt: string;
  rederived: number;
}

/** 一件包裹：已经派生的各口径毛利，与答不出的各口径当前答案。 */
export interface OperatingParcelRecord {
  scope: string;
  /** 各口径里最近写下的一刻。 */
  recordedAt: string;
  /** TO_FIX 要人补 / WAITING 等着 / NOT_ALLOCATED 登了不分摊 / ANSWERED 都出了。 */
  progress: string;
  results: OperatingResultRecord[];
  dispositions: DirectOperatingDispositionRecord[];
}

export interface OperatingResultListResponseBody {
  /** LISTED 是已经采用；UNCONFIGURED 是册上没有这一户，不是空的 parcels。 */
  outcome: 'OPERATING_RESULTS_LISTED' | 'OPERATING_BASIS_UNCONFIGURED';
  /** 这户采用的各口径；没采用过就没有。 */
  bases?: string[];
  parcels: OperatingParcelRecord[];
  /** 只在这户有还没走完的重算请求时在场：册上的毛利与答案可能还有一部分是旧口径。 */
  rederive?: DirectOperatingRederiveRecord;
  /** 走到哪（progress）、有没有亏的（loss）、缺哪几样（reason）各几件。 */
  facets?: CatalogueFacets;
  page: CataloguePage;
}

export interface CostAllocationListResponseBody {
  outcome: 'COST_ALLOCATIONS_LISTED';
  allocations: CostAllocationRecord[];
  /** 还有没分出去的与分完的各几笔（left）。 */
  facets?: CatalogueFacets;
  page: CataloguePage;
}

interface OperatingBodyByRegistry {
  'operating-result': OperatingResultListResponseBody;
  'cost-allocation': CostAllocationListResponseBody;
}

/** 收哪些键见 ports.OperatingParcelPages 与 CostAllocationPages。 */
export function listSettlementOperatingResults<Registry extends OperatingRegistry>(
  conditions: RegistryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<OperatingBodyByRegistry[Registry]>> {
  return exchangeMasterData<OperatingBodyByRegistry[Registry]>(
    catalogueRequestPath('/settlement-operating-results', conditions, after),
  );
}

// —— 收付款核销页的登记签：外部资金事实采用 / 更正两口（ADR-0085，票 sa-cc/31；手工口 ADR-0236，票 demo-chain-gaps/140）——
// 形状以 internal/settlementaccounting/adapters/http/register_external_funds_fact.go 为准。
//
// 本签发向的是两个手工口（`…-manual-registrations`）：挂操作者渠道的「运营决定」能力面，按决定种类
// EXTERNAL_FUNDS_FACT_ADOPTION 认证，首版与更正同一种授予；服务端把登录操作者记成那一版的提交方。没有这一种授予答 403
// OPERATOR_NOT_GRANTED，由面板的接入拒绝那一格说清续办。路径不带 manual 的同名口仍在，是集成客户端族给有接口的外部系统用的，
// 认的是客户端凭据而不是操作者令牌，管理台发过去只会被拒——本签因此不用它们。
//
// 页面的两张表单在 funds-registrations.ts，送出的形状与受控 CLI <命令> -input 吃的同一份（译装在服务端只有 registrationjson 那一份）；
// 租户取登录操作者的绑定，载荷带 tenantId 即拒。

/** 采用 / 更正两口封闭二格，词与端点路径、受控 CLI 子命令逐字同一个。 */
export type FundsRegistrationKind = 'external-funds-fact' | 'external-funds-fact-correction';

export const fundsRegistrationEndpoints: Record<FundsRegistrationKind, string> = {
  'external-funds-fact': '/settlement-external-funds-fact-manual-registrations',
  'external-funds-fact-correction': '/settlement-external-funds-fact-correction-manual-registrations',
};

/**
 * 采用 / 更正两口的登记答案代数（application.FundsOutcome 原名），逐格中文。两口共一张表：同一个枚举、
 * 同一格不因来自哪一口而换说法（判据同受控 CLI 的 fundsAnswer 一族一张表）。
 *
 * 映射与核销那族格（FUNDS_MAPPED / SETTLEMENT_APPLIED / APPLICATION_REVERSED……）不在表上：没有任何在线口
 * 能交回它们，列出来就是给一格走不到的答案配中文。
 *
 * 没有 FUNDS_UNDECIDED 一格：本族的未决今天全是资金事实库不可用——依赖故障，传输层按 ADR-0022 写成
 * 「没形成答案」的 5xx，它到不了这张表；「行已落、信封未出」同样折成 5xx（HANDOFF_NOT_SENT），信封被确定性拒收
 * 是 4xx（HANDOFF_ENVELOPE_REJECTED），说法都在 presentation 的错误码表里。真落进来会被登记签当成治理答案示出，
 * 而它们的续办动作各不相同。
 *
 * 负向两格逐格分开说而不折成一句「提交失败」：原行都不被顶替，但续办动作不同——冲突要人工核对既有登记
 * （外部更正走更正口回指链头，不在采用口顶替），受理门拒绝要改内容，重放则什么都不用做。
 */
export const fundsRegistrationOutcomeLabels: Record<string, string> = {
  FUNDS_FACT_ADOPTED: '已登记。它还没有核到任何地方，接着核销，说清它付的是什么。',
  EXISTING_FUNDS_FACT: '这笔收付款之前已经登记过，内容一样，没有重复登记。',
  FUNDS_FACT_CONFLICT: '同一笔收付款已经登记过，但内容不一样；请先核对已登记的那笔，金额要改请用「更正」。',
  SOURCE_NOT_ACCEPTED: '没有登记：金额要大于零；更正时这笔钱若刚被别人更正过，重新打开这一页再改。',
};

/** 更正口的说法：被更正的那笔多半早就核过了，沿用登记口「还没有核到任何地方」那一句就是错的。 */
export const fundsCorrectionOutcomeLabels: Record<string, string> = {
  ...fundsRegistrationOutcomeLabels,
  FUNDS_FACT_ADOPTED: '更正好了。先前的核销都还在，剩下没核的按现在的金额重新算。',
  EXISTING_FUNDS_FACT: '这次更正之前已经登记过，内容一样，没有重复登记。',
  FUNDS_FACT_CONFLICT: '没有更正：这笔钱刚被别人更正过；重新打开这一页，看清现在的内容再改。',
};

// —— 对账单争议的两个写口（ADR-0354）——

/**
 * 两口的答复。outcome 是业务判别：DISPUTE_OPENED / DISPUTE_RESOLVED 是这次落了新东西；EXISTING_DISPUTE、DISPUTE_CONFLICT、
 * DISPUTE_ALREADY_RESOLVED、SOURCE_NOT_ACCEPTED、STATEMENT_VOIDED_TAKES_NO_DISPUTE、NUMBERING_RULE_COLLISION、DOCUMENT_NUMBER_TOO_LONG 都是答案。带了争议的那几格
 * 就是库上此刻那一项。
 */
export interface DisputeDecisionResponseBody {
  outcome: string;
  /** 只随未受理：后端说的哪一格不成立、为什么，原样示出。 */
  cause?: string;
  field?: string;
  dispute?: string;
  /** 争议号与无号原因恰出其一，见 StatementDisputeRecord。 */
  documentNumber?: string;
  documentNumberAbsence?: string;
  /** 只在 NUMBERING_RULE_COLLISION 或 DOCUMENT_NUMBER_TOO_LONG 时出现：规则册上该改哪一类单据的编号规则（此处是 STATEMENT_DISPUTE）。 */
  documentType?: string;
  statement?: string;
  charge?: string;
  disputedAmount?: string;
  reason?: string;
  openedAt?: string;
  resolution?: string;
  basis?: string;
  resolvedAt?: string;
}

export interface DisputeRegistrationPayload {
  dispute: string;
  statement: string;
  charge: string;
  /** 与对账单读口同一写法：最小币单位的整数串。 */
  disputedAmount: string;
  reason: string;
  /** 客户提出异议的时刻（RFC 3339，秒），不是录入时刻。 */
  openedAt: string;
}

export interface DisputeResolutionPayload {
  dispute: string;
  resolution: 'ACCEPTED' | 'PARTIALLY_ACCEPTED' | 'REJECTED' | 'PENDING_REVIEW';
  basis: string;
  resolvedAt: string;
}

export function registerStatementDispute(payload: DisputeRegistrationPayload): Promise<ApiResult<DisputeDecisionResponseBody>> {
  return postMasterData<DisputeDecisionResponseBody>('/settlement-statement-disputes', payload);
}

export function resolveStatementDispute(payload: DisputeResolutionPayload): Promise<ApiResult<DisputeDecisionResponseBody>> {
  return postMasterData<DisputeDecisionResponseBody>('/settlement-statement-dispute-resolutions', payload);
}

/** 单上的一笔费用。费用项目、归属日与包裹照费用本体，费用不在册上时缺席。 */
export interface StatementLineRecord {
  charge: string;
  amount: string;
  feeItem?: string;
  attributionDate?: string;
  parcels?: string[];
}
/**
 * 与一张单有关的一笔调整。originalStatement：费用出在另一张单上。carriedOn：带走它的那张单，缺席就是还没有单带走。
 * subsequentPeriod：没有单带走、却由人登过归入哪一期，截单不再自己带它。
 */
export interface StatementAdjustmentRecord {
  adjustment: string;
  charge: string;
  kind: string;
  /** DEBIT 加收，CREDIT 减收。 */
  direction: string;
  amount: string;
  feeItem?: string;
  parcels?: string[];
  originalStatement?: string;
  carriedOn?: string;
  subsequentPeriod?: string;
  formedAt: string;
}
export interface StatementCompensationRecord {
  compensation: string;
  claim: string;
  parcel: string;
  amount: string;
}
/** 一张对账单自己的各行（GET /settlement-statement-lines）：登记争议从这里选费用，不从按页上列的费用册反查。 */
export interface StatementLinesResponseBody {
  outcome: 'STATEMENT_LINES_LISTED' | 'STATEMENT_NOT_FOUND';
  statement?: string;
  currency?: string;
  publishedAt?: string;
  /** 缺席即未作废。 */
  voidedAt?: string;
  lines?: StatementLineRecord[];
  /** 单上减掉的赔付；一笔都没有时缺席。amount 是记进账的数，从客户收回的为负。claim 是它赔的那项索赔的索赔号。 */
  compensations?: StatementCompensationRecord[];
  /** 这张单带走的调整；没有时缺席。 */
  adjustments?: StatementAdjustmentRecord[];
  /** 单上各笔费用在这张单之外的调整：出账以后才登的，由后面的单带走。 */
  laterAdjustments?: StatementAdjustmentRecord[];
}

export function getStatementLines(statement: string): Promise<ApiResult<StatementLinesResponseBody>> {
  return exchangeMasterData<StatementLinesResponseBody>(`/settlement-statement-lines?statement=${encodeURIComponent(statement)}`);
}

// —— 运单详情的受理前估价（GET /settlement-pre-acceptance-estimates；ADR-0379 决定二，形状照票 declared-goods-lines/19）——
// 金额分两种写法：合计、逐件小计与占用金额是最小币单位的整数串（与费用、对账读口同一写法）；费用行是试算当时算出的金额，
// 主单位的十进制串带小数，币种逐行给。两种不能混用同一个格式化函数。数组格按形状不缺席，但 Go 的 nil 切片会编成 null，
// 读的一侧先收成数组再用。

/** 一行试算费用。effect 取 ADD / DEDUCT；amount 是主单位十进制串（例如 "384.00"），不是最小币单位。 */
export interface PreAcceptanceChargeLineRecord {
  code: string;
  effect: string;
  amount: string;
  currency: string;
}

/** 一件包裹的试算。补记之前形成的估价（detailRecorded 为 false）不带计价重量与费用行。 */
export interface PreAcceptanceParcelEstimateRecord {
  parcel: string;
  evaluation: string;
  /** 最小币单位整数串。 */
  totalAmount: string;
  currency: string;
  pricingWeight?: { value: string; unit: string };
  chargeLines?: PreAcceptanceChargeLineRecord[];
}

/**
 * 一笔占用。kind 取 FUNDS_FREEZE / CREDIT_EXPOSURE；status 按种类各一套：冻结 HELD / RELEASED / CONVERTED，信用占用
 * RECORDED / RELEASED / CONVERTED。部分转扣费的占用状态不变、convertedAmount 大于零。释放、转扣的时刻没有即不带。
 * 包裹取消放掉的那几件的份额记在 shareReleasedAmount；余下的各件还占着时状态不变。
 */
export interface PreAcceptanceOccupationRecord {
  kind: string;
  id: string;
  status: string;
  /** 最小币单位整数串。 */
  amount: string;
  currency: string;
  formedAt: string;
  releasedAt?: string;
  /** 最小币单位整数串；"0" 即没转扣费。 */
  convertedAmount?: string;
  convertedAt?: string;
  /** 最小币单位整数串；"0" 即没有包裹取消放掉过份额。 */
  shareReleasedAmount?: string;
  shareReleasedAt?: string;
}

/** 一个提交版本的受理前估价。 */
export interface PreAcceptanceEstimateRecord {
  submissionVersion: string;
  form: string;
  pricingScope: string;
  /**
   * 价卡字面引用拆成的几格。指纹可缺：留痕字面没有摘要时读口不带这一键（omitempty），
   * 不是空串。按必有的字符串去 trim，会把整张运单详情打成出错页。
   */
  priceCard: { plan: string; version: string; fingerprint?: string };
  /** 没申报或未记即不带。 */
  serviceProduct?: string;
  /** false 是补记之前的旧行：逐件只有评价标识与小计。 */
  detailRecorded: boolean;
  /** 最小币单位整数串。 */
  totalAmount: string;
  currency: string;
  trialAt: string;
  recordedAt: string;
  parcels: PreAcceptanceParcelEstimateRecord[];
  /** 组合策略下冻结与信用占用可以同时在场；空数组是控制受限、没有占用。 */
  occupations: PreAcceptanceOccupationRecord[];
}

/**
 * 按委托读的估价，按试算时点排。没有留痕答空数组，不是 404。outcome 的取值随兄弟按键读口的惯例（对账单行那一口），钉形状时
 * 没写出具体的词，页面也不据它分支，所以只收成可选的串。
 */
export interface PreAcceptanceEstimatesResponseBody {
  outcome?: string;
  estimates: PreAcceptanceEstimateRecord[];
}

export function getPreAcceptanceEstimates(shipmentRequest: string): Promise<ApiResult<PreAcceptanceEstimatesResponseBody>> {
  return exchangeMasterData<PreAcceptanceEstimatesResponseBody>(
    `/settlement-pre-acceptance-estimates?shipmentRequest=${encodeURIComponent(shipmentRequest)}`,
  );
}

// —— 供应商账单与应付页（票 document-numbering/11；UC-SA-004，ADR-0340）——
// 形状以 internal/settlementaccounting/adapters/http 的 query_supplier_bills.go 与 supplier_bill_decisions.go 为准。账单列表仍是
// GET /settlement-statements?registry=supplier-bill-reception（listSettlementStatements），这里不另立第二个列表口。

/** 挂在一行上的审核应付。documentNumber 是应付单号，与 documentNumberAbsence 恰出其一；payable 是页面生成的应付标识（幂等键）。 */
/** 一份通过的审核决定形成的审核应付：payable 就是决定标识（ADR-0357 决定三）。 */
export interface SupplierBillLinePayableRecord {
  payable: string;
  documentNumber?: string;
  documentNumberAbsence?: string;
  amount: string;
  currency: string;
}

/**
 * 一行上的一份审核决定（ADR-0357）：rangeFrom、rangeTo 是这一行主张金额上的那一段（最小币单位，左闭右开），amount 是它的长度；
 * resolvesDispute 是再审所解的争议。auditor 是审核授权册上的审核方（谁有权审），operationEvidence 是点下这一次的操作者（谁点的，
 * 缺席即不记提交方）。通过的那一份带它形成的应付。
 */
export interface SupplierBillLineDecisionRecord {
  decision: string;
  verdict: 'PASSED' | 'DISPUTED' | 'REJECTED';
  rangeFrom: string;
  rangeTo: string;
  amount: string;
  basis?: string;
  resolvesDispute?: string;
  claimVersion?: string;
  auditor: string;
  operationEvidence?: string;
  auditedAt: string;
  payable?: SupplierBillLinePayableRecord;
}

/**
 * 账单的一行连同匹配与审核去向。classification 缺席即接收记录上这一行没有匹配（只会出现在受控登记口或存量行上）；
 * expectedVersion 缺席是「找不到对应的成本」的正面形状，那时也没有 expectedAmount 与 varianceAmount。varianceAmount 是主张减预期。
 */
export interface SupplierBillLineRecord {
  line: string;
  feeItem: string;
  claimedAmount: string;
  classification?: string;
  expectedVersion?: string;
  expectedAmount?: string;
  varianceAmount?: string;
  basis?: string;
  matchedAt?: string;
  /** 这一行能通过的上限（已匹配金额）。 */
  matchedAmount: string;
  passedAmount: string;
  rejectedAmount: string;
  openDisputeAmount: string;
  undecidedAmount: string;
  /** 这一行超过了此刻登的升级金额，付要由再批的人定。 */
  mustEscalate: boolean;
  decisions: SupplierBillLineDecisionRecord[];
  cost?: SupplierBillLineCostRecord;
}

/**
 * 账单行所对那笔成本此刻的样子（ports.SupplierBillLineCost）；没点名成本或那一版读不到时整格缺席。replacedBy 与 currentAmount 只在它
 * 后来被纠正了才有；passedAmount 是各张账单上凭这笔成本已经通过的合计，改算前后的各版都算。
 */
export interface SupplierBillLineCostRecord {
  manual: boolean;
  reason: string;
  scope?: string;
  occurredAt: string;
  parcels: string[];
  amount: string;
  replacedBy?: string;
  currentAmount?: string;
  withdrawn: boolean;
  passedAmount: string;
}

export interface SupplierBillLinesResponseBody {
  outcome: 'SUPPLIER_BILL_LINES_LISTED' | 'SUPPLIER_BILL_NOT_FOUND';
  claim?: string;
  claimVersion?: string;
  supplier?: string;
  supplierBillNumber?: string;
  legalEntity?: string;
  period?: string;
  currency?: string;
  receivedAt?: string;
  supplementsClaim?: string;
  auditAuthorityConfigured?: boolean;
  auditor?: string;
  escalationApprover?: string;
  /** 此刻登的升级金额，最小币单位；没登时缺席。 */
  escalationCeiling?: string;
  replacedBy?: string;
  operationEvidence?: string;
  recordedAt?: string;
  lines?: SupplierBillLineRecord[];
}

export function getSupplierBillLines(claim: string, version: string): Promise<ApiResult<SupplierBillLinesResponseBody>> {
  return exchangeMasterData<SupplierBillLinesResponseBody>(
    `/settlement-supplier-bill-lines?claim=${encodeURIComponent(claim)}&version=${encodeURIComponent(version)}`,
  );
}

/** 审核应付册的一笔。没有付款、收款或净额字段：审核应付不表示供应商已付款或已收款。 */
export interface AuditedPayableRecord {
  payable: string;
  documentNumber?: string;
  documentNumberAbsence?: string;
  claim: string;
  line: string;
  expectedVersion: string;
  supplier: string;
  period: string;
  legalEntity: string;
  account: string;
  currency: string;
  amount: string;
  /** 已经付掉的，供应商退回来的减掉了。 */
  paidAmount?: string;
  settled?: boolean;
  auditor: string;
  operationEvidence?: string;
  auditedAt: string;
  recordedAt: string;
  /** 它通过的那一段与所解的争议（ADR-0357）；读不到形成它的决定时缺席。 */
  rangeFrom?: string;
  rangeTo?: string;
  resolvesDispute?: string;
  supplierBillNumber?: string;
  feeItem?: string;
  /** 它凭的那笔成本落在哪几件上。 */
  parcels?: string[];
}

/** 审核应付册缺省按审核时间倒序；truncated 与 page.next 不为空同义，页面读 page。 */
export interface AuditedPayableListResponseBody {
  outcome: 'AUDITED_PAYABLES_LISTED';
  truncated: boolean;
  payables: AuditedPayableRecord[];
  page: CataloguePage;
  /** 付足与没付足的各几笔（settled）。 */
  facets?: CatalogueFacets;
}

/**
 * 审核应付册，收哪些键见 ports.AuditedPayablePages。按应付单号检索（ADR-0355 决定十一）走 `q`：它在全册里包含匹配应付单号，
 * 页外的那一笔也找得到。documentNumber、claim、supplier 三个逐字比的选择器读口照收，本页不用。
 */
export function listAuditedPayables(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<AuditedPayableListResponseBody>> {
  return exchangeMasterData<AuditedPayableListResponseBody>(catalogueRequestPath('/settlement-audited-payables', conditions, after));
}

/** 接收口的载荷（registrationjson.SupplierBillReceptionFromJSONForTenant）：未知字段按坏报文拒，可缺的几格缺就不写。 */
export interface SupplierBillReceptionPayload {
  claim: string;
  version: string;
  supplier: string;
  /** 供应商账单号（外部标识，ADR-0357 决定一）；服务端按（供应商，账单号）查重。 */
  supplierBillNumber?: string;
  legalEntity: string;
  period: string;
  currency: string;
  lines: { line: string; feeItem: string; claimed: string }[];
  /** RFC 3339（秒）。 */
  receivedAt: string;
  supplementsClaim?: string;
  directives: { line: string; classification: string; expectedVersion?: string; basis?: string }[];
}

/** 接收口的答复：outcome 是业务判别；auditAuthority 只在审核授权没登时出现（值 UNCONFIGURED）。 */
export interface SupplierBillReceptionResponseBody {
  outcome: string;
  /** 只随未受理：后端说的哪一格不成立、为什么，原样示出。 */
  cause?: string;
  field?: string;
  undecidedReason?: string;
  continuationReference?: string;
  auditAuthority?: string;
  notCurrent?: { line: string; version: string; withdrawn: boolean; successor?: string };
  /** 只在 EXPECTED_COST_SUPPLIER_MISMATCH 与 EXPECTED_COST_SUPPLIER_UNRECORDED 时出现；不符时带那一版记下的供应商（ADR-0358 决定二）。 */
  expectedCostSupplier?: { line: string; version: string; supplier?: string };
  /** 只在 SUPPLIER_BILL_NUMBER_CONFLICT 时出现、恰出其一：号已标识的那份主张，或这份主张已登记的号。 */
  registeredClaim?: string;
  registeredSupplierBillNumber?: string;
  /** 只在 CLAIM_SUPPLIER_CONFLICT 时出现：这份主张原先的供应商（同一份主张的各版本供应商不变）。 */
  registeredSupplier?: string;
}

export function receiveSupplierBill(payload: SupplierBillReceptionPayload): Promise<ApiResult<SupplierBillReceptionResponseBody>> {
  return postMasterData<SupplierBillReceptionResponseBody>('/settlement-supplier-bill-receptions', payload);
}

/**
 * 审核口的载荷（ADR-0357 决定五）：点名账单、版本、行，页面生成的审核决定标识，结果与这一行上的一段；金额上限与归集账户都在册上，
 * 载荷不带。形状与判读在 supplier-bill-audit.ts。
 */
export type SupplierBillAuditPayload = RangedAuditPayload;

/** 审核口的答复（supplier-bill-audit.ts 的 RangedAuditAnswer）。 */
export type SupplierBillAuditResponseBody = RangedAuditAnswer;

export function auditSupplierBillLine(payload: SupplierBillAuditPayload): Promise<ApiResult<SupplierBillAuditResponseBody>> {
  return postMasterData<SupplierBillAuditResponseBody>('/settlement-supplier-bill-audits', payload);
}

// —— 结算参数页（GET /settlement-parameters、POST /settlement-parameter-registrations）——

export interface SettlementParametersResponseBody {
  outcome: string;
  rows: SettlementParameterRow[];
}

/** 各本结算参数册登了什么，连同停着的计费（register 为 billing-stall）。不翻页：整租户不过几十行。 */
export function listSettlementParameters(): Promise<ApiResult<SettlementParametersResponseBody>> {
  return exchangeMasterData<SettlementParametersResponseBody>('/settlement-parameters');
}

/** 登一行结算参数：kind 点名哪本册，document 是那本册的登记内容，租户由服务端取登录身份。 */
export function registerSettlementParameter(kind: string, document: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>('/settlement-parameter-registrations', { kind, document });
}

/** 停着的计费的运营续办口（ADR-0229 决定六）：点名一件包裹（SELL）或一版发生项（BUY），带续办引用；同一个引用再交是重放。 */
export const evaluationResumeEndpoint = '/settlement-evaluation-resumes';

export interface EvaluationResumeRequest {
  direction: 'SELL' | 'BUY';
  parcel?: string;
  occurrence?: string;
  occurrenceVersion?: string;
  resumeReference: string;
}

/** 续办的一件：停在哪一支、停因、这一次的答案（用例原名）；发出了新请求带它的标识，又停下带新的停因。 */
export interface ResumedEvaluationRecord {
  kind: string;
  cause: string;
  result: string;
  request?: string;
  stillStalledOn?: string;
}

export interface EvaluationResumeResponseBody {
  outcome: string;
  items: ResumedEvaluationRecord[];
}

export function resumeEvaluation(request: EvaluationResumeRequest): Promise<ApiResult<EvaluationResumeResponseBody>> {
  return postMasterData<EvaluationResumeResponseBody>(evaluationResumeEndpoint, request);
}
