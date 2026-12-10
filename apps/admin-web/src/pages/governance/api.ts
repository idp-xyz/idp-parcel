// 治理登记册五册的 fetch 出口（GET /governance-registers?register=…，票
// admin-skeleton-closure-batch/02；接管册 ADR-0155）。形状以
// internal/pilotgovernance/adapters/http 传输层为准，此处只做镜像不虚构。
//
// 治理无租户维是设计不是缺列（ADR-0083）：请求上本来就不带租户，端点的准入形是
// 产品实例级注入（隔离读开关启用时由装配侧配置），前端与其他目录页共用同一套
// exchangeMasterData，不为治理另起第二种传输。恢复决定的盘点 jsonb 属详情读法，
// 端点不透出，这里也不虚构。
//
// 读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/12）：register 是册子选择器，由各册的读口函数带上；翻页走游标，
// 答复带 page。各册点名的可排维与 q 覆盖的列以读口的声明为准（internal/pilotgovernance/ports 的 catalogue_pages.go），
// 这里不抄一份。

import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';

export type { ApiResult } from '../catalogue-api';

/** 治理登记册一问的条件；register 不在其中，由读口函数加上。 */
export type GovernanceRegisterConditions = Omit<CatalogueConditions, 'selectors'>;

type GovernanceRegister = 'authority-interval' | 'suspension' | 'resumption' | 'takeover' | 'stage-review';

function registerPath(register: GovernanceRegister, conditions: GovernanceRegisterConditions, after: string | null): string {
  return catalogueRequestPath('/governance-registers', { ...conditions, selectors: { register } }, after);
}

/** 生产权威区间一行。toAt 缺席即开放区间（当前权威），不编造「无限远」时刻。 */
export interface AuthorityIntervalRecord {
  objectScope: string;
  capability: string;
  factKind: string;
  authority: string;
  fromAt: string;
  toAt?: string;
  insertedAt: string;
}

export interface AuthorityIntervalListResponseBody {
  outcome: 'AUTHORITY_INTERVALS_LISTED';
  intervals: AuthorityIntervalRecord[];
  page: CataloguePage;
}

/** 暂停决定一行。字段全部是脱敏引用与原词（登记 CLI 纪律保证）。 */
export interface SuspensionRecord {
  suspensionId: string;
  triggerSource: string;
  basis: string;
  evidence: string;
  scope: string;
  executedBy: string;
  occurredAt: string;
  effectiveAt: string;
  inTransitNote: string;
}

export interface SuspensionListResponseBody {
  outcome: 'SUSPENSIONS_LISTED';
  suspensions: SuspensionRecord[];
  page: CataloguePage;
}

/** 恢复决定一行。suspensionId 指回被恢复的暂停；盘点内容住 jsonb，不在列面。 */
export interface ResumptionRecord {
  suspensionId: string;
  releaseEvidence: string;
  consistencyCheck: string;
  inventoryTakenAt: string;
  decidedBy: string;
  decidedAt: string;
  effectiveAt: string;
}

export interface ResumptionListResponseBody {
  outcome: 'RESUMPTIONS_LISTED';
  resumptions: ResumptionRecord[];
  page: CataloguePage;
}

/** 游标缺即第一页；不带条件即该册的缺省序第一页。 */
export function listAuthorityIntervals(
  conditions: GovernanceRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<AuthorityIntervalListResponseBody>> {
  return exchangeMasterData<AuthorityIntervalListResponseBody>(registerPath('authority-interval', conditions, after));
}

export function listSuspensions(
  conditions: GovernanceRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<SuspensionListResponseBody>> {
  return exchangeMasterData<SuspensionListResponseBody>(registerPath('suspension', conditions, after));
}

export function listResumptions(
  conditions: GovernanceRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<ResumptionListResponseBody>> {
  return exchangeMasterData<ResumptionListResponseBody>(registerPath('resumption', conditions, after));
}

/** 对象级接管一行。盘点 jsonb 不在列面，只留盘点时刻。toAt 缺席即开放区间。 */
export interface TakeoverRecord {
  objectScope: string;
  capability: string;
  factKind: string;
  authority: string;
  fromAt: string;
  toAt?: string;
  stopEvidence: string;
  acceptedFacts: string;
  pendingExternals: string;
  actualControl: string;
  responsibilities: string;
  nextAction: string;
  inventoryTakenAt: string;
  effectiveAt: string;
}

export interface TakeoverListResponseBody {
  outcome: 'TAKEOVERS_LISTED';
  takeovers: TakeoverRecord[];
  page: CataloguePage;
}

export function listTakeovers(
  conditions: GovernanceRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<TakeoverListResponseBody>> {
  return exchangeMasterData<TakeoverListResponseBody>(registerPath('takeover', conditions, after));
}

/** 随 Go 保留的一件偏差，六件照登。 */
export interface StageReviewDeviation {
  scope: string;
  control: string;
  owner: string;
  closeBy: string;
  residualRisk: string;
  acceptanceRef: string;
}

/**
 * 阶段评审决定一行，带上评审固定的那一组候选版本（范围版本、参数快照、规则版本引用）。disposition 只随 No-Go 在场；
 * deviations 恒在场，No-Go 时是空数组。
 */
export interface StageReviewRecord {
  objective: string;
  candidateSetId: string;
  stage: string;
  scope: string;
  parameters: string;
  rules: string;
  evidencePack: string;
  verdict: string;
  disposition?: string;
  deviations: StageReviewDeviation[];
  decidedBy: string;
  decidedAt: string;
  effectiveAt: string;
}

export interface StageReviewListResponseBody {
  outcome: 'STAGE_REVIEWS_LISTED';
  reviews: StageReviewRecord[];
  page: CataloguePage;
}

export function listStageReviews(
  conditions: GovernanceRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<StageReviewListResponseBody>> {
  return exchangeMasterData<StageReviewListResponseBody>(registerPath('stage-review', conditions, after));
}

/**
 * 准入现状的一对（GET /admission-coverage）：族、能力、事实类型与此刻的现状。objectScope 只在对照生效（ADMITTED、NOT_COVERED）
 * 时在场。形状以 internal/accessidentity/adapters/http 的 query_admission_coverage.go 为准。
 */
export interface AdmissionStandingRecord {
  family: string;
  capability: string;
  factKind: string;
  standing: string;
  objectScope?: string;
}

/** configured 为假：本产品在治理登记册里的身份没配，一切生产写入都不放行，requirements 是空数组、at 缺席。 */
export interface AdmissionCoverageResponseBody {
  outcome: 'ADMISSION_COVERAGE_ANSWERED';
  configured: boolean;
  at?: string;
  requirements: AdmissionStandingRecord[];
}

/** 本会话所在公司此刻每一对有写口问的准入要求放没放行。租户取自会话，请求上不带。 */
export function readAdmissionCoverage(): Promise<ApiResult<AdmissionCoverageResponseBody>> {
  return exchangeMasterData<AdmissionCoverageResponseBody>('/admission-coverage');
}

/** 现状页头的「最近阶段决定」：阶段决定册缺省序（决定时间倒序）的第一页，取头一行；与登记记录签里那一册的翻页互不牵连。 */
export function readLatestStageReviews(): Promise<ApiResult<StageReviewListResponseBody>> {
  return listStageReviews({ pageSize: 20 });
}

/** 现状页头的「暂停」：名下还没有恢复决定的暂停。生效没生效按时点现算，在页上比生效时间。 */
export function readUnresumedSuspensions(): Promise<ApiResult<SuspensionListResponseBody>> {
  return listSuspensions({ filters: { resumed: ['false'] }, pageSize: 50 });
}
