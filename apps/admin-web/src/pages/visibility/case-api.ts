// VE 案件侧的读面（GET /exception-triage-records、GET /exception-case-records、GET /exception-case-evidence、
// GET /claims-recovery-records，票 admin-skeleton-closure-batch/06）。与本目录
// catalogue-api.ts 分文件：那边是目录侧六册（已接线，本文件一个符号都不碰），这边
// 是案件侧登记册查阅；传输与五格判读收敛在共享 catalogue-api。
//
// 形状以 internal/visibilityexception/adapters/http/query_exception_triage_records.go、
// query_exception_case_records.go、query_claims_recovery_records.go 为准，此处只做
// 镜像不虚构；registry 是传输形状由调用方给定，响应外壳的 outcome 词已把册子分开。
//
// 三个读口已迁到 ADR-0144：游标、排序、筛选维与 `q` 经 catalogueRequestPath 拼进查询串，答复多一格 page；不带参数即
// 裸路径。registry 是册子选择器（决定四），与条件并在同一组里，换册即换条件签名。每册收哪些键以
// internal/visibilityexception/ports 的 catalogue_pages.go 为准——集外的键答 400，这里不自造。

import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';

export type { ApiResult } from '../catalogue-api';

// ---- 异常信号与处置请求（异常页） ----

export type ExceptionTriageRegistry = 'signal-episode' | 'disposition-request';

/** 分诊结论三件成对在场（0002 与发作期同笔提交）；outcome 词表复用 presentation.ts。 */
export interface TriageConclusionRecord {
  outcome: string;
  rule: string;
  triagedAt: string;
}

/**
 * 发作期的一条事实依据：指回已接受事实的源上下文、事实引用与版本；judgement 缺席即
 * 那份源事实没有随带判断标识（出发门禁阻断信号带的是关务判断标识）。
 */
export interface SignalFactBasisRecord {
  source: string;
  fact: string;
  version: string;
  judgement?: string;
}

/**
 * 一段信号发作期连同它的分诊结论。ended 两键成对缺席即仍活跃；triage 缺席即尚未
 * 分诊——缺席即答案，页面不代判。信号类型与可信度是开放引用，原词直示。
 * causalCondition 是同一对象同一类型分期的那一维；因果条件立起来之前落库的存量行
 * 如实是 RECORDED_BEFORE_CAUSAL_CONDITION、factBasis 为空数组，页面不代补。
 */
export interface SignalEpisodeRecord {
  episodeId: string;
  parcel: string;
  kind: string;
  causalCondition: string;
  factBasis: SignalFactBasisRecord[];
  rule: string;
  confidence: string;
  hits: number;
  startedAt: string;
  lastHitAt: string;
  releaseBasis?: string;
  endedAt?: string;
  /** 结束这一期的操作者（「发行方#sub」）；没结束即缺席。 */
  endedBy?: string;
  priorEpisode?: string;
  triage?: TriageConclusionRecord;
  /** 停在哪一步、归到的那件案件、对它的客户走到哪一步；旧后端不带这几格。 */
  step?: SignalStep;
  case?: SignalCaseRecord;
  notice?: SignalNoticeRecord;
}

/** 一条信号停在哪一步（domain.SignalStep 封闭词）。 */
export type SignalStep = 'REVIEW' | 'ATTACH' | 'WATCH' | 'ON_CASE' | 'OVER';
/** 对客户走到哪一步（domain.CustomerNoticeStage 封闭词）。 */
export type CustomerNoticeStage = 'NOT_JUDGED' | 'WITHHELD' | 'AWAITING_AUTHORIZATION' | 'TO_SEND' | 'SEND_FAILED' | 'SENT' | 'CONFIRMED';

/** 信号归到的那件案件。linkage 是怎么归的：AUTO_ESTABLISHED / ESTABLISHED / ATTACHED；后两种由人定，带谁定的与缘故。 */
export interface SignalCaseRecord {
  caseId: string;
  documentNumber?: string;
  phase: string;
  linkage: string;
  grounds?: string;
  linkedBy?: string;
  linkedAt: string;
}

