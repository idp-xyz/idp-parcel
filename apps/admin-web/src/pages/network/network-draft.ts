// 「网络与网点」各张表单填的东西，和它们拆成哪几步去登。一张表单常要登几册：网点连同它的处理时长，线路连同还没有的运输。
// 册子只增不改，改就是接着登一版；内容没变的那一册不登。
import type { NetworkCatalogFamily, NetworkVersionRecord } from './api';
import { clockText, networkService, nodeName, shownOf, type Halt, type Held, type LineEntry, type NetworkBook, type NodeEntry, type ConnectionEntry, type AreaEntry } from './network-book';
import { snapshotOfRecord } from './registration-forms';

// ── 时长与时刻 ──
export type SpanUnit = 'DAY' | 'HOUR' | 'MINUTE';
export interface Span {
  value: string;
  unit: SpanUnit;
}
export const spanUnits: readonly { value: SpanUnit; label: string; minutes: number }[] = [
  { value: 'MINUTE', label: '分钟', minutes: 1 },
  { value: 'HOUR', label: '小时', minutes: 60 },
  { value: 'DAY', label: '天', minutes: 1440 },
];
export const spanOf = (minutes: number | undefined, unit: SpanUnit): Span => {
  if (minutes === undefined) return { value: '', unit };
  const own = minutes && minutes % 1440 === 0 ? 'DAY' : minutes && minutes % 30 === 0 && minutes >= 60 ? 'HOUR' : minutes ? 'MINUTE' : unit;
  return { value: String(minutes / spanUnits.find((u) => u.value === own)!.minutes), unit: own };
};
/** 没填是 undefined，填得不对是 null。半小时、一天半都收，落不到整分钟的不收。 */
export function spanMinutes({ value, unit }: Span): number | undefined | null {
  const text = value.trim();
  if (!text) return undefined;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text)) return null;
  const minutes = Number(text) * spanUnits.find((u) => u.value === unit)!.minutes;
  return Math.abs(minutes - Math.round(minutes)) < 1e-6 ? Math.round(minutes) : null;
}
/** 「18:00」「9：30」「1930」都收；没填是 undefined，认不出是 null。 */
export function clockMinute(text: string): number | undefined | null {
  if (!text.trim()) return undefined;
  const found = /^([01]?\d|2[0-3])[:：]?([0-5]\d)$/.exec(text.trim());
  return found ? Number(found[1]) * 60 + Number(found[2]) : null;
}
const clockIssue = (text: string) => (clockMinute(text) === null ? '写成 18:00 这样' : '');
const clockOf = (minute: number | undefined) => (minute === undefined ? '' : clockText(minute));

// ── 从何时起用 ──
/** 「马上」送出的那一刻才定时刻；定了时间的是本地墙钟。 */
export interface Start {
  mode: 'now' | 'at';
  at: string;
}
export const startNow: Start = { mode: 'now', at: '' };
/** 换成时刻：认不出是 null。 */
export type ReadWall = (wall: string) => string | null;

/** 新的一版要接在最后那一版后面起用：同一编码同时开着两版，册子不收。 */
export function startIssue(start: Start, versions: readonly Pick<NetworkVersionRecord, 'effectiveFrom' | 'effectiveTo'>[], read: ReadWall, now: number, momentText: (at: string) => string): string {
  const at = start.mode === 'now' ? new Date(now).toISOString() : read(start.at);
  if (!at) return '填从何时起用';
  const last = (ends: readonly (string | undefined)[]) => ends.filter((v): v is string => !!v).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const latest = last(versions.map((v) => v.effectiveFrom));
  if (latest && Date.parse(at) <= Date.parse(latest)) return `已经登好一版从 ${momentText(latest)} 起用，新的要晚于它`;
  // 写明了用到哪天的那一版不会自己让位：早于那天起用就成了两版同时在用。
  const until = last(versions.map((v) => v.effectiveTo));
  if (until && Date.parse(at) < Date.parse(until)) return `上一版写明用到 ${momentText(until)}，新的从那时起用`;
  return '';
}

