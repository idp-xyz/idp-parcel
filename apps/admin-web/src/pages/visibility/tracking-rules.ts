// 「追踪规则」页的算法：动态归成哪个物流状态、异常怎么处理。两本册都是整版登的，页上改一格，登的时候照最近一版拼整版。
// 纯函数，node:test 直接跑。
import { labelFor, scopeLabels } from '../../vocabulary/status';
import type { TreePlace } from '../party/WorkspaceTree';
import type { MilestoneMappingCatalogueRecord, TriageRuleCatalogueRecord } from './catalogue-api';
import { coreFacts, customsReleaseFact } from './core-facts';
import { sourceContextLabels } from './presentation';
import type { Edits, Held } from './rule-draft';
import { withEdits } from './rule-draft';

// ── 动态 → 物流状态 ──
export interface Fact {
  source: string;
  kind: string;
}
/**
 * 各环节真会报上来的动态，按货走的先后排。写成别的词也登得进，但永远对不上一条动态，所以只列真有的。`usual` 是同行常见的归法，只拿来
 * 替人先填上，登不登由人定；没写的几种货没往前走，通常不给客户看。
 */
export const knownFacts: readonly (Fact & { words: string; usual?: string })[] = [
  { source: 'NETWORK_ROUTING', kind: 'initial-route-formed', words: '定好了路线' },
  { source: 'NETWORK_ROUTING', kind: 'initial-route-no-current-route', words: '没有路线可走' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'offsite-pickup', words: '上门揽到货', usual: 'PICKED_UP' },
  { source: 'NODE_OPERATIONS', kind: 'node-intake', words: '网点收到货', usual: 'PICKED_UP' },
  { source: 'WAREHOUSE_FULFILLMENT', kind: 'warehouse-outbound-confirmed', words: '仓库出库' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'movement-departure', words: '运输出发', usual: 'DEPARTED' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'movement-in-transit', words: '运输途中报位置', usual: 'IN_TRANSIT' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'movement-arrival', words: '运输到达', usual: 'ARRIVED' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'handover-handed-over', words: '货交给了下一方', usual: 'IN_TRANSIT' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'handover-pending-confirmation', words: '交接等对方确认' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'handover-refused', words: '对方不肯接货' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'external-carrier-tracking', words: '承运商回传的轨迹', usual: 'IN_TRANSIT' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'customs-case-established', words: '立了清关单' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'declaration-submission-formed', words: '申报交给了海关', usual: 'CUSTOMS_SUBMITTED' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'external-result-regulatory-receipt', words: '海关收到申报' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'external-result-business-acceptance', words: '海关受理申报' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'external-result-process-decision', words: '海关要查验、补资料', usual: 'CUSTOMS_HOLD' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'external-result-assessed-duty', words: '海关核了税' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'external-result-release-full', words: '海关全部放行', usual: 'CUSTOMS_CLEARED' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'external-result-release-partial', words: '海关放行了一部分', usual: 'CUSTOMS_HOLD' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'external-result-release-conditional', words: '海关附条件放行', usual: 'CUSTOMS_CLEARED' },
  { source: 'CUSTOMS_COMPLIANCE', kind: 'external-result-disposition-decision', words: '海关扣留、没收或退运', usual: 'EXCEPTION' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'exception-journey-alternate', words: '改派', usual: 'IN_TRANSIT' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'exception-journey-return', words: '退运', usual: 'EXCEPTION' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'effective-delivery', words: '签收', usual: 'DELIVERED' },
  { source: 'TRANSPORT_FULFILLMENT', kind: 'effective-delivery-revoked', words: '签收被撤销' },
  { source: 'PARCEL_SHIPMENT', kind: 'final-outcome-adopted', words: '运单完结' },
  { source: 'PARCEL_SHIPMENT', kind: 'final-outcome-not-adopted', words: '完结没有认下来' },
  { source: 'PARCEL_SHIPMENT', kind: 'final-outcome-revoked', words: '完结被撤销' },
];
/** 客户一路看得到的物流状态，按先后排。 */
export const statuses = ['PICKED_UP', 'DEPARTED', 'IN_TRANSIT', 'ARRIVED', 'CUSTOMS_SUBMITTED', 'CUSTOMS_HOLD', 'CUSTOMS_CLEARED', 'CUSTOMS_MOVEMENT', 'OUT_FOR_DELIVERY', 'DELIVERY_FAILED', 'DELIVERED', 'EXCEPTION'] as const;

