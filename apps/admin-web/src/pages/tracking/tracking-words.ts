// 物流动态页的用词与判读。纯逻辑，不带 React。
//
// 走到哪了照最近发生的那一步说，不照登进来的先后：事后补录的一条不会把签收顶掉。承运商的原词一律照写，不译、不猜它是什么状态。

import { labelFor } from '../../vocabulary/status';
import type { CatalogueConditions } from '../catalogue-query';
import { parcelsNamed, type Pill } from '../operations/handling-units';
import type { ParcelSearch } from '../shipment-request/parcel-numbers';
import type { ProjectionEntryRecord, TrackingProjectionRecord } from '../visibility/api';
import { etaSourceLabels, type ETAPredictionRecord } from '../visibility/eta-predictions';
import { timelineOf } from '../visibility/tracking-list';
import type { TrackingTask } from './tracking-address';
import { traceConditions, type CarrierTraceRecord, type SourceEndpointRecord, type TimeRuleRecord, type TrackingSourceRecord } from './tracking-registers';

// ── 包裹走到哪了 ──

export const carrierKind = 'external-carrier-tracking';
/** 这一步叫什么。承运商报来的那一种只说「承运商轨迹」看不出是哪一步，归上了物流状态的就用那个词。 */
export const stepCode = ({ kind, milestone }: Pick<ProjectionEntryRecord, 'kind' | 'milestone'>): string => (kind === carrierKind && milestone ? milestone : kind);
/** 物流状态和这一步的叫法不一样时才另说。 */
export function statusNote(entry: Pick<ProjectionEntryRecord, 'kind' | 'milestone'>): string {
  return entry.milestone && labelFor(entry.milestone) !== labelFor(stepCode(entry)) ? `物流状态 ${labelFor(entry.milestone)}` : '';
}
export interface LatestStep {
  code: string;
  note: string;
  at: string;
}
const deliveredKind = 'effective-delivery';
const concludedKind = 'final-outcome-adopted';
/** 签收、办完以后还有动静的（补办的清关、晚到的轨迹），最近那一步看不出货已经到了，另说一句。 */
const settledNote: Readonly<Record<string, string>> = { DELIVERED: '早先已经签收', CONCLUDED: '早先已经办完' };
export function latestStep({ entries, lastMovedAt, standing }: Pick<TrackingProjectionRecord, 'entries' | 'lastMovedAt' | 'standing'>): LatestStep | null {
  const steps = timelineOf(entries);
  const [last] = steps;
  if (!last) return null;
  const sorted = steps.find((entry) => entry.milestone);
  const after = last.kind !== deliveredKind && last.kind !== concludedKind ? settledNote[standing] : undefined;
  const note = after ?? (last.milestone ? statusNote(last) : sorted?.milestone ? `物流状态 ${labelFor(sorted.milestone)}` : '还没归上物流状态');
  return { code: stepCode(last), note, at: lastMovedAt ?? last.occurredAt };
}

export const standingKinds = [
  { value: 'MOVING', label: '还在路上' },
  { value: 'DELIVERED', label: '签收了' },
  { value: 'CONCLUDED', label: '办完了' },
] as const;
/** 收件人签收了、运单完结了：预计几时到不用再看。 */
export const arrived = (record: Pick<TrackingProjectionRecord, 'standing'> | undefined) => record?.standing === 'DELIVERED' || record?.standing === 'CONCLUDED';

export const parcelLook = (found: ParcelSearch, { kind, sort }: { kind: string; sort: string }): CatalogueConditions => ({ ...(found.term ? { q: found.term } : {}), sort, filters: { standing: kind ? [kind] : [], parcel: parcelsNamed(found) } });

// ── 承运商轨迹 ──

export const waiting = ({ effectiveBasis }: Pick<CarrierTraceRecord, 'effectiveBasis'>) => effectiveBasis === 'PENDING';
export const startKinds = [
  { value: 'PENDING', label: '等定时间' },
  { value: 'JUDGED_EXPLICITLY', label: '人定的' },
  { value: 'JUDGED_BY_RULE', label: '照规则定的' },
] as const;
export const waitingPill: Pill = { label: '等定时间', tone: 'warn' };
/** 从何时起算是谁定的。 */
export const startWord = ({ effectiveBasis, effectiveRuleVersion }: Pick<CarrierTraceRecord, 'effectiveBasis' | 'effectiveRuleVersion'>): string =>
  effectiveBasis === 'JUDGED_BY_RULE' ? `照规则 ${effectiveRuleVersion ?? ''}`.trim() : (startKinds.find(({ value }) => value === effectiveBasis)?.label ?? effectiveBasis);
/** 哪一家报的：单号是哪家承运商签的，说不出来就照来源的编码。 */
export const reporterOf = ({ assigner, source }: Pick<CarrierTraceRecord, 'assigner' | 'source'>, who: (id: string) => string): string => (assigner ? who(assigner) : source);

