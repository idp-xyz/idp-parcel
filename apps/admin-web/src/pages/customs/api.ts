// 本目录 fetch 出口:关务各条目录查阅端点——合规规则库(GET /customs-compliance-rules,
// ADR-0077、票 master-data-wiring/04)、案件配置册(GET /customs-case-registers,票
// admin-web-page-wiring-frontier/05)、门禁条件册(GET /customs-gate-conditions,票 06)
// 与口岸/申报路径册(GET /customs-ports-paths,票 admin-remainder-mechanism-batch/03)。
// 除门禁册只有一本不设分派参数外,其余按 ?registry= 分派、各端点各自封闭集。
// 传输与五格判读收敛在共享 catalogue-api,本文件只保留本上下文的类型与查询函数。
//
// 各列表读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/09、14）：游标、排序、筛选维与 `q` 经 catalogueRequestPath
// 拼进查询串，答复多一格 page；不带条件即裸路径，答第一页。按 ?registry= 分派的几个读口把册名收进条件（registryConditions），
// 当选择器拼在最前。各册点名了哪些维只在 internal/customscompliance/ports 的 catalogue_pages.go 一处。

import type { ManualEntryRecord } from '../../vocabulary/provenance';
import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import type { RegistrationResponseBody } from '../../components/registration';
import { declarationHandlingPath, type DeclarationHandlingPayload, type DeclarationHandlingResponseBody } from './declaration-handling';
import { everyPage } from './every-page';

export type { ApiResult } from '../catalogue-api';

/**
 * 按册分派的三个读口（合规规则、案件配置、口岸与申报路径）一问的条件：registry 选哪本册，是选择器——保持原义、不兼作筛选维，
 * 但同样进游标摘要（ADR-0144 决定四），换册即回第一页。册名收在条件里而不另作参数：游标轨迹认的是条件签名，册名不在签名里，
 * 换册时旧游标就会被带到另一本册上。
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

export type ComplianceRegistry = 'case-requirement' | 'interpretation';

export interface CaseRequirementRuleRecord {
  jurisdiction: string;
  direction: string;
  procedure: string;
  required: boolean;
  basis: string;
}

export interface InterpretationRuleRecord {
  layer: string;
  jurisdiction: string;
  rule: string;
  appliesFrom: string;
  appliesUntil?: string;
}

export interface CaseRequirementListResponseBody {
  outcome: 'CASE_REQUIREMENT_RULES_LISTED';
  rules: CaseRequirementRuleRecord[];
  page: CataloguePage;
}

/** 缺省按结果层升序；同一选择键下的各版按生效起点旧的在前。 */
export interface InterpretationListResponseBody {
  outcome: 'INTERPRETATION_RULES_LISTED';
  rules: InterpretationRuleRecord[];
  page: CataloguePage;
}

export type ComplianceRulesListResponseBody =
  | CaseRequirementListResponseBody
  | InterpretationListResponseBody;

// registry → 结果格的对照，判据同 CaseRegisterBodyByRegistry。
interface ComplianceRulesBodyByRegistry {
  'case-requirement': CaseRequirementListResponseBody;
  interpretation: InterpretationListResponseBody;
}