// ── 一步一步登 ──
export interface RecordStep {
  /** 登的是什么，没登成时拿它说话。 */
  what: string;
  family: NetworkCatalogFamily;
  subject: { code: string; targetKind?: string };
  /** 照哪一版改的；新登的是 0。册上多出别的版本，说明有人刚改过。 */
  base: number;
  /** 不带版本号，也不带起用时刻：送出时才定。 */
  content: Record<string, unknown>;
}
export interface ZoneStep {
  what: string;
  line: string;
  zones: readonly { index: number; zone: string }[];
}
export interface Plan {
  records: RecordStep[];
  zones?: ZoneStep;
}
const present = (content: Record<string, unknown>) => Object.fromEntries(Object.entries(content).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));

/** 两份内容是不是一样：起止、版本号、依据不算内容。 */
export function sameContent(family: NetworkCatalogFamily, row: NetworkVersionRecord, content: Record<string, unknown>): boolean {
  const plain = (snapshot: Record<string, unknown>) => {
    const { version, effective_from, effective_to, basis, ...rest } = snapshot;
    void [version, effective_from, effective_to, basis];
    return JSON.stringify(sorted(present(rest)));
  };
  return plain(snapshotOfRecord(family, row)) === plain(content);
}
const sorted = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)])) : value;

const latestOf = (held: Held | undefined) => held?.versions[0];
/** 变了才登这一步；到了新的一版起用时旧的已经到期，内容没变也要接着登，不然就断在那里。 */
function stepOf(what: string, family: NetworkCatalogFamily, subject: RecordStep['subject'], held: Held | undefined, content: Record<string, unknown>, at: number, force = false): RecordStep[] {
  const latest = latestOf(held);
  const own = present(content);
  const lapsed = !!latest?.effectiveTo && Date.parse(latest.effectiveTo) <= at;
  return !force && !lapsed && latest && sameContent(family, latest, own) ? [] : [{ what, family, subject, base: latest?.version ?? 0, content: own }];
}

// ── 网点 ──
export interface NodeDraft {
  code: string;
  name: string;
  zone: string;
  processing: Span;
  cutoff: string;
  delivers: boolean;
  delivery: Span;
  departure: string;
  start: Start;
}
export function nodeDraftOf(node: NodeEntry | undefined, zone: string): NodeDraft {
  const row = node && latestOf(node);
  const times = latestOf(node?.calendar);
  return {
    code: node?.code ?? '',
    name: row?.displayName ?? '',
    zone: row?.businessTimezone ?? zone,
    processing: spanOf(times?.processingMinutes, 'HOUR'),
    cutoff: clockOf(times?.cutoffLocalMinute),
    delivers: times?.deliveryMinutes !== undefined,
    delivery: spanOf(times?.deliveryMinutes, 'HOUR'),
    departure: clockOf(times?.deliveryDepartureLocalMinute),
    start: startNow,
  };
}
const spanIssue = (span: Span, must: string) => {
  const minutes = spanMinutes(span);
  return minutes === undefined ? must : minutes === null ? '写数字，要能落到整分钟' : '';
};
export type Issues<Key extends string> = Partial<Record<Key, string>>;
const only = <Key extends string>(issues: Record<Key, string>): Issues<Key> => Object.fromEntries(Object.entries(issues).filter(([, v]) => v)) as Issues<Key>;

export const nodeIssues = (draft: NodeDraft) =>
  only({
    name: draft.name.trim() ? '' : '写上叫什么，如「上海枢纽」',
    zone: draft.zone ? '' : '选当地时区，截单和出车都按它算',
    processing: spanIssue(draft.processing, '填货到了多久能发出，没有停留就写 0'),
    cutoff: clockIssue(draft.cutoff),
    delivery: draft.delivers ? spanIssue(draft.delivery, '填从出车到交给收件人要多久') : '',
    departure: draft.delivers ? clockIssue(draft.departure) : '',
  });
