// 物流动态页读写的几个口，运输履约那一半：承运商轨迹、定从何时起算、手工录入，和各家轨迹来源的规则与连接器。追踪投影与预计到达的
// 口在 visibility/api.ts 与 visibility/eta-predictions.ts。

import type { ManualEntryRecord } from '../../vocabulary/provenance';
import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';

/** 一条承运商轨迹的当前版。`status` 是承运商的原词，不译；`effectiveAt` 缺席就是还没人定从何时起算，别的时间都不能顶上。 */
export interface CarrierTraceRecord {
  fact: string;
  version: string;
  source: string;
  credential: string;
  /** 承运商单号是谁签的；单号后来不在登记册上了的没有。 */
  assigner?: string;
  object: string;
  sourceEvent?: string;
  status: string;
  occurredAt: string;
  receivedAt: string;
  effectiveBasis: string;
  effectiveAt?: string;
  effectiveRule?: string;
  effectiveRuleVersion?: string;
  supersedes?: string;
  origin: string;
  recordedAt: string;
  /** 只在这条轨迹是人工录入的时在场。 */
  manualEntry?: ManualEntryRecord;
}
export interface CarrierTracesBody {
  outcome: string;
  facts: CarrierTraceRecord[];
  page: CataloguePage;
}
/** 等定时间的那几条，还是全部当前的；`source` 不给就是各家都列。 */
export function traceConditions(view: 'pending' | 'current', conditions: Omit<CatalogueConditions, 'selectors'> = {}, source = ''): CatalogueConditions {
  return { ...conditions, selectors: { view, ...(source ? { source } : {}) } };
}
export const listCarrierTraces = (conditions: CatalogueConditions, after: string | null = null): Promise<ApiResult<CarrierTracesBody>> =>
  exchangeMasterData<CarrierTracesBody>(catalogueRequestPath('/transport-fulfillment-external-tracking-facts', conditions, after));

export interface WaitingSourcesBody {
  outcome: 'PENDING_EFFECTIVE_TIME_SOURCES_LISTED';
  sources: { source: string; pending: number; oldestReceivedAt: string }[];
}
/** 各家此刻有几条等定时间，等得最久的在前。 */
export const listWaitingSources = (): Promise<ApiResult<WaitingSourcesBody>> => exchangeMasterData<WaitingSourcesBody>('/transport-fulfillment-pending-effective-time-sources');

export interface TimeRulingBody {
  outcome: string;
  undecidedReason?: string;
  continuationReference?: string;
  /** 定上了、还没传到物流动态时在场。 */
  handoffReference?: string;
  effectiveAt?: string;
}
export const ruleTraceTime = (fact: string, effectiveAt: string): Promise<ApiResult<TimeRulingBody>> => postMasterData<TimeRulingBody>('/transport-fulfillment-effective-time-judgments', { fact, effectiveAt });

export interface TraceEntry {
  source: string;
  credential: string;
  status: string;
  /** 承运商没给时间的不送这一格，不拿录入的时间顶替。 */
  occurredAt?: string;
  original: string;
  /** 要更正的那一条当初的事件号。 */
  correctionOf?: string;
}
export interface TraceAnswer {
  index: number;
  outcome: string;
  reason?: string;
  object?: string;
  fact?: string;
}
export interface TraceEntriesBody {
  outcome: string;
  entries?: TraceAnswer[];
}
export const enterTraces = (entries: readonly TraceEntry[]): Promise<ApiResult<TraceEntriesBody>> => postMasterData<TraceEntriesBody>('/transport-fulfillment-external-tracking-manual-entries', { entries });

// ── 轨迹来源 ──

export interface TimeRuleRecord {
  version: string;
  sourceTimeMeaning: string;
  anchor: string;
  offsetSeconds: number;
  recordedAt: string;
}
/** 连接器：系统隔多久替哪一家签出的单号去问。凭据只有变量名，值配在服务器上。 */
export interface SourceEndpointRecord {
  source: string;
  kind: string;
  endpoint: string;
  credentialVar: string;
  timeoutMs: number;
  assigner: string;
  pullIntervalSeconds: number;
  pullWindowSeconds: number;
  maxSubjectsPerBeat: number;
  revision: number;
  registeredAt: string;
}
export interface TrackingSourceRecord {
  source: string;
  rule?: TimeRuleRecord;
  endpoint?: SourceEndpointRecord;
  pending: number;
  oldestPendingAt?: string;
  lastReceivedAt?: string;
}
export interface TrackingSourcesBody {
  outcome: 'TRACKING_SOURCES_LISTED';
  sources: TrackingSourceRecord[];
}
export const listTrackingSources = (): Promise<ApiResult<TrackingSourcesBody>> => exchangeMasterData<TrackingSourcesBody>('/transport-fulfillment-tracking-sources');

export type TimeRuleRequest = Omit<TimeRuleRecord, 'recordedAt'> & { source: string };
export const registerTimeRule = (request: TimeRuleRequest): Promise<ApiResult<{ outcome: string }>> => postMasterData<{ outcome: string }>('/transport-fulfillment-effective-time-rule-registrations', request);

export type SourceEndpointRequest = Omit<SourceEndpointRecord, 'revision' | 'registeredAt'>;
export const registerSourceEndpoint = (request: SourceEndpointRequest): Promise<ApiResult<{ outcome: string; refusal?: string }>> =>
  postMasterData<{ outcome: string; refusal?: string }>('/transport-fulfillment-tracking-source-endpoint-registrations', request);