export const factKey = ({ source, kind }: Fact) => `${source}:${kind}`;
export function factOf(key: string): Fact {
  const at = key.indexOf(':');
  return { source: key.slice(0, at), kind: key.slice(at + 1) };
}
const factWordsByKey = new Map(knownFacts.map((fact) => [factKey(fact), fact.words]));
/** 发生了什么。和状态的叫法分开写：「签收」归成「已签收」，两边都写「已签收」就看不出谁归成谁。 */
export const factWords = (key: string) => factWordsByKey.get(key) ?? labelFor(factOf(key).kind);
export const sourceWords = (key: string) => sourceContextLabels[factOf(key).source] ?? factOf(key).source;

export const mappingOf = (record: MilestoneMappingCatalogueRecord | null): Map<string, string> => new Map((record?.entries ?? []).map((entry) => [factKey({ source: entry.source, kind: entry.factKind }), entry.milestone]));
export const mappingEntries = (mapping: Held<string>) =>
  [...mapping].map(([key, milestone]) => {
    const { source, kind } = factOf(key);
    return { source, factKind: kind, milestone };
  });

/** 该归类而没归的那几样；`customs` 是有没有要清关的。 */
export const unsorted = (mapping: Held<string>, customs: boolean) => [...coreFacts, ...(customs ? [customsReleaseFact] : [])].map(({ source, factKind }) => factKey({ source, kind: factKind })).filter((key) => !mapping.has(key));

/** 还没归类的动态。 */
export const looseOf = (mapping: Held<string>) => knownFacts.map(factKey).filter((key) => !mapping.has(key));

/** 还没归类的照常见的归上；已经归好的、刚说过不归类的（`touched`）都不动。 */
export const usualPlaces = (mapping: Held<string>, touched: ReadonlyMap<string, unknown>) => knownFacts.flatMap((fact): [string, string][] => (fact.usual && !mapping.has(factKey(fact)) && !touched.has(factKey(fact)) ? [[factKey(fact), fact.usual]] : []));

export type StatusRow = TreePlace &
  (
    | { kind: 'status'; /** 空的是没归类。 */ status: string; count: number }
    | { kind: 'fact'; fact: string; status: string; /** 改过的：原来归在哪儿，空的是没归类。 */ was?: string; needed: boolean }
  );
export const statusKey = (status: string) => `status ${status}`;
export const factRowKey = (fact: string) => `fact ${fact}`;

/** 一个状态一组，底下是归到它的动态。`turned` 里是和平时相反的几组：平时有东西的展开，没归类又没有急着归的收着。 */
export function statusRows(
  held: Held<string>,
  edits: Edits<string>,
  { phrase, task, customs }: { phrase: string; task: string; customs: boolean },
  turned: ReadonlySet<string>,
): StatusRow[] {
  const now = withEdits(held, edits);
  const needed = new Set(unsorted(now, customs));
  // 刚归好的那一样还留在眼前，不然点一下它就不见了，看不出归到了哪儿。
  const wanted = (key: string) => !task || needed.has(key) || (edits.has(key) && !held.has(key));
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = [...new Set([...knownFacts.map(factKey), ...now.keys()])];
  const groups = [...new Set<string>([...statuses, ...now.values()])];
  const ordered = needed.size ? ['', ...groups] : [...groups, ''];
  const shown = ordered.flatMap((status) => {
    const own = all.filter((key) => (now.get(key) ?? '') === status);
    const title = status ? `${labelFor(status)}\n${status}` : '没归类';
    const facts = own.filter((key) => wanted(key) && words.every((w) => `${title}\n${factWords(key)}\n${labelFor(factOf(key).kind)}\n${sourceWords(key)}\n${key}`.toLowerCase().includes(w)));
    if ((words.length || task) && !facts.length && !(words.length && !task && words.every((w) => title.toLowerCase().includes(w)))) return [];
    return [{ status, count: own.length, facts }];
  });
  const filtering = words.length > 0 || !!task;
  return shown.flatMap(({ status, count, facts }, i): StatusRow[] => {
    const key = statusKey(status);
    const usual = filtering || status !== '' || needed.size > 0;
    const open = facts.length ? usual !== turned.has(key) : undefined;
    const head: StatusRow = { kind: 'status', key, status, count, level: 0, position: i + 1, siblings: shown.length, last: i === shown.length - 1, guides: [], open };
    if (!open) return [head];
    return [
      head,
      ...facts.map((fact, j): StatusRow => ({
        kind: 'fact',
        key: factRowKey(fact),
        fact,
        status,
        ...(edits.has(fact) && (held.get(fact) ?? '') !== status ? { was: held.get(fact) ?? '' } : {}),
        needed: needed.has(fact),
        level: 1,
        position: j + 1,
        siblings: facts.length,
        last: j === facts.length - 1,
        guides: [],
      })),
    ];
  });
}