/** `at` 是新的一版从何时起用，几张表单都一样。 */
export function nodePlan(draft: NodeDraft, node: NodeEntry | undefined, code: string, at: number): Plan {
  const name = draft.name.trim();
  return {
    records: [
      ...stepOf(`网点「${name}」`, 'node', { code }, node, { code, display_name: name, business_timezone: draft.zone }, at),
      ...stepOf(`「${name}」的处理与派送时间`, 'service-calendar', { code, targetKind: 'NODE' }, node?.calendar, {
        target_kind: 'NODE',
        target_code: code,
        cutoff_local_minute: clockMinute(draft.cutoff) ?? undefined,
        processing_minutes: spanMinutes(draft.processing) ?? undefined,
        ...(draft.delivers ? { delivery_minutes: spanMinutes(draft.delivery) ?? undefined, delivery_departure_local_minute: clockMinute(draft.departure) ?? undefined } : {}),
      }, at),
    ],
  };
}
/** 这张表单送出去过的各版：登的是哪一册哪一个、第几版、写的什么。没等到答复的也记，册上真有了才算是自己的。 */
export type Landed = Map<string, { version: number; content: Record<string, unknown> }[]>;
export const landedKey = ({ family, subject }: Pick<RecordStep, 'family' | 'subject'>) => `${family} ${subject.targetKind ?? ''} ${subject.code}`;
export const isOwn = (landed: Landed, step: Pick<RecordStep, 'family' | 'subject'>, row: NetworkVersionRecord) => (landed.get(landedKey(step)) ?? []).some((mark) => mark.version === row.version && sameContent(step.family, row, mark.content));

/** 这张表单动到的那几册登过的各版：新的起用时刻要晚于它们。自己登到一半已经登上、又没再改的那一版不算，接着登时认得出它。 */
export const versionsIn = (plan: Plan, book: NetworkBook, landed: Landed): NetworkVersionRecord[] =>
  plan.records.flatMap((step) => {
    const { family, subject } = step;
    const held: Held | undefined =
      family === 'service-calendar'
        ? (subject.targetKind === 'NODE' ? book.nodes : book.connections).get(subject.code)?.calendar
        : ({ node: book.nodes, connection: book.connections, line: book.lines, 'service-area': book.areas, 'route-strategy': book.rules } as Partial<Record<NetworkCatalogFamily, ReadonlyMap<string, Held>>>)[family]?.get(subject.code);
    return (held?.versions ?? []).filter((v) => !(isOwn(landed, step, v) && sameContent(family, v, step.content)));
  });

// ── 运输 ──
export interface ConnectionDraft {
  code: string;
  from: string;
  to: string;
  transit: Span;
  start: Start;
}
export const connectionDraftOf = (connection: ConnectionEntry | undefined, pair: { from?: string; to?: string } = {}): ConnectionDraft => ({
  code: connection?.code ?? '',
  from: connection?.from ?? pair.from ?? '',
  to: connection?.to ?? pair.to ?? '',
  transit: spanOf(latestOf(connection?.calendar)?.bufferMinutes, 'HOUR'),
  start: startNow,
});
export const connectionIssues = (draft: ConnectionDraft) =>
  only({
    from: draft.from ? '' : '选从哪个网点出发',
    to: !draft.to ? '选到哪个网点' : draft.to === draft.from ? '两头不能是同一个网点' : '',
    transit: spanIssue(draft.transit, '填从发出到收到要多久'),
  });
const connectionSteps = (book: NetworkBook, code: string, from: string, to: string, transit: Span, at: number, existing?: ConnectionEntry): RecordStep[] => {
  const what = `${nodeName(book, from)} → ${nodeName(book, to)}`;
  return [
    ...stepOf(`运输「${what}」`, 'connection', { code }, existing, { code, from_node: from, to_node: to, business_timezone: (existing && latestOf(existing)?.businessTimezone) || book.nodes.get(from)?.zone }, at),
    ...stepOf(`「${what}」路上多久`, 'service-calendar', { code, targetKind: 'CONNECTION' }, existing?.calendar, { target_kind: 'CONNECTION', target_code: code, buffer_minutes: spanMinutes(transit) ?? undefined }, at),
  ];
};
export const connectionPlan = (draft: ConnectionDraft, connection: ConnectionEntry | undefined, code: string, book: NetworkBook, at: number): Plan => ({ records: connectionSteps(book, code, draft.from, draft.to, draft.transit, at, connection) });