/** 对客户走到的那一步连同决定与通知；没判过的只有 stage。channel 与 deadline 随通知在场，authorized 是由人确认过才放行的。 */
export interface SignalNoticeRecord {
  stage: CustomerNoticeStage;
  customer?: string;
  policy?: string;
  content?: string;
  decidedBy?: string;
  decidedAt?: string;
  authorized?: boolean;
  notificationId?: string;
  channel?: string;
  obligation?: string;
  deadline?: string;
  milestones?: NotificationMilestoneRecord[];
  manualRecord?: ManualNotificationRecord;
}

/**
 * outcome 取 SIGNAL_RECORDED / HIT_RECORDED / PARCEL_NOT_TRACKED / NOT_ACCEPTED / CASE_NUMBERING_RULE_COLLISION；triage 是分诊走向
 * （开期或重开时在场），caseId 与 caseNumber 只在这一轮自动建了案时在场。
 */
export interface ExceptionSignalRecordResponseBody {
  outcome: string;
  episodeId?: string;
  hits?: number;
  triage?: string;
  caseId?: string;
  caseNumber?: string;
  handoffPending?: boolean;
}

/**
 * 一份处置请求。judgment 两键成对缺席即源上下文尚无答复（封闭四走向，词表在
 * case-presentation.ts）；cancellation 只在已判断后可能在场；supersededBy 在场即
 * 这行已被替代——替代不是删除，原请求照列。实际执行结果没有键：那是目标上下文
 * 按事实返回的东西。
 */
export interface DispositionRequestRecord {
  requestId: string;
  caseId: string;
  /** 所属案件的单据号；案件没有号时缺席，不拿 caseId 顶。 */
  caseDocumentNumber?: string;
  targetContext: string;
  action: string;
  scope: string;
  reason: string;
  evidence: string;
  intentVersion: number;
  sentAt: string;
  acceptanceWindow?: string;
  judgment?: string;
  judgedAt?: string;
  cancellation?: string;
  supersededBy?: string;
}

export type ExceptionTriageListResponseBody =
  | { outcome: 'SIGNAL_EPISODES_LISTED'; episodes: SignalEpisodeRecord[]; page: CataloguePage; facets?: CatalogueFacets }
  | { outcome: 'DISPOSITION_REQUESTS_LISTED'; requests: DispositionRequestRecord[]; page: CataloguePage };

interface TriageBodyByRegistry {
  'signal-episode': Extract<
    ExceptionTriageListResponseBody,
    { outcome: 'SIGNAL_EPISODES_LISTED' }
  >;
  'disposition-request': Extract<
    ExceptionTriageListResponseBody,
    { outcome: 'DISPOSITION_REQUESTS_LISTED' }
  >;
}

/** 分诊查阅一问的条件：registry 选哪本册，保持原义、不兼作筛选维（ADR-0144 决定四），但同样进游标摘要。 */
export type ExceptionTriageConditions<Registry extends ExceptionTriageRegistry> = CatalogueConditions & {
  readonly selectors: { readonly registry: Registry };
};

export function exceptionTriageConditions<Registry extends ExceptionTriageRegistry>(
  registry: Registry,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): ExceptionTriageConditions<Registry> {
  return { ...conditions, selectors: { registry } };
}