// ── 异常怎么处理 ──
export interface Handling {
  outcome: string;
  /** 只有自动立案才写：案件一立就得有人管。 */
  team?: string;
}
export const outcomes = ['AUTO_ESTABLISH', 'ATTACH_TO_EXISTING', 'MANUAL_REVIEW', 'NO_CASE'] as const;
export const outcomeWords: Readonly<Record<string, string>> = { AUTO_ESTABLISH: '自动立案', ATTACH_TO_EXISTING: '并入已有案件', MANUAL_REVIEW: '人工看', NO_CASE: '不立案' };
export const signals = Object.keys(scopeLabels('exception-signal'));
export const confidences = Object.keys(scopeLabels('signal-confidence'));
export const signalWords = (signal: string) => scopeLabels('exception-signal')[signal] ?? signal;
export const confidenceWords = (confidence: string) => scopeLabels('signal-confidence')[confidence] ?? confidence;
/** 这种异常要摆出来的几种把握：常用的四种，再加册上写过的别的。 */
export const confidencesOf = (triage: Held<Handling>, signal: string): string[] => [...new Set([...confidences, ...[...triage.keys()].map(handlingParts).flatMap(([own, confidence]) => (own === signal ? [confidence] : []))])];
/** 系统自己发现就会报的两种，各有一本册定要不要报；别的靠人登记。 */
export const selfReported = { SOURCE_FACT_CONFLICT: 'CONFLICT_SIGNAL_RULE', DEPARTURE_GATE_BLOCKED: 'DEPARTURE_GATE_SIGNAL_RULE' } as const;
export type SelfReported = keyof typeof selfReported;
export const isSelfReported = (signal: string): signal is SelfReported => signal in selfReported;

export const handlingKey = (signal: string, confidence: string) => `${signal}:${confidence}`;
export const handlingParts = (key: string): [string, string] => {
  const at = key.lastIndexOf(':');
  return [key.slice(0, at), key.slice(at + 1)];
};
export const sameHandling = (one: Handling, other: Handling) => one.outcome === other.outcome && (one.team ?? '') === (other.team ?? '');
export const triageOf = (record: TriageRuleCatalogueRecord | null): Map<string, Handling> =>
  new Map((record?.entries ?? []).map((entry) => [handlingKey(entry.signalKind, entry.confidence), { outcome: entry.outcome, ...(entry.team ? { team: entry.team } : {}) }]));
export const triageEntries = (triage: Held<Handling>) =>
  [...triage].map(([key, { outcome, team }]) => {
    const [kind, confidence] = handlingParts(key);
    return { kind, confidence, outcome, ...(outcome === 'AUTO_ESTABLISH' && team ? { team } : {}) };
  });
export const handlingWords = (handling: Handling | undefined, teamKnown = true) =>
  !handling ? '没定' : handling.outcome === 'AUTO_ESTABLISH' ? `自动立案，${handling.team ? `交给 ${handling.team}` : teamKnown ? '还没写交给谁' : '交给谁没读到'}` : (outcomeWords[handling.outcome] ?? handling.outcome);
/** 立案交给过的几个团队，用得多的在前。 */
export function teamsOf(triage: Held<Handling>): string[] {
  const times = new Map<string, number>();
  for (const { team } of triage.values()) if (team) times.set(team, (times.get(team) ?? 0) + 1);
  return [...times].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([team]) => team);
}
/** 自动立案而没写交给谁的：登不上。 */
export const teamless = (triage: Held<Handling>) => [...triage].filter(([, handling]) => handling.outcome === 'AUTO_ESTABLISH' && !handling.team).map(([key]) => key);

export type SignalRow = TreePlace & { signal: string };
export const signalKey = (signal: string) => `signal ${signal}`;
export function signalRows(triage: Held<Handling>, phrase: string): SignalRow[] {
  const all = [...new Set([...signals, ...[...triage.keys()].map((key) => handlingParts(key)[0])])];
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter((signal) => {
    const text = `${signalWords(signal)}\n${signal}\n${confidences.map((c) => handlingWords(triage.get(handlingKey(signal, c)))).join('\n')}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  return shown.map((signal, i) => ({ signal, key: signalKey(signal), level: 0, position: i + 1, siblings: shown.length, last: i === shown.length - 1, guides: [] }));
}