// ── 线路 ──
export interface LegDraft {
  /** 走哪一条现成的运输；`new` 是另登一条。 */
  connection: string;
  transit: Span;
  /** `种类|引用`；空串是还没挂。 */
  cost: string;
  zone: string;
}
export interface LineDraft {
  code: string;
  scopes: string[];
  /** 按先后排的网点。 */
  stops: string[];
  /** 键是「从>到」：换先后时，两头没变的那一段填过的还在。 */
  legs: Record<string, LegDraft>;
  /** 末端派送那一段。 */
  last: { cost: string; zone: string };
  start: Start;
}
export const legKey = (from: string, to: string) => `${from}>${to}`;
export const costOf = (cost: { kind: string; reference: string } | undefined) => (cost ? `${cost.kind}|${cost.reference}` : '');
const costParts = (cost: string) => {
  const cut = cost.indexOf('|');
  return { kind: cost.slice(0, cut), reference: cost.slice(cut + 1) };
};
export const pairsOf = (stops: readonly string[]) => stops.slice(1).map((to, i) => ({ index: i, from: stops[i], to, key: legKey(stops[i], to) }));
/** 两个网点之间现在能走的运输。 */
export const between = (book: NetworkBook, from: string, to: string) => (book.nodes.get(from)?.out ?? []).filter((c) => c.to === to);
export const emptyLeg = (book: NetworkBook, from: string, to: string): LegDraft => {
  const found = between(book, from, to);
  return { connection: found.length ? found[0].code : 'new', transit: spanOf(undefined, 'HOUR'), cost: '', zone: '' };
};
export function lineDraftOf(book: NetworkBook, line: LineEntry | undefined, scope = networkService): LineDraft {
  const row = line && latestOf(line);
  if (!row) return { code: '', scopes: [scope], stops: [], legs: {}, last: { cost: '', zone: '' }, start: startNow };
  const segments = row.segments ?? [];
  const costs = new Map((row.costBases ?? []).map((c) => [c.segmentIndex, costOf(c)]));
  const zones = new Map((row.legPricingZones ?? []).map((z) => [z.segmentIndex, z.zone]));
  const stops: string[] = segments.length ? [] : row.soleNode ? [row.soleNode] : [];
  const legs: Record<string, LegDraft> = {};
  segments.forEach((code, i) => {
    const connection = book.connections.get(code);
    if (!connection) return;
    if (!stops.length) stops.push(connection.from);
    stops.push(connection.to);
    legs[legKey(connection.from, connection.to)] = { connection: code, transit: spanOf(undefined, 'HOUR'), cost: costs.get(i) ?? '', zone: zones.get(i) ?? '' };
  });
  return { code: line.code, scopes: [...(row.applicableScopes ?? [])], stops, legs, last: { cost: costs.get(segments.length) ?? '', zone: zones.get(segments.length) ?? '' }, start: startNow };
}
/** 换了、加了网点以后，每一段都要有一份：两头没变的留着，新的先认现成的运输。 */
export const withLegs = (draft: LineDraft, book: NetworkBook): LineDraft => ({
  ...draft,
  legs: { ...draft.legs, ...Object.fromEntries(pairsOf(draft.stops).filter((p) => !draft.legs[p.key]).map((p) => [p.key, emptyLeg(book, p.from, p.to)])) },
});
/** 这一段的价卡没绑分区表，要写明按哪个区算；绑没绑还没读到时不催。 */
export type NeedsZone = (cost: string) => boolean;
export function lineIssues(draft: LineDraft, needsZone: NeedsZone): { scopes?: string; stops?: string; legs: Record<string, { transit?: string; zone?: string }>; lastZone?: string; count: number } {
  const legs: Record<string, { transit?: string; zone?: string }> = {};
  for (const { key } of pairsOf(draft.stops)) {
    const leg = draft.legs[key];
    const own = only({
      transit: leg.connection === 'new' ? spanIssue(leg.transit, '填从发出到收到要多久') : '',
      zone: leg.cost && needsZone(leg.cost) && !leg.zone.trim() ? '这张价卡没绑分区表，写明按哪个分区算' : '',
    });
    if (Object.keys(own).length) legs[key] = own;
  }
  const scopes = draft.scopes.length ? '' : '至少选一项服务';
  const twice = draft.stops.some((code, i) => i > 0 && code === draft.stops[i - 1]);
  const stops = !draft.stops.length ? '至少加一个网点' : twice ? '相邻两站是同一个网点' : '';
  const lastZone = draft.last.cost && needsZone(draft.last.cost) && !draft.last.zone.trim() ? '这张价卡没绑分区表，写明按哪个分区算' : '';
  return { ...(scopes ? { scopes } : {}), ...(stops ? { stops } : {}), ...(lastZone ? { lastZone } : {}), legs, count: Object.keys(legs).length + [scopes, stops, lastZone].filter(Boolean).length };
}
/** 要另登的那几段运输：先给它们取好编号。 */
export const newLegs = (draft: LineDraft) => [...new Map(pairsOf(draft.stops).filter((p) => draft.legs[p.key].connection === 'new').map((p) => [p.key, p])).values()];
/** 线路用到的一样东西：叫什么、那一刻用不用得着。`from` 是它从何时起用，空的是已经不用了。 */
export interface LatePart {
  name: string;
  from: string;
}
/**
 * 起用那一刻还没起用、或已经不用了的网点、运输和价卡，最晚的在前。线路比它们早起用，服务端接不上那一段，同一项服务的运单会全都定不出
 * 路线；价卡没到日子的，这条线路到那天以前选不上。
 */