export function traceLook(found: ParcelSearch, { task, kind, source, sort }: { task: TrackingTask | ''; kind: string; source: string; sort: string }): CatalogueConditions {
  const filters = { effectiveBasis: !task && kind ? [kind] : [], object: parcelsNamed(found) };
  return traceConditions(task ? 'pending' : 'current', { ...(found.term ? { q: found.term } : {}), sort, filters }, source);
}
/** 人工录入的那一条自己的事件号；系统替它加的前缀去掉，更正时原样送回去。承运商接口报来的没有，更正不了。 */
export function ownEventOf({ manualEntry, sourceEvent, credential }: Pick<CarrierTraceRecord, 'manualEntry' | 'sourceEvent' | 'credential'>): string {
  if (!manualEntry || !sourceEvent) return '';
  const prefix = `TRKMANUAL/${credential}/`;
  return sourceEvent.startsWith(prefix) ? sourceEvent.slice(prefix.length) : sourceEvent;
}
/** 一条动态对得上哪一条承运商轨迹，好照写承运商的原词。 */
export const traceOf = ({ kind, fact }: Pick<ProjectionEntryRecord, 'kind' | 'fact'>, traces: readonly CarrierTraceRecord[]): CarrierTraceRecord | undefined =>
  kind === carrierKind ? traces.find((trace) => `${carrierKind}/${trace.fact}` === fact) : undefined;

// ── 预计到达 ──

export const etaSources = Object.entries(etaSourceLabels).map(([value, label]) => ({ value, label }));
export const etaSourceWord = (source: string) => etaSourceLabels[source] ?? source;
/** 一件包裹登了几条的，先说预计几时签收，再说最近登的。 */
export function mainEta(records: readonly ETAPredictionRecord[]): ETAPredictionRecord | undefined {
  return [...records].sort((a, b) => Number(b.milestone === 'DELIVERED') - Number(a.milestone === 'DELIVERED') || Date.parse(b.predictedAt) - Date.parse(a.predictedAt))[0];
}
export type EtaStanding = 'reached' | 'over' | 'late' | 'ahead';
/** 那一步已经到了、没走到那一步就办完了（退回、灭失），过了最晚的时间还没到，或者还早。 */
export function etaStanding({ milestone, rangeTo }: Pick<ETAPredictionRecord, 'milestone' | 'rangeTo'>, record: Pick<TrackingProjectionRecord, 'entries' | 'standing'> | undefined, now: number): EtaStanding {
  if (record?.entries.some((entry) => entry.milestone === milestone || entry.kind === deliveredKind)) return 'reached';
  if (record?.standing === 'CONCLUDED') return 'over';
  return Date.parse(rangeTo) < now ? 'late' : 'ahead';
}
export const etaPill: Readonly<Record<EtaStanding, Pill>> = {
  reached: { label: '到了', tone: 'good' },
  over: { label: '没到就办完了', tone: 'muted' },
  late: { label: '过了没到', tone: 'warn' },
  ahead: { label: '还没到时候', tone: 'muted' },
};

// ── 轨迹来源 ──

export const meanings = [
  { value: 'EVENT_OCCURRENCE', label: '事情发生的时间' },
  { value: 'SOURCE_PROCESSING', label: '它系统处理的时间' },
] as const;
export const anchors = [
  { value: 'OCCURRED_AT', label: '照它给的时间' },
  { value: 'RECEIVED_AT', label: '照我们收到的时间' },
] as const;
const wordOf = (options: readonly { value: string; label: string }[], value: string) => options.find((option) => option.value === value)?.label ?? value;
/** 把秒数说成人读的话；除不尽整天、整小时、整分钟的照秒说。 */
export function secondsInWords(seconds: number): string {
  for (const [unit, size] of [
    ['天', 86400],
    ['小时', 3600],
    ['分钟', 60],
  ] as const)
    if (seconds > 0 && seconds % size === 0) return `${seconds / size} ${unit}`;
  return `${seconds} 秒`;
}
export function ruleText({ anchor, offsetSeconds }: Pick<TimeRuleRecord, 'anchor' | 'offsetSeconds'>): string {
  const moved = offsetSeconds ? `，再往${offsetSeconds > 0 ? '后' : '前'}挪 ${secondsInWords(Math.abs(offsetSeconds))}` : '';
  return `${wordOf(anchors, anchor)}${moved}`;
}
export const meaningText = ({ sourceTimeMeaning }: Pick<TimeRuleRecord, 'sourceTimeMeaning'>) => wordOf(meanings, sourceTimeMeaning);
export const connectorText = ({ kind, pullIntervalSeconds }: Pick<SourceEndpointRecord, 'kind' | 'pullIntervalSeconds'>) => `系统每 ${secondsInWords(pullIntervalSeconds)}去 ${kind} 问一次`;

/** 来源没有几家，一次读全，检索在屏上筛。 */
export function sourcesFor(sources: readonly TrackingSourceRecord[], keyword: string, who: (id: string) => string): TrackingSourceRecord[] {
  const words = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return sources.filter(({ source, rule, endpoint }) => {
    const text = [source, rule?.version, endpoint?.kind, endpoint?.assigner, endpoint ? who(endpoint.assigner) : ''].join('\n').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