/** 收哪些键见 ports.CaseRequirementRulePages 与 InterpretationRulePages。 */
export function listComplianceRules<Registry extends ComplianceRegistry>(
  conditions: RegistryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<ComplianceRulesBodyByRegistry[Registry]>> {
  return exchangeMasterData<ComplianceRulesBodyByRegistry[Registry]>(
    catalogueRequestPath('/customs-compliance-rules', conditions, after),
  );
}

// —— 案件配置册(customs-cases 页三格查阅面) ——
// 形状以 internal/customscompliance/adapters/http/query_case_registers.go 为准,
// 此处只做镜像不虚构。

/** 案件配置册封闭三格,与传输层 ?registry= 分派同词。 */
export type CaseRegisterRegistry = 'readiness' | 'submission-authority' | 'closure-obligation';

/**
 * 一条就绪判断。撤销两列同现同缺:缺席即仍有效,在场即`不再就绪`且原判断(依据与
 * 形成时间)原样保留——失效不是删除,页面判读看这对字段,不造第二个布尔。
 */
export interface ReadinessJudgmentRecord {
  unit: string;
  basis: string;
  judgedAt: string;
  revokedBy?: string;
  revokedAt?: string;
}

/** 一条提交授权,与就绪同形的另一条轨(CONTEXT「提交授权与就绪判断分别形成和失效」)。 */
export interface SubmissionAuthorityRecord {
  unit: string;
  authority: string;
  grantedAt: string;
  revokedBy?: string;
  revokedAt?: string;
}

export interface ClosureObligationItemRecord {
  obligation: string;
  scope: string;
  /** 封闭词 CONCLUDED / HANDED_OVER / UNRESOLVED / CONFLICT。 */
  state: string;
  basis: string;
  /** 只在承接项在场(承接必须指名接收责任方,CONTEXT「来源责任方、接收责任方、接受决定及权限」)。 */
  handedTo?: string;
  /** 只在矛盾的那几项在场：说法不一的是哪几样。 */
  conflictsWith?: string[];
  appliesFrom: string;
  /** 缺席即尚无终点,不是已失效。 */
  appliesUntil?: string;
}

/**
 * 一份关闭义务目录连同全部已登记义务项。items 空数组是「目录已登记、当前无义务项」
 * 的显式一格;「目录未登记 → 未决」表现为整份目录不在 catalogues 里——页面文案必须
 * 分开说(0008 自注:这两格含义相反)。
 */
export interface ClosureObligationCatalogueRecord {
  case: string;
  registeredAt: string;
  items: ClosureObligationItemRecord[];
}

export interface ReadinessJudgmentListResponseBody {
  outcome: 'READINESS_JUDGMENTS_LISTED';
  judgments: ReadinessJudgmentRecord[];
  page: CataloguePage;
}

export interface SubmissionAuthorityListResponseBody {
  outcome: 'SUBMISSION_AUTHORITIES_LISTED';
  authorities: SubmissionAuthorityRecord[];
  page: CataloguePage;
}

export interface ClosureObligationListResponseBody {
  outcome: 'CLOSURE_OBLIGATIONS_LISTED';
  catalogues: ClosureObligationCatalogueRecord[];
  page: CataloguePage;
}

export type CaseRegisterListResponseBody =
  | ReadinessJudgmentListResponseBody
  | SubmissionAuthorityListResponseBody
  | ClosureObligationListResponseBody;

// registry → 结果格的对照:响应体不回显 registry,判别靠 outcome,这张表把请求参数
// 与可能到场的那一格钉在一起,调用侧按 registry 收窄后拿到的就是单格类型,不必写
// 空分支。
interface CaseRegisterBodyByRegistry {
  readiness: ReadinessJudgmentListResponseBody;
  'submission-authority': SubmissionAuthorityListResponseBody;
  'closure-obligation': ClosureObligationListResponseBody;
}

/** 收哪些键见 ports.ReadinessJudgmentPages、SubmissionAuthorityPages 与 ClosureObligationPages。 */
export function listCaseRegisters<Registry extends CaseRegisterRegistry>(
  conditions: RegistryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<CaseRegisterBodyByRegistry[Registry]>> {
  return exchangeMasterData<CaseRegisterBodyByRegistry[Registry]>(
    catalogueRequestPath('/customs-case-registers', conditions, after),
  );
}

// —— 门禁条件册 ——
// 形状以 internal/customscompliance/adapters/http/query_gate_conditions.go 为准,
// 此处只做镜像不虚构。

/**
 * 一项前置条件认定。state 封闭三值 MET / UNMET / CONFLICTING,刻意没有「未知」格
 * ——判断不出来的前置条件不该进折叠,读回集外取值在服务端读口就上抛,传输层不折第
 * 四格(词表在 presentation.ts)。
 */
export interface GateFindingRecord {
  precondition: string;
  state: string;
}

/**
 * 一份门禁条件目录连同全部已登记认定。notGuarded 是登记方明说「这一步不受门禁」;否则这一步要等海关放行,
 * findings 是放行之外还要满足的前提,空数组即只等放行。「目录未登记 → 未决」表现为整份目录不在 gates 里。
 * scope 为 * 的是随监管程序登的一份,管这个程序下全部报关批次;某批次另登的那份顶替它。
 */
export interface GateConditionCatalogueRecord {
  scope: string;
  /** 封闭四值 OUTBOUND_RELEASE / LOADING_DEPARTURE / CROSS_CUSTOMS_MOVEMENT / FINAL_DELIVERY。 */
  action: string;
  boundary: string;
  registeredAt: string;
  notGuarded: boolean;
  findings: GateFindingRecord[];
}

export interface GateConditionListResponseBody {
  outcome: 'GATE_CONDITIONS_LISTED';
  gates: GateConditionCatalogueRecord[];
  page: CataloguePage;
}

/**
 * 门禁册只有一本,故本函数不收分派参数——封闭集为一时参数只会造出一个恒定值。
 * 它与上面两个查询函数形状不同,正是「各立入口 vs 一页里的页签」那道裁决的表形。收哪些键见 ports.GateConditionPages。
 */
export function listGateConditions(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<GateConditionListResponseBody>> {
  return exchangeMasterData<GateConditionListResponseBody>(catalogueRequestPath('/customs-gate-conditions', conditions, after));
}

// —— 口岸目录与申报路径目录(customs-ports-paths 页两签查阅面) ——
// 形状以 internal/customscompliance/adapters/http/query_ports_paths.go 为准,
// 此处只做镜像不虚构。

/**
 * 口岸/申报路径页的册封闭三格,与传输层 ?registry= 分派同词(也与受控 CLI 的三命令同词)：可用口岸、申报路径与网点关务区域。
 * 合规候选区域不在本集:区域维未建模(等自己的票),封闭集不为它预留假格。
 */
export type PortsPathsRegistry = 'candidate-port' | 'declaration-path' | 'node-zone';

/**
 * 一版口岸合规候选:口岸标识、所在国与生效区间。所属区域与关务适用性判断都不在册
 * (区域维未建模;适用性是判断链的产物,不是目录事实)。
 */
export interface CandidatePortRecord {
  port: string;
  /** 这一版口岸的显示名称（ADR-0353）；没登即缺席，照旧以 port 称呼。 */
  displayName?: string;
  /** 口岸所在国家 / 地区码；缺席即这一版登时还没有这一格，经它的路径在关务判断里答状态未知。 */
  country?: string;
  appliesFrom: string;
  /** 缺席即尚无终点(开放版),不是已失效;终点在后继版本登记时落定(换版)。 */
  appliesUntil?: string;
}

/**
 * 一版申报路径:路径标识、三维路径事实(经哪个口岸、按哪个方向、以哪种申报模式)与
 * 生效区间。port 是标识引用——「引用的口岸此刻是否在册」是读者拿两册对照的判断,
 * 本行不代答。
 */
export interface DeclarationPathRecord {
  path: string;
  port: string;
  /** 封闭二向 IMPORT / EXPORT;词表在 presentation.ts。 */
  direction: string;
  /** 申报模式是引用不是封闭词表:真实模式集属监管规则实例半边。 */
  declarationMode: string;
  appliesFrom: string;
  /** 缺席即尚无终点,约定同 CandidatePortRecord。 */
  appliesUntil?: string;
}

/**
 * 一版网点关务区域：网点、区域与生效区间，外加登记时刻与登记人。registeredAt 缺席即这一版登在记登记时刻之前；registeredBy
 * 缺席即命令行登的或登在记登记人之前，没记是谁——两格都不当作「某时某人」。registeredBy 写作「发行方#sub」。
 */
export interface NodeCustomsZoneRecord {
  node: string;
  zone: string;
  appliesFrom: string;
  /** 缺席即尚无终点，约定同 CandidatePortRecord。 */
  appliesUntil?: string;
  registeredAt?: string;
  registeredBy?: string;
}

/** 缺省按网点升序；同一网点的各版按生效起点旧的在前。 */
export interface NodeCustomsZoneListResponseBody {
  outcome: 'NODE_CUSTOMS_ZONES_LISTED';
  zones: NodeCustomsZoneRecord[];
  page: CataloguePage;
}

/** 缺省按口岸升序；同一口岸的各版按生效起点旧的在前。 */
export interface CandidatePortListResponseBody {
  outcome: 'CANDIDATE_PORTS_LISTED';
  ports: CandidatePortRecord[];
  page: CataloguePage;
}

/** 缺省按路径升序；同一路径的各版按生效起点旧的在前。 */
export interface DeclarationPathListResponseBody {
  outcome: 'DECLARATION_PATHS_LISTED';
  paths: DeclarationPathRecord[];
  page: CataloguePage;
}

// registry → 结果格的对照,判据同 CaseRegisterBodyByRegistry:调用侧按 registry 收窄
// 后拿到单格类型,不必写空分支。
interface PortsPathsBodyByRegistry {
  'candidate-port': CandidatePortListResponseBody;
  'declaration-path': DeclarationPathListResponseBody;
  'node-zone': NodeCustomsZoneListResponseBody;
}

/** 收哪些键见 ports.CandidatePortPages、DeclarationPathPages 与 NodeCustomsZonePages。 */
export function listPortsPaths<Registry extends PortsPathsRegistry>(
  conditions: RegistryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<PortsPathsBodyByRegistry[Registry]>> {
  return exchangeMasterData<PortsPathsBodyByRegistry[Registry]>(
    catalogueRequestPath('/customs-ports-paths', conditions, after),
  );
}

// —— 门禁规则册：税费付款、毛重差异、付款人要求 ——
// 形状以 internal/customscompliance/adapters/http/query_gate_rules.go 为准。

/** 三本规则册,与传输层 ?registry= 分派同词。 */
export type GateRuleRegistry = 'duty-payment' | 'weight-discrepancy' | 'payer-requirement';

/**
 * 两本规则册共有的几格：门禁三维键、登记时刻与登记人。每把键至多一条、不分版本——同键换规则答内容冲突。scope 为 * 的是随监管
 * 程序登的一份；某批次另登的那份对那一批次整份顶替它。registeredBy 缺席的意思同 NodeCustomsZoneRecord。
 */
export interface GateRuleKeyRecord {
  scope: string;
  /** 封闭四值，同 GateConditionCatalogueRecord.action。 */
  action: string;
  boundary: string;
  registeredAt: string;
  registeredBy?: string;
}

/** 税费付款规则：notAPrecondition 为真即这一步不看付款核对，三个集合都是空数组；否则三个集合是各轴算放过的取值。 */
export interface DutyPaymentGateRuleRecord extends GateRuleKeyRecord {
  notAPrecondition: boolean;
  acceptCoverage: string[];
  acceptDelta: string[];
  acceptValidity: string[];
}

/** 毛重差异规则：notAPrecondition 为真即不比毛重，容差与单位缺席；否则两格都在。 */
export interface WeightDiscrepancyGateRuleRecord extends GateRuleKeyRecord {
  notAPrecondition: boolean;
  maxDelta?: string;
  unit?: string;
}

/** 一种监管程序要不要付款事实写明付款人。一种程序一条，登了不能改；没登的程序核对不了税费付款。 */
export interface PayerRequirementRecord {
  procedure: string;
  payerRequired: boolean;
  registeredAt: string;
}

export interface PayerRequirementListResponseBody {
  outcome: 'PAYER_REQUIREMENTS_LISTED';
  rules: PayerRequirementRecord[];
  page: CataloguePage;
}

export interface DutyPaymentGateRuleListResponseBody {
  outcome: 'DUTY_PAYMENT_GATE_RULES_LISTED';
  rules: DutyPaymentGateRuleRecord[];
  page: CataloguePage;
}

export interface WeightDiscrepancyGateRuleListResponseBody {
  outcome: 'WEIGHT_DISCREPANCY_GATE_RULES_LISTED';
  rules: WeightDiscrepancyGateRuleRecord[];
  page: CataloguePage;
}

interface GateRuleBodyByRegistry {
  'duty-payment': DutyPaymentGateRuleListResponseBody;
  'weight-discrepancy': WeightDiscrepancyGateRuleListResponseBody;
  'payer-requirement': PayerRequirementListResponseBody;
}

/** 收哪些键见 ports.DutyPaymentGateRulePages、WeightDiscrepancyGateRulePages 与 PayerRequirementPages。 */
export function listGateRules<Registry extends GateRuleRegistry>(
  conditions: RegistryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<GateRuleBodyByRegistry[Registry]>> {
  return exchangeMasterData<GateRuleBodyByRegistry[Registry]>(catalogueRequestPath('/customs-gate-rules', conditions, after));
}

// —— 监管凭证册(customs-cases 页凭证签,票 sa-cc/10) ——
// 形状以 internal/customscompliance/adapters/http/query_credentials.go 为准,
// 此处只做镜像不虚构。

/**
 * 一版监管凭证:一身份一版、不可变,换期限或额度是另一张凭证(0014 自注)。uses 只在来源
 * 提供了次数额度时在场——缺席是「来源未提供」,**不是 0 也不是已用尽**:余额(占用 / 释放 /
 * 核销)不是本册登记内容,页面不得把缺席译成一个数字。registeredAt 是登记动作的时钟,与
 * validFrom / validTo 两端是三件事。
 */
export interface CredentialRecord {
  credential: string;
  issuer: string;
  holder: string;
  procedure: string;
  validFrom: string;
  validTo: string;
  uses?: number;
  registeredAt: string;
  /**
   * 登记这一版的操作证据（ADR-0236 决定三）：经管理台手工登记时是 `OPERATOR/<发行方>#<sub>`；缺席是那一路不记登记人
   * （集成客户端或受控 CLI 送入），不是「无人登记」。
   */
  operationEvidence?: string;
}

export interface CredentialListResponseBody {
  outcome: 'CREDENTIALS_LISTED';
  credentials: CredentialRecord[];
  page: CataloguePage;
}

/** 凭证册只有一本,不收分派参数(判据同 listGateConditions)。收哪些键见 ports.CredentialPages。 */
export function listCredentials(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<CredentialListResponseBody>> {
  return exchangeMasterData<CredentialListResponseBody>(catalogueRequestPath('/customs-credentials', conditions, after));
}

// —— 税费付款协作事项册与税费付款核对册 ——
// 形状以 internal/customscompliance/adapters/http/query_duty_collaborations.go 与
// query_duty_verifications.go 为准,此处只做镜像不虚构。两册各立入口、不设 ?registry=:
// 它们是 UC-CC-009「七层对象必须分离」里的两层,各自一口。

/**
 * 一份税费付款协作事项。kind 封闭二值:ASSESSED_DUTY 带 duty 不带 noPayBasis,
 * EXPLICITLY_NOT_REQUIRED 带 noPayBasis,只说其中一笔时另带 duty——第三种「没有结果所以不用付」在类型上没有格(CONTEXT
 * 「税费付款协作事项」:缺少税费结果不能被解释为无需付款)。obligor 只是法定义务人,
 * 实际付款方与最终承担费用的客户可以不同、不能互相推导(CONTEXT「不能互相推导」),本行没有那两列。
 */
export interface DutyCollaborationRecord {
  scope: string;
  kind: string;
  duty?: string;
  noPayBasis?: string;
  obligor: string;
  requirement: string;
  target: string;
  formedAt: string;
}

export interface DutyCollaborationListResponseBody {
  outcome: 'DUTY_COLLABORATIONS_LISTED';
  collaborations: DutyCollaborationRecord[];
  page: CataloguePage;
}

/** 收哪些键见 ports.DutyCollaborationPages。 */
export function listDutyCollaborations(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<DutyCollaborationListResponseBody>> {
  return exchangeMasterData<DutyCollaborationListResponseBody>(catalogueRequestPath('/customs-duty-collaborations', conditions, after));
}

/**
 * 一版税费付款核对。coverage / delta / validity 三轴各自封闭、各占一列——互斥总状态是
 * CONTEXT 明禁形状(ADR-0137 决定三),本行没有、页面也不得折出一个「付款状态」。version
 * 是幂等键上的内容指纹:同键多版本各自成行,迟到事实按新版本追加不覆盖,哪版是当前由
 * 读者按 verifiedAt 判读。basis 是「凭什么把这笔资金关联到这版税费」的证据引用。procedure 是
 * 付款人维按其规则判的真实程序,fundsVersion 是这版核对比的是资金事实的哪一版——两者都是核对记录
 * 的依据维,不是身份维(票 sa-cc/22 / sa-cc/19)。
 */
export interface DutyVerificationRecord {
  duty: string;
  funds: string;
  fundsVersion: string;
  scope: string;
  procedure: string;
  version: string;
  /** 封闭三值 NONE / PARTIAL / COVERED;词表在 presentation.ts。 */
  coverage: string;
  /** 封闭四值 NO_DELTA / SHORT / EXCESS / PENDING。 */
  delta: string;
  /** 封闭四值 VALID / INVALIDATED / CONFLICTING / PENDING。 */
  validity: string;
  basis: string;
  verifiedAt: string;
}

export interface DutyVerificationListResponseBody {
  outcome: 'DUTY_VERIFICATIONS_LISTED';
  verifications: DutyVerificationRecord[];
  page: CataloguePage;
}

/** 收哪些键见 ports.DutyVerificationPages。 */
export function listDutyVerifications(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<DutyVerificationListResponseBody>> {
  return exchangeMasterData<DutyVerificationListResponseBody>(catalogueRequestPath('/customs-duty-verifications', conditions, after));
}

// —— 扣货两册（GET /customs-restrictions，按 registry 分）与内部限制的建立、决定 ——
// 形状以 internal/customscompliance/adapters/http 的 query_restrictions.go 与 internal_restriction_endpoints.go 为准。两册不并成一册：
// 海关放行不解除公司自己设的限制，公司解除也不等于海关放行。

/** 依据一条海关决定立的限制。releasedBy 与 releasedAt 同现同缺，缺席即还扣着。 */
export interface RegulatoryRestrictionRecord {
  restriction: string;
  /** 依据的那条外部监管结果的来源标识。 */
  decision: string;
  scope: string;
  constrains: string[];
  effectiveAt: string;
  releasedBy?: string;
  releasedAt?: string;
}
export interface CoverageRecord {
  scope: string;
  action: string;
  /** 开始时的适用性：IN_FORCE / UNCONFIRMED / CONFLICTING；决定里的覆盖项不带。 */
  standing?: string;
}
/** 责任来源后来作的决定：CONFIRM 确认要拦，RELEASE 不再拦。 */
export interface RestrictionDecisionRecord {
  decision: string;
  kind: string;
  covers: CoverageRecord[];
  evidence: string;
  decidedBy: string;
  authority: string;
  decidedAt: string;
}
export interface InternalRestrictionRecord {
  restriction: string;
  source: string;
  basis: string;
  mode: string;
  decidedBy: string;
  condition: string;
  startedAt: string;
  coverage: CoverageRecord[];
  decisions: RestrictionDecisionRecord[];
}
export type RestrictionRegistry = 'regulatory' | 'internal';
interface RestrictionBodyByRegistry {
  regulatory: { outcome: 'REGULATORY_RESTRICTIONS_LISTED'; restrictions: RegulatoryRestrictionRecord[]; page: CataloguePage };
  internal: { outcome: 'INTERNAL_RESTRICTIONS_LISTED'; restrictions: InternalRestrictionRecord[]; page: CataloguePage };
}
/** 收哪些键见 ports.RegulatoryRestrictionPages 与 InternalRestrictionPages。 */
export function listRestrictions<Registry extends RestrictionRegistry>(
  conditions: RegistryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<RestrictionBodyByRegistry[Registry]>> {
  return exchangeMasterData<RestrictionBodyByRegistry[Registry]>(catalogueRequestPath('/customs-restrictions', conditions, after));
}

export interface InternalRestrictionPayload {
  restrictionId: string;
  source: string;
  basis: string;
  condition: string;
  startedAt: string;
  coverage: CoverageRecord[];
}
export interface InternalRestrictionDecisionPayload {
  restrictionId: string;
  decisionId: string;
  kind: 'CONFIRM' | 'RELEASE';
  source: string;
  covers: CoverageRecord[];
  evidence: string;
  authority: string;
  decidedAt: string;
}
export const establishInternalRestriction = (payload: InternalRestrictionPayload): Promise<ApiResult<RegistrationResponseBody>> => postMasterData<RegistrationResponseBody>('/customs-internal-restrictions', payload);
export const decideInternalRestriction = (payload: InternalRestrictionDecisionPayload): Promise<ApiResult<RegistrationResponseBody>> => postMasterData<RegistrationResponseBody>('/customs-internal-restriction-decisions', payload);

// —— 五类配置登记的在线登记口(ADR-0085,票 admin-write-faces/02 切片 02b) ——
// 形状以 internal/customscompliance/adapters/http/register_configuration.go 为准。
//
// 登记端点与其余命令面同挂字面量 UnconfiguredIntake{}:写准入不另立形,隔离读准入
// (ADR-0078)换得了读行换不了写行。因此墙降之前提交必然答 403
// ACCESS_CHANNEL_NOT_CONFIGURED,那是诚实答案不是接线缺陷;登记参数(PAR-INT-01,实例
// 半边)到位后由装配点换真 Intake 即点亮,本文件一行不用改。
//
// 请求体形状此刻没有契约。ADR-0085 决定三把「渠道原始载荷 → 登记快照」的翻译划给渠道
// 接入契约、随 PAR-INT-01 提供,所以这里不发明字段:页面收的是登记快照 JSON 本体,与
// 受控登记口 parcel-customs-register <命令> -input 吃的同一份形状,原样作请求体送出。
// 真渠道接线时以渠道契约为准重谈,不得反过来把这里当成已发布的 Schema。

/**
 * 交回案件配置族答案（application.CaseConfigurationOutcome）的可在线登记关务册。词与端点
 * 路径、受控 CLI 的子命令逐字同一个——同一本册在写口与 CLI 不换词。解释规则的读口参数是
 * interpretation 而写口词是 interpretation-rule,两处不同源自各自端点,本类型跟写口,不改读口那半。
 *
 * 建案要求规则比配置四类晚一步进来:票 02 的关务片把十二个用例分成「配置四类」与「案件
 * 事实七类」,四加七只有十一个,漏掉的第十二个正是它,端点随之补建。监管凭证（票 sa-cc/07
 * 步二）不是配置册而是一版不可变凭证,进本类型是因为它的登记用例交回同一套配置族答案,
 * `registrationOutcomeLabels` 那张表对它逐格成立;换期限 / 持有人 / 额度在册上全是内容冲突
 * ——那是另一张凭证,走另一个身份登记。
 *
 * 门禁里税费付款、毛重差异两道的规则与门禁目录同键、随监管程序登一次,是配置,同在本类型;节点关务区域同此。
 * 案上此刻的事实(就绪及其撤销、关闭核对清单与逐项)不在本类型:它们挂运营决定能力面,在清关单页「运营决定」签上登,
 * 见 decisions.ts;门禁逐项认定只走受控 CLI。税费付款协作与核对两口的答案代数是另一族,见下面 DutyRegistrationKind。
 */
export type CustomsRegistrationKind =
  | 'interpretation-rule'
  | 'case-requirement'
  | 'jurisdiction-coverage'
  | 'gate-catalog'
  | 'duty-payment-gate-rule'
  | 'weight-discrepancy-gate-rule'
  | 'payer-requirement'
  | 'node-zone'
  | 'candidate-port'
  | 'declaration-path'
  | 'regulatory-credential';

export const customsRegistrationEndpoints: Record<CustomsRegistrationKind, string> = {
  'interpretation-rule': '/customs-interpretation-rule-registrations',
  'case-requirement': '/customs-case-requirement-registrations',
  'jurisdiction-coverage': '/customs-jurisdiction-coverage-registrations',
  'gate-catalog': '/customs-gate-catalog-registrations',
  'duty-payment-gate-rule': '/customs-duty-payment-gate-rule-registrations',
  'weight-discrepancy-gate-rule': '/customs-weight-discrepancy-gate-rule-registrations',
  'payer-requirement': '/customs-payer-requirement-registrations',
  'node-zone': '/customs-node-zone-registrations',
  'candidate-port': '/customs-candidate-port-registrations',
  'declaration-path': '/customs-declaration-path-registrations',
  // 凭证取手工口（ADR-0236）：挂「运营决定」能力面、按 REGULATORY_CREDENTIAL_REGISTRATION 认证，服务端记下登记人。不带 manual
  // 的那一口是集成客户端族给外部系统用的，认客户端凭据，管理台的操作者令牌过不去。CLI 子命令仍叫 regulatory-credential。
  'regulatory-credential': '/customs-regulatory-credential-manual-registrations',
};

/**
 * 一类一个端点,本函数按类取路径而不是裂成五个同形包装。传输层那边逐类各立一个端点
 * 构造函数,为的是让「把一类的译装接到另一类的端点上」在编译期就红;那条保护在这里
 * 没有落点——快照本体在前端是未翻译的 JSON,分不分函数都一样送得出去。
 */
export function registerCustomsConfiguration(
  kind: CustomsRegistrationKind,
  snapshot: unknown,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(customsRegistrationEndpoints[kind], snapshot);
}

/**
 * 登记答案代数(application.CaseConfigurationOutcome 原名),逐格中文。本上下文各类共用
 * 一份——服务端那几个登记端点交回的就是同一个枚举。
 *
 * 没有 UNDECIDED 一格。用例把依赖故障折成那个枚举值,而传输层按 ADR-0022 把它写成
 * 「没形成答案」的 5xx,它到不了这张表;真落进来会被 RegistrationPanel 当成登记册的治理
 * 答案示出,而两者的续办动作相反——未决重跑同一份即可,治理答案重试没有用。
 *
 * 负向三格逐格分开说而不折成一句「提交失败」:原行都不被顶替,但续办动作各不相同——
 * 冲突要人工核对既有登记,受理门拒绝要补齐缺件,重放则什么都不用做。
 */
export const registrationOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记',
  EXISTING: '已在册——同键同内容的重放,原行不动',
  // 改法随各册而异,所以这一格只说不变式加「去核对」,不给一个只对一半册子成立的处方:
  // 三本版本册可以换一个更晚的生效起点登新版,建案要求规则没有版本维,同键异内容一律
  // 落在本格。写死「换生效起点」会让登记方在后者上试一个根本不存在的动作。
  CONTENT_CONFLICT:
    '内容冲突——同键异内容绝不顶替,原行原样留着;续办先核对既有登记,改法随该册有无版本维而异',
  NOT_ACCEPTED: '受理门拒绝——缺件或形状不合,补齐后重登;原行不被顶替',
  COUNTRY_NOT_ENABLED: '口岸所在国租户此刻没启用——先在启用范围里启用这个国家，再重登',
  // 只有挂靠登记会答这一格：税费付款、毛重差异两条规则挂在放行检查项目上。
  NOT_REGISTERED: '它挂靠的放行检查项目还没登——先登同一步、同一监管程序的放行检查项目，再登这条规则',
};

// —— 税费付款协作事项与税费付款核对两口的在线登记(ADR-0085,票 sa-cc/07 步二) ——
// 形状以 internal/customscompliance/adapters/http/register_credential_and_duty.go 为准。
//
// 两口与上面配置族分开成一族,不并进 CustomsRegistrationKind:它们的登记用例交回的是另一套
// 答案代数(application.DutyReconciliationResult),「未决」在那一族分业务未决与依赖故障两半
// ——前者是形成了的答案(200 带 undecidedReason),后者才是没形成答案(5xx)。并进配置族就得让
// registrationOutcomeLabels 那张表替两族说话,而两族有重名格(NOT_ACCEPTED)、续办说法不同。
//
// 写准入、请求体形状与墙降前必答 403 的口径同上面配置族,此处不复述。

/** 协作 / 核对两口封闭二格,词与端点路径、受控 CLI 子命令逐字同一个。 */
export type DutyRegistrationKind = 'duty-collaboration' | 'duty-payment-verification';

export const dutyRegistrationEndpoints: Record<DutyRegistrationKind, string> = {
  'duty-collaboration': '/customs-duty-collaboration-registrations',
  'duty-payment-verification': '/customs-duty-payment-verification-registrations',
};

export function registerDutyReconciliation(
  kind: DutyRegistrationKind,
  snapshot: unknown,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(dutyRegistrationEndpoints[kind], snapshot);
}

/**
 * 协作 / 核对两口的登记答案代数(application.DutyReconciliationOutcome 原名),逐格中文。两口
 * 共一张表:同一个枚举、同一格不因来自哪一口而换说法(判据同受控 CLI 的一族一张表)。
 *
 * 资金事实那族格(FUNDS_FACT_RECEIVED / EXISTING_FUNDS_FACT / FUNDS_FACT_CONTENT_CONFLICT)不在表上:
 * 没有任何在线口能交回它们——资金事实只经 settlement-accounting 的采用信封进 CC(ADR-0137 决定
 * 四),列出来就是给一格走不到的答案配中文。核对没有「内容冲突」格:同三维换内容是新版本追加
 * (迟到事实按新版本进、不按到达顺序覆盖),答的仍是形成——表上没有这一格不是漏,是该族的形状。
 *
 * UNDECIDED 这一格**在表上**,与配置族那张表相反:那边用例把依赖故障折成 UNDECIDED、传输层写成
 * 5xx,它到不了表;这边 200 带 outcome=UNDECIDED 只有一种来路——义务依据缺席的业务未决(等核定
 * 税费或明确无需付款依据到了重发同一份),原因在 dutyUndecidedReasonLabels 逐格说。
 *
 * 负向各格续办动作不同,逐格分开说:待关联要补权威关联依据(金额相等、同范围、同付款人都不算)
 * 再登;两道前置未齐要等前置落册后重发同一份;受理门拒绝要改内容;冲突要人工核对。
 */
export const dutyRegistrationOutcomeLabels: Record<string, string> = {
  COLLABORATION_FORMED: '协作事项已形成',
  EXISTING_COLLABORATION: '协作事项已存在——同键同内容的重放,原行不动',
  COLLABORATION_CONTENT_CONFLICT:
    '协作事项内容冲突——同(范围,税费引用)已在册且内容不同,绝不顶替;先核对既有协作事项',
  DUTY_VERIFICATION_FORMED: '核对已形成',
  EXISTING_DUTY_VERIFICATION: '核对已存在——同三维同内容的重放,原行不动;换内容是新版本追加,不是冲突',
  FUNDS_FACT_PENDING_ASSOCIATION:
    '待关联——无权威关联依据不关联;金额相等、同范围、同付款人都不单独构成依据,补上依据再登',
  FUNDS_FACT_NOT_RECEIVED: '资金事实未接收——前置未齐;等 settlement-accounting 采用的资金事实到了 CC 再重发同一份',
  COLLABORATION_NOT_FORMED: '协作事项未形成——前置未齐;先登协作事项再重发同一份',
  NOT_ACCEPTED: '受理门拒绝——缺件或形状不合,补齐后重登;原行不被顶替',
  UNDECIDED: '业务未决——编排形成了答案但在等前置,见「在等」;等到了重发同一份即可',
};

/** 业务未决原因的逐格中文(application.DutyReconciliationReason 里唯一能随 200 到场的那一格)。 */
export const dutyUndecidedReasonLabels: Record<string, string> = {
  DUTY_OBLIGATION_BASIS_ABSENT:
    '义务依据缺席——既无已接受的监管核定税费,也无明确无需付款依据;缺少税费结果不能被解释为无需付款',
};

// —— 关务记录四口(customs-cases 页对象族签与门禁判断册签,票 demo-2026-10-30/01) ——
// 形状以 internal/customscompliance/adapters/http/query_operations_records.go 为准,此处只做镜像不虚构。
// 四口各立入口:分层保存的外部结果不能被一个端点的参数集串成「一个状态」。

export interface CaseParcelBody {
  parcel: string;
  customer: string;
  sourceRef: string;
}

export interface CaseRoleBody {
  role: string;
  party: string;
  authority: string;
}

export interface DeclarationUnitBody {
  unit: string;
  procedure: string;
  members: string[];
  formedAt: string;
  replacesUnit?: string;
  /** 资料就绪与提交授权；缺席即没登过，撤销过的在，带着撤销。 */
  readiness?: UnitStatementBody;
  authority?: UnitStatementBody;
  /** 当前那一版；缺席即还没提交过。 */
  submission?: SubmissionVersionBody;
  /** 一共成过几版。 */
  versions: number;
  /** 海关对这一批各版的全部答复。 */
  results: ExternalResultBody[];
  /** 由谁报关；缺席即还没写。 */
  handling?: UnitHandlingBody;
  /** 报关费最近一次判的结果；缺席即还没判过。 */
  charge?: UnitChargeBody;
}

export interface UnitStatementBody {
  reference: string;
  statedAt: string;
  revokedBy?: string;
  revokedAt?: string;
}

/** OWN 本公司自己报 / ENTRUSTED 交给 agreement 那份供应商协议的报关行。 */
export interface UnitHandlingBody {
  handling: string;
  agreement?: string;
  reason?: string;
  statedBy: string;
  statedAt: string;
}

/** standing 的各格见 declaration-handling 的 customsChargeNote；released 说判的时候已经全部放行没有。 */
export interface UnitChargeBody {
  standing: string;
  agreement?: string;
  released: boolean;
  judgedAt: string;
}

/** 关闭记录只在案件已有关闭记录时在场;缺席即未关闭。 */
export interface CaseClosureBody {
  decidedBy: string;
  cutoffAt: string;
  verifiedAt: string;
  closedAt: string;
  itemCount: number;
  reopenCount: number;
}

/** 单据上记下的无号情形（ADR-0355 决定七、十一）；有单据号的单据不带这一格。 */
export type DocumentNumberAbsence = 'ISSUED_BEFORE_NUMBERING' | 'NUMBERING_TIME_ZONE_NOT_CONFIGURED';

export interface CustomsCaseBody {
  case: string;
  /** 清关单的单据号；没有单据号的清关单不带这一格（不答空串，也不拿 case 顶），由 documentNumberAbsence 说是哪一种情形。 */
  documentNumber?: string;
  documentNumberAbsence?: DocumentNumberAbsence;
  jurisdiction: string;
  direction: string;
  procedure: string;
  obligation: string;
  establishedAt: string;
  parcels: CaseParcelBody[];
  roles: CaseRoleBody[];
  units: DeclarationUnitBody[];
  /** 关闭核对清单；缺席即还没建，建了没登事项的 items 是空数组。 */
  checklist?: { registeredAt: string; items: ClosureObligationItemRecord[] };
  closure?: CaseClosureBody;
  nextStep: CaseStep;
  /** 这张单上最近一次有动静：建单、申报、递交、海关答复、关单取最晚的。 */
  lastMovedAt: string;
}

/** 接下来卡在哪一步，词与先后以 internal/customscompliance/ports 的 CaseSteps 为准。 */
export type CaseStep = 'REVIEW' | 'DECLARE' | 'LODGE' | 'AWAIT_RECEIPT' | 'CLOSE' | 'CLOSED';

export interface CustomsCaseListResponseBody {
  outcome: 'CUSTOMS_CASES_LISTED';
  cases: CustomsCaseBody[];
  page: CataloguePage;
  /** 除 nextStep 以外的条件都照旧时，每一步各有几张。 */
  facets?: CatalogueFacets;
}

/** 收哪些键见 ports.CustomsCasePages。 */
export function listCustomsCases(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<CustomsCaseListResponseBody>> {
  return exchangeMasterData<CustomsCaseListResponseBody>(catalogueRequestPath('/customs-case-records', conditions, after));
}

/** 写明一个报关批次由谁报关；同样的内容再交一次就是照现在的协议把报关费重判一遍。 */
export function stateDeclarationHandling(payload: DeclarationHandlingPayload): Promise<ApiResult<DeclarationHandlingResponseBody>> {
  return postMasterData<DeclarationHandlingResponseBody>(declarationHandlingPath, payload);
}

/** 一问带几个案件标识。几百个标识拼进一条查询串会超出代理对请求行长度的上限，分批问。 */
export const CASE_LOOKUP_BATCH = 50;

/**
 * 别的册只带案件标识时（关闭核对目录），按筛选维 case（逐字比、可多值）把那几张清关单读回来换号。分批问、每批读到末页，
 * 任一批没答出就交回那一批的答复，不拿半份冒充全部；没找到的标识不在答复里。
 */
export async function findCustomsCasesById(caseIds: readonly string[]): Promise<ApiResult<CustomsCaseBody[]>> {
  const found: CustomsCaseBody[] = [];
  let status = 200;
  for (let start = 0; start < caseIds.length; start += CASE_LOOKUP_BATCH) {
    const batch = caseIds.slice(start, start + CASE_LOOKUP_BATCH);
    const answer = await everyPage((after) => listCustomsCases({ filters: { case: batch } }, after), (body) => body.cases);
    if (answer.kind !== 'outcome') return answer;
    found.push(...answer.body);
    status = answer.status;
  }
  return { kind: 'outcome', status, body: found };
}

export interface TechnicalReceiptBody {
  source: string;
  outcome: string;
  occurredAt: string;
  receivedAt: string;
}

/** 人工递交的留痕：只在这份发送事实是人工递交登记形成的时在场。reference 是对方给的受理号，可缺。 */
export interface ManualLodgementBody {
  lodgedBy: string;
  original: string;
  reference?: string;
  recordedAt: string;
}

export interface SendFactBody {
  sentAt: string;
  outcome: string;
  channelMessage?: string;
  responseRef?: string;
  manualLodgement?: ManualLodgementBody;
}

/** 尝试登记、发送事实、技术回执三件事分开上列;sentAt 缺席即尚未越过发送边界。 */
export interface SubmissionAttemptBody {
  sequence: number;
  target: string;
  result: string;
  safeResend?: string;
  sentAt?: string;
  sendFact?: SendFactBody;
  receipts: TechnicalReceiptBody[];
}

/** 成版时记下的一件成员实测毛重。数组为空是这一版没有称到。 */
export interface MemberMeasuredWeightBody {
  parcel: string;
  grossWeight: string;
  grossWeightUnit: string;
  measurementSource: string;
  measuredAt: string;
}

/** 当前版上，此刻的实测与申报时记下的那一条是否还是同一条。重量四格只在此刻有一条时在场。 */
export interface MemberMeasurementNowBody {
  parcel: string;
  state: string;
  grossWeight?: string;
  grossWeightUnit?: string;
  measurementSource?: string;
  measuredAt?: string;
}

export interface SubmissionVersionBody {
  version: string;
  unit: string;
  procedure: string;
  contentDigest: string;
  members: string[];
  dossier: string;
  roles: string;
  readinessBasis: string;
  authority: string;
  fixedAt: string;
  isCurrent: boolean;
  correctedFrom?: string;
  attempts: SubmissionAttemptBody[];
  memberWeights: MemberMeasuredWeightBody[];
  measurementsNow?: MemberMeasurementNowBody[];
}

export interface SubmissionVersionListResponseBody {
  outcome: 'SUBMISSION_VERSIONS_LISTED';
  submissions: SubmissionVersionBody[];
  page: CataloguePage;
}

/** 收哪些键见 ports.SubmissionVersionPages。 */
export function listSubmissionVersions(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<SubmissionVersionListResponseBody>> {
  return exchangeMasterData<SubmissionVersionListResponseBody>(catalogueRequestPath('/customs-submission-records', conditions, after));
}

export interface ReleaseBody {
  kind: string;
  authority: string;
  scope: string;
  condition?: string;
}

/** unattributable 为真即归属不上任何提交版本:只留原始语义,不猜版本、不补造层次。 */
export interface ExternalResultBody {
  source: string;
  layer?: string;
  role?: string;
  rawSemantics?: string;
  rule?: string;
  submissionVersion?: string;
  claimedVersion?: string;
  scope?: string;
  unattributable: boolean;
  layerConflict: boolean;
  correctsSource?: string;
  correctionInForce: boolean;
  occurredAt?: string;
  receivedAt?: string;
  recordedAt: string;
  release?: ReleaseBody;
  /** 此刻能不能拿来当依据，词以 internal/customscompliance/ports 的 ResultStandings 为准。 */
  standing: ResultStanding;
  /** 归得上的才有：哪一批、哪张清关单。 */
  unit?: string;
  case?: string;
  caseNumber?: string;
  /** 只在这条结果是人工录入的时在场；缺席即接口送来的。 */
  manualEntry?: ManualEntryRecord;
}

/** 作数 / 被更正过 / 与同层另一条矛盾 / 归属不上任何一版。 */
export type ResultStanding = 'IN_FORCE' | 'SUPERSEDED' | 'CONFLICTING' | 'UNATTRIBUTABLE';

export interface ExternalResultListResponseBody {
  outcome: 'EXTERNAL_RESULTS_LISTED';
  results: ExternalResultBody[];
  page: CataloguePage;
  facets?: CatalogueFacets;
}

/** 收哪些键见 ports.ExternalResultPages；按归属的提交版本收窄是选择器 version，本目录的页面不用。 */
export function listExternalResults(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ExternalResultListResponseBody>> {
  return exchangeMasterData<ExternalResultListResponseBody>(catalogueRequestPath('/customs-external-result-records', conditions, after));
}

/**
 * 一份外部监管舱单在册的那一版。priorVersion 首版缺席；associationUnit 尚未关联到报关批次即缺席；
 * manualEntry 只在在册的这一版是人工录入的时在场，缺席即承运方系统声明的；supersededManualEntry 是最近一份被承运方系统的声明
 * 取代的人工录入，没有即缺席。
 */
export interface ExternalManifestReferenceBody {
  carrier: string;
  manifest: string;
  version: string;
  procedure: string;
  direction: string;
  scope: string;
  sourceFact: string;
  acceptedAt: string;
  priorVersion?: string;
  associationUnit?: string;
  manualEntry?: ManualEntryRecord;
  supersededManualEntry?: ManualEntryRecord & {
    version: string;
    procedure: string;
    direction: string;
    scope: string;
    supersededAt: string;
  };
}

export interface ExternalManifestReferenceListResponseBody {
  outcome: 'EXTERNAL_MANIFEST_REFERENCES_LISTED';
  manifests: ExternalManifestReferenceBody[];
  page: CataloguePage;
}

/** 收哪些键见 ports.ExternalManifestReferencePages。 */
export function listExternalManifestReferences(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ExternalManifestReferenceListResponseBody>> {
  return exchangeMasterData<ExternalManifestReferenceListResponseBody>(
    catalogueRequestPath('/customs-external-manifest-reference-records', conditions, after),
  );
}

export interface AdmissionBasisBody {
  cause: string;
  scope?: string;
  procedure?: string;
  sources: string[];
}

export interface AdmissionFindingBody {
  action: string;
  answer: string;
  bases: AdmissionBasisBody[];
}

export interface AdmissionZoneBody {
  node: string;
  zone?: string;
  registered: boolean;
}

export interface AdmissionJudgementBody {
  judgement: string;
  object: string;
  intent: string;
  node: string;
  onwardNode?: string;
  actionAt: string;
  crossZone: string;
  answer: string;
  zones: AdmissionZoneBody[];
  findings: AdmissionFindingBody[];
  judgedAt: string;
  /** 人把这一份了结过才有；卡关清单上的行永远没有。 */
  closure?: AdmissionClosureBody;
}

/** 一条了结：谁（发行方#sub）、什么时候、为什么。 */
export interface AdmissionClosureBody {
  reason: string;
  closedBy: string;
  closedAt: string;
}

export interface AdmissionJudgementListResponseBody {
  outcome: 'ACTION_ADMISSION_JUDGEMENTS_LISTED';
  judgements: AdmissionJudgementBody[];
  page: CataloguePage;
}

/** 收哪些键见 ports.AdmissionJudgementPages。按包裹号查走筛选维 object（判断册的对象是声明包裹，传申报单元号得空册）；缺省最近的判断在前。 */
export function listAdmissionJudgements(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<AdmissionJudgementListResponseBody>> {
  return exchangeMasterData<AdmissionJudgementListResponseBody>(
    catalogueRequestPath('/customs-action-admission-judgements', conditions, after),
  );
}

/**
 * 卡关对象：每个对象最近那一刻的放行检查（动作准入判断）里有一份没让动作过门的（阻断、未决、未配置）。unadmittedCount 是全部件数，
 * 不随翻页与检索变；judgements 是其中一页，每个对象一行、卡得最久的在前，行形与判断册同一份。哪一格算不过门、「最近」怎么取，
 * 以 internal/customscompliance/ports 的 UnadmittedObjects 为准，此处只做镜像。truncated 与 page.next 不为空同义，页面读 page。
 */
export interface UnadmittedObjectListResponseBody {
  outcome: 'UNADMITTED_OBJECTS_LISTED';
  unadmittedCount: number;
  truncated: boolean;
  judgements: AdmissionJudgementBody[];
  page: CataloguePage;
}

/** 待建清关单一行可用来建案的一条规则：辖区与监管程序，取自答要建案的建案要求规则。 */
/** coverageRegistered 为真即这个辖区登了覆盖且覆盖这一侧的国家；为假即辖区没登覆盖，这条规则管不管这个国家要人自己核对。 */
export interface PendingCaseCandidateBody {
  jurisdiction: string;
  procedure: string;
  basis: string;
  coverageRegistered: boolean;
}

/**
 * 待建清关单的一行：一件已接受的跨境包裹在一个方向上还没有清关单，而那个方向有答要建案的规则。country 是这一侧的国家（出口取寄件国，
 * 进口取收件国）；documentNumber 是委托的运单号，没有号的委托缺席；candidates 至少一项，几项时由人按国家选。
 * 以 internal/customscompliance/adapters/http 的待建清关单答复为准，此处只做镜像。
 */
export interface PendingCaseParcelBody {
  shipmentRequest: string;
  documentNumber?: string;
  customer: string;
  parcel: string;
  direction: 'EXPORT' | 'IMPORT';
  country: string;
  senderCountry: string;
  deliveryCountry: string;
  submittedAt: string;
  candidates: PendingCaseCandidateBody[];
  /** 这件怎么走完的、什么时候；只在 endedParcels 的行上。 */
  finalOutcome?: string;
  finalAt?: string;
}

/**
 * requiredRules 为零即租户没登任何答要建案的规则。olderUnscanned 即只扫了最近受理的一批跨境包裹、更早受理的没有查；truncated
 * 即清单不是全貌，它包含 olderUnscanned——olderUnscanned 为假时 truncated 就是还有没列出的。不翻页。
 *
 * parcels 只有还没走完的；endedParcels 是已经走完而那一侧一直没建过单的，endedCount 是它截断之前的行数。已取消的两边都不在。
 */
export interface PendingCaseParcelsResponseBody {
  outcome: 'PENDING_CASE_PARCELS_LISTED';
  requiredRules: number;
  truncated: boolean;
  olderUnscanned: boolean;
  parcels: PendingCaseParcelBody[];
  endedCount: number;
  endedParcels: PendingCaseParcelBody[];
}

export function listPendingCaseParcels(): Promise<ApiResult<PendingCaseParcelsResponseBody>> {
  return exchangeMasterData<PendingCaseParcelsResponseBody>('/customs-pending-case-parcels');
}

/**
 * 辖区覆盖的一版：一个辖区自 appliesFrom 起覆盖哪些国家 / 地区（码升序）。inForce 为真即它是这个辖区此刻生效的那一版；
 * 起点还没到的新版与已被后一版取代的旧版都是假。registeredBy 是登记人（发行方#sub），命令行工具登的缺席。
 */
export interface JurisdictionCoverageRecord {
  jurisdiction: string;
  appliesFrom: string;
  countries: string[];
  basis: string;
  inForce: boolean;
  registeredBy?: string;
  registeredAt: string;
}

/** 按辖区升序、同一辖区起点晚的在前。不翻页；truncated 为真即册上的版本多于这一次列出的。 */
export interface JurisdictionCoverageListResponseBody {
  outcome: 'JURISDICTION_COVERAGES_LISTED';
  truncated: boolean;
  coverages: JurisdictionCoverageRecord[];
}

export function listJurisdictionCoverages(): Promise<ApiResult<JurisdictionCoverageListResponseBody>> {
  return exchangeMasterData<JurisdictionCoverageListResponseBody>('/customs-jurisdiction-coverages');
}

/**
 * 把册上一份放行检查当时那一问照此刻的登记册再问一遍（对象、动作与动作时点都从那一份读回）。REJUDGED 是记成了新的一份，
 * UNCHANGED 是答复与依据同册上已有的一份；admits 为真即这一次过了。
 */
export interface AdmissionRejudgementResponseBody {
  outcome: 'REJUDGED' | 'UNCHANGED' | 'JUDGEMENT_NOT_FOUND' | 'NOT_ACCEPTED' | 'UNREADABLE';
  judgement?: string;
  answer?: string;
  admits?: boolean;
  unreadableReason?: string;
}

/** 把一份没过的放行检查移出卡关清单，原因必填。closure 在 CLOSED 与 ALREADY_CLOSED 两格在场，后一格给的是先到那一条。 */
export interface AdmissionClosureResponseBody {
  outcome: 'CLOSED' | 'ALREADY_CLOSED' | 'NOTHING_TO_CLOSE' | 'JUDGEMENT_NOT_FOUND' | 'NOT_ACCEPTED' | 'UNREADABLE';
  closure?: AdmissionClosureBody;
}

export function closeAdmission(judgement: string, reason: string): Promise<ApiResult<AdmissionClosureResponseBody>> {
  return postMasterData<AdmissionClosureResponseBody>('/customs-action-admission-closures', { judgement, reason });
}

export function rejudgeAdmission(judgement: string): Promise<ApiResult<AdmissionRejudgementResponseBody>> {
  return postMasterData<AdmissionRejudgementResponseBody>('/customs-action-admission-rejudgements', { judgement });
}

/** 收哪些键见 ports.UnadmittedObjectPages；首页待办只数 unadmittedCount，不带条件调。 */
export function listUnadmittedObjects(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<UnadmittedObjectListResponseBody>> {
  return exchangeMasterData<UnadmittedObjectListResponseBody>(catalogueRequestPath('/customs-unadmitted-objects', conditions, after));
}