export function lateParts(draft: LineDraft, book: NetworkBook, at: number, priceFrom: (cost: string) => LatePart | undefined): LatePart[] {
  if (Number.isNaN(at)) return [];
  const unready = (name: string, held: Held | undefined): LatePart[] => {
    const covers = (v: NetworkVersionRecord) => Date.parse(v.effectiveFrom ?? '') <= at && !(v.effectiveTo && Date.parse(v.effectiveTo) <= at);
    if (!held || held.versions.some(covers)) return [];
    const later = held.versions.map((v) => v.effectiveFrom ?? '').filter((from) => Date.parse(from) > at).sort((a, b) => Date.parse(a) - Date.parse(b));
    return [{ name, from: later[0] ?? '' }];
  };
  const pairs = pairsOf(draft.stops);
  const costs = [...pairs.map((p) => draft.legs[p.key].cost), draft.last.cost].filter(Boolean);
  const found = [
    ...draft.stops.flatMap((code) => unready(`「${nodeName(book, code)}」`, book.nodes.get(code))),
    ...pairs.flatMap((p) => unready(`${nodeName(book, p.from)} → ${nodeName(book, p.to)} 的运输`, book.connections.get(draft.legs[p.key].connection))),
    ...costs.flatMap((cost) => priceFrom(cost) ?? []).filter((c) => Date.parse(c.from) > at),
  ];
  return [...new Map(found.map((f) => [f.name, f])).values()].sort((a, b) => Number(!!a.from) - Number(!!b.from) || Date.parse(b.from) - Date.parse(a.from));
}
export function linePlan(draft: LineDraft, line: LineEntry | undefined, code: string, codes: Readonly<Record<string, string>>, book: NetworkBook, at: number): Plan {
  const pairs = pairsOf(draft.stops);
  const made = newLegs(draft).flatMap((p) => connectionSteps(book, codes[p.key], p.from, p.to, draft.legs[p.key].transit, at));
  const parts = [...pairs.map((p) => ({ index: p.index, cost: draft.legs[p.key].cost, zone: draft.legs[p.key].zone })), { index: pairs.length, ...draft.last }];
  const title = draft.stops.length > 1 ? `${nodeName(book, draft.stops[0])} → ${nodeName(book, draft.stops[draft.stops.length - 1])}` : nodeName(book, draft.stops[0] ?? '');
  const zoned = new Map((latestOf(line)?.legPricingZones ?? []).map((z) => [z.segmentIndex, z.zone]));
  const content = {
    code,
    segments: pairs.map((p) => (draft.legs[p.key].connection === 'new' ? codes[p.key] : draft.legs[p.key].connection)),
    sole_node: pairs.length ? undefined : draft.stops[0],
    business_timezone: (line && latestOf(line)?.businessTimezone) || book.nodes.get(draft.stops[0] ?? '')?.zone,
    applicable_scopes: draft.scopes,
    cost_bases: parts.filter((p) => p.cost).map((p) => ({ segment_index: p.index, ...costParts(p.cost) })),
  };
  // 分区写上以后不能改：改了哪一段的分区，整条线路要出新的一版。
  const rezoned = parts.some((p) => zoned.has(p.index) && !!p.zone.trim() && zoned.get(p.index) !== p.zone.trim());
  const own = stepOf(`线路「${title}」`, 'line', { code }, line, content, at, rezoned);
  // 分区写在线路的某一版上：新的一版要重写；没出新版就只补还没写的。表单上看得见的都送，不看价卡绑没绑分区表——那要另读一次，读不到
  // 就会悄悄丢掉人填好的。
  const zones = parts.filter((p) => p.cost && p.zone.trim() && (own.length > 0 || !zoned.has(p.index))).map((p) => ({ index: p.index, zone: p.zone.trim() }));
  return { records: [...made, ...own], ...(zones.length ? { zones: { what: `「${title}」各段按哪个分区算`, line: code, zones } } : {}) };
}