/** 返回类型按条件里的 registry 收窄：两册行形状不同，页面按视图择形状。收哪些键见 ports.SignalEpisodePages 与 DispositionRequestPages。 */
export function listExceptionTriageRecords<Registry extends ExceptionTriageRegistry>(
  conditions: ExceptionTriageConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<TriageBodyByRegistry[Registry]>> {
  return exchangeMasterData<TriageBodyByRegistry[Registry]>(
    catalogueRequestPath('/exception-triage-records', conditions, after),
  );
}

// ---- 异常案件（异常页） ----

/**
 * 一件异常案件。phase 三相封闭词（词表在 case-presentation.ts）；conclusion 只随
 * 已关闭在场；mergedInto 在场即受控归并（原编号不删除）。页面模板的严重度、优先级、
 * 当前工作条件与响应周期在存储上没有登记格——键结构上不存在，不是空值（票 06
 * Comments）。
 */
export interface ExceptionCaseRecord {
  caseId: string;
  /** 案件的单据号（ADR-0355）；没有号时缺席，documentNumberAbsence 说为什么（document-number.ts）。 */
  documentNumber?: string;
  documentNumberAbsence?: string;
  rootParcel: string;
  impactScope: string;
  responsibleTeam: string;
  phase: string;
  establishedAt: string;
  firstResponse?: string;
  closedAt?: string;
  conclusion?: string;
  mergedInto?: string;
  mergedIntoNumber?: string;
  firstResponseBy?: string;
  closedBy?: string;
  /** 这件案件为之而立的那条信号；没记是哪条立的案件缺席。 */
  signal?: FoundingSignalRecord;
  /** 案件上各条信号对客户走到的那几步，去重；旧后端不带这一格与 holds。 */
  notices?: CustomerNoticeStage[];
  /** 案件上各挂着几样东西，详情另读。 */
  holds?: { signals: number; evidence: number; recoveries: number; dispositionRequests: number; mergedCases: number };
}

export interface FoundingSignalRecord {
  episodeId: string;
  kind: string;
  confidence: string;
  startedAt: string;
  endedAt?: string;
  linkage: string;
  grounds?: string;
  linkedBy?: string;
}

export interface ExceptionCaseListResponseBody {
  outcome: 'EXCEPTION_CASES_LISTED';
  cases: ExceptionCaseRecord[];
  page: CataloguePage;
  facets?: CatalogueFacets;
}

/** 案件引用的一份材料：原件不进系统，记的是它的内容指纹、谁交来的、采不采信。 */
export interface CaseEvidenceRecord {
  evidenceId: string;
  label: string;
  citedBy: string;
  citedAt: string;
  provider: string;
  contentDigest: string;
  submittedAt: string;
  /** RECEIVED / CREDITED / DISCREDITED。 */
  appraisal: string;
  appraisalBasis?: string;
  appraisedBy?: string;
  appraisedAt?: string;
  disclosures?: { scope: string; redactedDigest: string; preparedAt: string }[];
}

/** outcome 取 CASE_EVIDENCE_LISTED / CASE_NOT_FOUND；后一格 evidence 为 null。 */
export function listCaseEvidence(caseId: string): Promise<ApiResult<{ outcome: string; evidence: CaseEvidenceRecord[] | null }>> {
  return exchangeMasterData(`/exception-case-evidence?case=${encodeURIComponent(caseId)}`);
}

/** 单册端点无 registry 参数：页面只有一张案件列表。收哪些键见 ports.ExceptionCasePages。 */
export function listExceptionCaseRecords(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ExceptionCaseListResponseBody>> {
  return exchangeMasterData<ExceptionCaseListResponseBody>(catalogueRequestPath('/exception-case-records', conditions, after));
}

// ---- 索赔与追偿 ----

export type ClaimsRecoveryRegistry =
  | 'customer-notification'
  | 'claim-item'
  | 'recovery-matter';

/** 通知过程的一个节点：封闭六值，分别记录不覆盖。 */
export interface NotificationMilestoneRecord {
  milestone: string;
  recordedAt: string;
}

/**
 * 一份客户异常通知义务。content 是披露内容快照的引用不是正文；milestones 整列照
 * 登记转写，页面不把它们折成一个「已通知」——哪个结果满足通知义务由客户合同与
 * 通知策略判断。
 */
export interface CustomerNotificationRecord {
  notificationId: string;
  customer: string;
  episode: string;
  decidedAt: string;
  policy: string;
  content: string;
  deadline: string;
  channel: string;
  obligation: string;
  milestones: NotificationMilestoneRecord[];
  /** 只在这份通知是人工告知后登记的时在场；缺席即经通知通道推送的，或还没发出。 */
  manualRecord?: ManualNotificationRecord;
}

/** 人工告知的留痕：谁告知的、用什么方式、凭哪份原件、何时登记的。 */
export interface ManualNotificationRecord {
  notifiedBy: string;
  method: string;
  original: string;
  recordedAt: string;
}

/**
 * 一件客户索赔项。三判分步：screen 两键成对在场即资格初筛已判（封闭三值）；
 * conclusion 四值封闭随行带结论时刻与复核截止；priorConclusion 在场即复核换过版。
 * supplement 四键只随等待补充在场；deadlineVersions 计期限版本数。首次索赔期限
 * 与金额在行上没有登记格（票 06 Comments；金额归 settlement-accounting）。
 */
export interface ClaimItemRecord {
  /** batch 与 itemId 是客户自己的批次号与项标识（外部标识），单据号不取代它们。 */
  batch: string;
  itemId: string;
  /** 索赔单据号（ADR-0355）；没有号时缺席，documentNumberAbsence 说为什么。 */
  documentNumber?: string;
  documentNumberAbsence?: string;
  customer: string;
  applicant?: string;
  contract: string;
  target: string;
  kind: string;
  submittedAt: string;
  revision: number;
  /** 走到哪一步（domain.ClaimStage 的封闭词），由资格、责任两判与补充期限按此刻算出。 */
  stage: string;
  /** 当前责任结论的版本；还没有结论时缺席。 */
  conclusionVersion?: number;
  screen?: string;
  screenBasis?: string;
  missingMaterials?: string;
  supplementScope?: string;
  supplementNotice?: string;
  supplementDeadline?: string;
  deadlineVersions: number;
  conclusion?: string;
  concludedAt?: string;
  reviewBy?: string;
  priorConclusion?: string;
  /** 已核定的赔付合计（最小币单位）；还没核定过时缺席，核定为不赔是 0。改定的以最近一次为准。 */
  compensation?: { currency: string; amountMinor: string };
  withdrawn: boolean;
  withdrawnAt?: string;
}

/** 还没赶上的期限里最早的那一个：kind 是哪一步（通知或正式索赔），at 是那一天结束的时刻。 */
export interface RecoveryDueRecord {
  kind: string;
  at: string;
}

/**
 * 追偿册上的一行；期限、提出与答复的经过在 recovery-api.ts 的全貌里。agreement 与 grounds 只有一个在场：凭哪一版供应商协议追，或凭别的什么
 * 依据。amount 缺席即应追偿多少还没核定；acceptedMinor 缺席即对方还没认可（或最近一次是拒赔），币种同 amount。
 */
export interface RecoveryMatterRecord {
  matterId: string;
  parcel: string;
  kind: string;
  counterparty: string;
  agreement?: string;
  grounds?: string;
  legalEntity: string;
  caseId?: string;
  caseDocumentNumber?: string;
  claimBatch?: string;
  claimItem?: string;
  claimDocumentNumber?: string;
  openedBy: string;
  openedAt: string;
  /** 走到哪一步，词见 recovery-stages.ts。 */
  stage: string;
  /** 从何时起停在这一步。 */
  stageSince: string;
  nextDeadline?: RecoveryDueRecord;
  amount?: { currency: string; totalMinor: string };
  acceptedMinor?: string;
  collectedMinor: string;
}

export type ClaimsRecoveryListResponseBody =
  | { outcome: 'CUSTOMER_NOTIFICATIONS_LISTED'; notifications: CustomerNotificationRecord[]; page: CataloguePage }
  | { outcome: 'CLAIM_ITEMS_LISTED'; items: ClaimItemRecord[]; page: CataloguePage; facets?: CatalogueFacets }
  | { outcome: 'RECOVERY_MATTERS_LISTED'; matters: RecoveryMatterRecord[]; page: CataloguePage; facets?: CatalogueFacets };

interface ClaimsBodyByRegistry {
  'customer-notification': Extract<
    ClaimsRecoveryListResponseBody,
    { outcome: 'CUSTOMER_NOTIFICATIONS_LISTED' }
  >;
  'claim-item': Extract<ClaimsRecoveryListResponseBody, { outcome: 'CLAIM_ITEMS_LISTED' }>;
  'recovery-matter': Extract<
    ClaimsRecoveryListResponseBody,
    { outcome: 'RECOVERY_MATTERS_LISTED' }
  >;
}

/** 理赔追偿查阅一问的条件，registry 的身份同 ExceptionTriageConditions。 */
export type ClaimsRecoveryConditions<Registry extends ClaimsRecoveryRegistry> = CatalogueConditions & {
  readonly selectors: { readonly registry: Registry };
};

export function claimsRecoveryConditions<Registry extends ClaimsRecoveryRegistry>(
  registry: Registry,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): ClaimsRecoveryConditions<Registry> {
  return { ...conditions, selectors: { registry } };
}

/**
 * 返回类型按条件里的 registry 收窄，同 listExceptionTriageRecords。收哪些键见 ports.CustomerNotificationPages、ClaimItemPages
 * 与 RecoveryMatterPages。
 */
export function listClaimsRecoveryRecords<Registry extends ClaimsRecoveryRegistry>(
  conditions: ClaimsRecoveryConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<ClaimsBodyByRegistry[Registry]>> {
  return exchangeMasterData<ClaimsBodyByRegistry[Registry]>(
    catalogueRequestPath('/claims-recovery-records', conditions, after),
  );
}