// ── 服务区域 ──
export interface AreaDraft {
  code: string;
  country: string;
  prefixes: string;
  origins: string[];
  destinations: string[];
  start: Start;
}
export const areaDraftOf = (area: AreaEntry | undefined): AreaDraft => {
  const coverage = area && latestOf(area)?.coverage;
  return { code: area?.code ?? '', country: coverage?.country ?? '', prefixes: (coverage?.postalPrefixes ?? []).join('\n'), origins: coverage?.originNodes ?? [], destinations: coverage?.destinationNodes ?? [], start: startNow };
};
/** 换行、逗号、顿号、空格都能隔开；写了两遍的只留一个。 */
export const prefixesOf = (text: string) => [...new Set(text.split(/[\s,，、;；]+/).map((p) => p.trim().toUpperCase()).filter(Boolean))];
export function areaIssues(draft: AreaDraft) {
  const wrong = prefixesOf(draft.prefixes).find((p) => !/^[0-9A-Z-]{1,12}$/.test(p));
  return only({
    country: draft.country ? '' : '选哪个国家或地区',
    prefixes: wrong ? `「${wrong}」不是邮编开头：只收数字、字母和连字符` : '',
    nodes: draft.origins.length || draft.destinations.length ? '' : '揽收和派送的网点至少选一个，不然没有线路用得上它',
  });
}
export const areaPlan = (draft: AreaDraft, area: AreaEntry | undefined, code: string, at: number): Plan => ({
  records: stepOf(`服务区域 ${code}`, 'service-area', { code }, area, {
    code,
    coverage: present({ country: draft.country, postal_prefixes: prefixesOf(draft.prefixes), origin_nodes: draft.origins, destination_nodes: draft.destinations }),
  }, at),
});
/** 同一个地方有两个区域都写了：从哪个网点揽收、派送会有两个答案。 */
export const overlapping = (draft: AreaDraft, areas: Iterable<AreaEntry>): AreaEntry[] => {
  const own = prefixesOf(draft.prefixes);
  return [...areas].filter((a) => a.code !== draft.code && (a.now || a.next) && a.country === draft.country && (!own.length || !a.prefixes.length || own.some((p) => a.prefixes.some((q) => p.startsWith(q.toUpperCase()) || q.toUpperCase().startsWith(p)))));
};

// ── 停运 ──
export interface HaltTarget {
  kind: 'NODE' | 'CONNECTION' | 'LINE';
  code: string;
}
export interface HaltDraft {
  target: HaltTarget;
  kind: 'SUSPENSION' | 'CLOSURE';
  source: string;
  start: Start;
  /** 「定不下来」和「定了哪天恢复」分开记：时间改到一半浏览器交回空串，不能当成没定。 */
  ends: boolean;
  until: string;
}
export const haltIssues = (draft: HaltDraft, read: ReadWall, now: number) => {
  const from = draft.start.mode === 'now' ? new Date(now).toISOString() : read(draft.start.at);
  const to = read(draft.until);
  return only({
    source: draft.source.trim() ? '' : '写是谁通知的，如承运商公告编号',
    start: from ? '' : '填从何时起停',
    until: draft.kind === 'CLOSURE' || !draft.ends ? '' : !to ? '填何时恢复' : from && Date.parse(to) <= Date.parse(from) ? '恢复要晚于停下来的时间' : '',
  });
};
export const haltPlan = (draft: HaltDraft, what: string, code: string, read: ReadWall, now: string): Plan => ({
  records: [
    {
      what: `${what}${draft.kind === 'CLOSURE' ? '关闭' : '停运'}`,
      family: 'availability-adjustment',
      subject: { code },
      base: 0,
      content: present({ code, target_kind: draft.target.kind, target_code: draft.target.code, kind: draft.kind, source: draft.source.trim(), effective_at: draft.start.mode === 'now' ? now : read(draft.start.at), lifted_at: draft.kind === 'SUSPENSION' && draft.ends ? read(draft.until) : undefined }),
    },
  ],
});
/** 恢复：同一条接着登一版，写明何时起恢复。还没开始就取消的，改登成「恢复」——它没有过停运的时候。 */
export function liftPlan(halt: Halt, what: string, at: string): Plan {
  const { targetKind, targetCode, kind, source, effectiveAt } = halt.record;
  const started = Date.parse(effectiveAt ?? '') < Date.parse(at);
  return {
    records: [
      {
        what: `${what}恢复`,
        family: 'availability-adjustment',
        subject: { code: halt.code },
        base: halt.record.version,
        content: { code: halt.code, target_kind: targetKind, target_code: targetCode, source, ...(started ? { kind, effective_at: effectiveAt, lifted_at: at } : { kind: 'RESUMPTION', effective_at: at }) },
      },
    ],
  };
}

// ── 几条线路里怎么选 ──
export interface StrategyDraft {
  code: string;
  scopes: string[];
  currency: string;
  /** 剩几段就不再改道。 */
  freeze: string;
  auto: boolean;
  /** 省多少才自动改，按比较币种的元写。 */
  threshold: string;
  start: Start;
}
export const strategyDraftOf = (rule: Held | undefined, scope: string, major: (minor: number, currency: string) => string): StrategyDraft => {
  const row = latestOf(rule);
  const minor = row?.autoRerouteImprovementThresholdMinor;
  return {
    code: rule?.code ?? '',
    scopes: row?.applicableScopes ? [...row.applicableScopes] : [scope],
    currency: row?.comparisonCurrency ?? '',
    freeze: row?.freezeRemainingSegments === undefined ? '' : String(row.freezeRemainingSegments),
    auto: !!row?.autoRerouteForm,
    threshold: minor === undefined ? '' : major(minor, row?.comparisonCurrency ?? ''),
    start: startNow,
  };
};
export function strategyIssues(draft: StrategyDraft, taken: readonly string[], minorOf: (major: string, currency: string) => number | null) {
  return only({
    scopes: !draft.scopes.length ? '至少选一项服务' : taken.length ? `${taken.join('、')} 已经定过了，同一项服务只能有一份` : '',
    currency: draft.currency ? '' : draft.auto ? '自动改道要拿钱比，先选币种' : '选一种：几段的价卡币种不同时，都换算成它再比',
    freeze: /^\d{1,2}$/.test(draft.freeze.trim()) ? '' : '写剩几段时不再改道，随时可改就写 0',
    threshold: draft.auto && minorOf(draft.threshold.trim(), draft.currency) === null ? '写省下多少钱才改，如 50' : '',
  });
}
export const strategyPlan = (draft: StrategyDraft, rule: Held | undefined, code: string, minorOf: (major: string, currency: string) => number | null, at: number): Plan => ({
  records: stepOf('选线规则', 'route-strategy', { code }, rule, {
    code,
    applicable_scopes: draft.scopes,
    ranking_form: 'COST_SINGLE_DIMENSION',
    comparison_currency: draft.currency,
    freeze_form: 'REMAINING_SEGMENT_COUNT',
    freeze_remaining_segments: Number(draft.freeze),
    ...(draft.auto ? { auto_reroute_form: 'COST_IMPROVEMENT', auto_reroute_improvement_threshold_minor: minorOf(draft.threshold.trim(), draft.currency) ?? undefined } : {}),
  }, at),
});
export const shownRule = (rule: Held | undefined) => rule && shownOf(rule);
