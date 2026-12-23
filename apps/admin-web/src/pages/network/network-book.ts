// 「网络与网点」几棵树共用的推算：同一个编码此刻用哪一版，一条线路按先后经过哪些网点、一共多久、照哪张价卡算成本，走不走得通、
// 差在哪一格。判法照服务端排路线时的次序（network-routing 的候选生成、时刻投影与逐段取价），差一格就说那一格，不另立一套标准。
import type { LegPricingZoneRecord, LineCostBasisRecord, NetworkCatalogFamily, NetworkVersionRecord } from './api';
import { dayText } from '../party/party-network';
import { validityOf } from './network-rows';

export type NetworkRecords = Readonly<Record<NetworkCatalogFamily, readonly NetworkVersionRecord[]>>;

/** 走包裹网络的服务形态。面单渠道的产品不排路线。 */
export const networkService = 'NETWORK_SERVICE';

/** 同一个编码登过的各版。 */
export interface Held {
  code: string;
  /** 新的在前。 */
  versions: NetworkVersionRecord[];
  now?: NetworkVersionRecord;
  /** 登好了还没到日子的那一版。 */
  next?: NetworkVersionRecord;
}
const inForce = (versions: readonly NetworkVersionRecord[], at: number) => versions.find((v) => validityOf(v.effectiveFrom, v.effectiveTo, new Date(at)) === 'IN_FORCE');
/** 此刻用着的，没有就看排着的，都没有就看最后一版。 */
export const shownOf = (held: Held): NetworkVersionRecord => held.now ?? held.next ?? held.versions[0];

function heldBy(rows: readonly NetworkVersionRecord[], codeOf: (row: NetworkVersionRecord) => string, at: number): Map<string, Held> {
  const groups = new Map<string, NetworkVersionRecord[]>();
  for (const row of rows) {
    const code = codeOf(row);
    if (code) groups.set(code, [...(groups.get(code) ?? []), row]);
  }
  return new Map(
    [...groups].map(([code, own]) => {
      const versions = own.sort((a, b) => b.version - a.version);
      const waiting = versions.filter((v) => validityOf(v.effectiveFrom, v.effectiveTo, new Date(at)) === 'NOT_YET_EFFECTIVE').sort((a, b) => Date.parse(a.effectiveFrom ?? '') - Date.parse(b.effectiveFrom ?? ''));
      return [code, { code, versions, now: inForce(versions, at), next: waiting[0] }];
    }),
  );
}

/** 一条停运、关闭或范围调整。只有最近登的那一版算数，前几版是它的经过。 */
export interface Halt {
  code: string;
  record: NetworkVersionRecord;
  versions: NetworkVersionRecord[];
  state: 'on' | 'coming' | 'over';
}
export interface NodeEntry extends Held {
  name: string;
  zone: string;
  calendar?: Held;
  collects: AreaEntry[];
  delivers: AreaEntry[];
  out: ConnectionEntry[];
  into: ConnectionEntry[];
  lines: LineEntry[];
  halts: Halt[];
}
export interface ConnectionEntry extends Held {
  from: string;
  to: string;
  calendar?: Held;
  lines: LineEntry[];
  halts: Halt[];
}
export interface AreaEntry extends Held {
  country: string;
  prefixes: readonly string[];
  origins: readonly string[];
  destinations: readonly string[];
  /** 从这里收、派到这里的线路。 */
  lines: LineEntry[];
}

/**
 * 线路差哪一格。`broken` 会让同一项服务的选路都停下，被它拖住的那几条记 `dragged`；其余只是这一条选不上；`stale` 选得上，只是照着旧价比，
 * 或者旧价已经定了哪天让位。
 */
export type ProblemKind = 'broken' | 'dragged' | 'area' | 'halt' | 'time' | 'cost' | 'zone' | 'strategy' | 'stale';
export type Fix =
  | { form: 'line'; code: string }
  | { form: 'node'; code: string }
  | { form: 'connection'; code: string }
  | { form: 'area'; role: 'origin' | 'destination'; node: string }
  | { form: 'zone'; code: string }
  | { form: 'resume'; halt: string }
  | { form: 'strategy'; scope: string };
export interface Problem {
  kind: ProblemKind;
  /** 单说这一句也知道是哪一站哪一段。 */
  say: string;
  /** 写在那一站那一段自己的行里时，不再报一遍地名。 */
  here?: string;
  /** 差在线路的哪一行（见 PartPlace）。 */
  at?: string;
  /** 现在还不碍事：排着的新一版到这一刻才差，或者停运到这一刻才开始。 */
  later?: string;
  fix: Fix | null;
}

/** 一段成本所引的价卡此刻是什么样。 */
export interface CostCard {
  /** 价格表里没有、没到日子或已经到期的那张算不出成本，说一句为什么；算得出的是空串。 */
  trouble: string;
  /** 已经让位给哪一版；没有就空着。 */
  successor?: string;
  /** 定好了哪天让位给哪一版，还没到那天。 */
  yields?: { to: string; at: string };
  /** 绑没绑分区表：绑了照收件邮编查区，没绑要在线路上写明按哪个区。还没读到是 undefined。 */
  zoned?: boolean;
}
export interface Leg {
  kind: 'leg' | 'delivery';
  index: number;
  /** 末端派送没有连接。 */
  code?: string;
  connection?: ConnectionEntry;
  from: string;
  to: string;
  /** 路上多久，或从出车到交到收件人多久。 */
  minutes?: number;
  /** 末端派送几点出车。 */
  departure?: number;
  cost?: LineCostBasisRecord;
  zone?: LegPricingZoneRecord;
}
export interface Stop {
  kind: 'stop';
  index: number;
  code: string;
  node?: NodeEntry;
  minutes?: number;
  cutoff?: number;
}
export type Part = Stop | Leg;
export const partPlace = (part: Pick<Part, 'kind' | 'index'>) => `${part.kind}:${part.index}`;

export type LineStanding = 'ready' | 'coming' | 'blocked' | 'halted' | 'ended';
export interface LineEntry extends Held {
  shown: NetworkVersionRecord;
  scopes: readonly string[];
  /** 网点与路段按先后排开，末端派送在最后。 */
  parts: Part[];
  /** 途经的网点编码，按先后。 */
  route: string[];
  origins: AreaEntry[];
  destinations: AreaEntry[];
  /** 从收进第一个网点到交到收件人，各段相加；差一格就是空的。等截单和等出车的工夫没算在内。 */
  minutes?: number;
  problems: Problem[];
  halts: Halt[];
  standing: LineStanding;
  /** 它现在就让同一项服务的运单都定不出路线。 */
  jams: boolean;
}
export interface ServiceEntry {
  /** 服务形态，或一个产品编号。 */
  scope: string;
  /** 指名它的选线规则，此刻在用的。多于一份就选不出来。 */
  rules: Held[];
  /** 登好了还没到日子的那一份。 */
  coming?: Held;
  /** 产品没有单独定，跟着整项服务走的那一份。 */
  follows?: Held;
  lines: LineEntry[];
}
export interface NetworkBook {
  at: number;
  nodes: ReadonlyMap<string, NodeEntry>;
  connections: ReadonlyMap<string, ConnectionEntry>;
  areas: ReadonlyMap<string, AreaEntry>;
  lines: ReadonlyMap<string, LineEntry>;
  rules: ReadonlyMap<string, Held>;
  halts: Halt[];
  services: ServiceEntry[];
}

const calendarKey = (kind: string, code: string) => `${kind}:${code}`;
const stops: readonly string[] = ['SUSPENSION', 'CLOSURE'];
const over = (halt: Halt) => halt.state === 'over';
/** 排在前面的先办：接不上的会把别的线路也拖住。 */
const urgency: readonly ProblemKind[] = ['broken', 'dragged', 'area', 'time', 'halt', 'cost', 'zone', 'strategy', 'stale'];
export const holds = (problem: Problem) => problem.kind !== 'stale' && !problem.later;
/** 先是眼前就碍事的，再是排着的那一版差的、定好要停的，换新价最后。 */
const turn = (problem: Problem) => (holds(problem) ? 0 : problem.kind === 'stale' ? 2 : 1);
/** 写在那一站那一段自己的行里的那一处。排着的新一版差的不写在这里：行上摆的是现在用着的这一版。 */
export const problemAt = (line: Pick<LineEntry, 'problems'>, part: Pick<Part, 'kind' | 'index'>) => line.problems.find((p) => !p.later && p.at === partPlace(part));

export function networkBookOf(records: NetworkRecords, cards: (reference: string, kind: string, when: number) => CostCard | undefined, at: number): NetworkBook {
  const byCode = (row: NetworkVersionRecord) => row.code ?? '';
  const calendars = heldBy(records['service-calendar'], (row) => (row.targetKind && row.targetCode ? calendarKey(row.targetKind, row.targetCode) : ''), at);
  const halts: Halt[] = [...heldBy(records['availability-adjustment'], byCode, at).values()].map(({ code, versions }) => {
    const record = versions[0];
    const state = validityOf(record.effectiveAt, record.liftedAt, new Date(at));
    return { code, record, versions, state: record.kind === 'RESUMPTION' || state === 'EXPIRED' ? 'over' : state === 'NOT_YET_EFFECTIVE' ? 'coming' : 'on' };
  });
  const haltsOf = (kind: string, code: string) => halts.filter((h) => h.record.targetKind === kind && h.record.targetCode === code);

  const nodes = new Map<string, NodeEntry>();
  for (const held of heldBy(records.node, byCode, at).values()) {
    const row = shownOf(held);
    nodes.set(held.code, { ...held, name: row.displayName ?? held.code, zone: row.businessTimezone ?? '', calendar: calendars.get(calendarKey('NODE', held.code)), collects: [], delivers: [], out: [], into: [], lines: [], halts: haltsOf('NODE', held.code) });
  }
  const connections = new Map<string, ConnectionEntry>();
  for (const held of heldBy(records.connection, byCode, at).values()) {
    const row = shownOf(held);
    const entry: ConnectionEntry = { ...held, from: row.fromNode ?? '', to: row.toNode ?? '', calendar: calendars.get(calendarKey('CONNECTION', held.code)), lines: [], halts: haltsOf('CONNECTION', held.code) };
    connections.set(held.code, entry);
    if (!held.now && !held.next) continue;
    nodes.get(entry.from)?.out.push(entry);
    nodes.get(entry.to)?.into.push(entry);
  }
  const areas = new Map<string, AreaEntry>();
  for (const held of heldBy(records['service-area'], byCode, at).values()) {
    const { coverage } = shownOf(held);
    const entry: AreaEntry = { ...held, country: coverage?.country ?? '', prefixes: coverage?.postalPrefixes ?? [], origins: coverage?.originNodes ?? [], destinations: coverage?.destinationNodes ?? [], lines: [] };
    areas.set(held.code, entry);
    if (!held.now && !held.next) continue;
    for (const code of entry.origins) nodes.get(code)?.collects.push(entry);
    for (const code of entry.destinations) nodes.get(code)?.delivers.push(entry);
  }
  const rules = heldBy(records['route-strategy'], byCode, at);
  const named = (node: string) => nodes.get(node)?.name ?? node;
  const pair = (from: string, to: string) => `${named(from)} → ${named(to)}`;
  const ruleAt = (scope: string, when: number) => [...rules.values()].filter((held) => inForce(held.versions, when)?.applicableScopes?.includes(scope));

  /** 线路的某一版到了 `when` 那一刻走不走得通。 */
  const read = (held: Held, shown: NetworkVersionRecord, when: number) => {
    const segments = shown.segments ?? [];
    const costs = new Map((shown.costBases ?? []).map((c) => [c.segmentIndex, c]));
    const zones = new Map((shown.legPricingZones ?? []).map((z) => [z.segmentIndex, z]));
    const timesOf = (kind: string, code: string) => inForce(calendars.get(calendarKey(kind, code))?.versions ?? [], when);
    const problems: Problem[] = [];
    const mine: Fix = { form: 'line', code: held.code };
    const parts: Part[] = [];
    const route: string[] = [];
    const stop = (code: string) => {
      const times = timesOf('NODE', code);
      parts.push({ kind: 'stop', index: route.length, code, node: nodes.get(code), minutes: times?.processingMinutes, cutoff: times?.cutoffLocalMinute });
      route.push(code);
    };
    segments.forEach((code, index) => {
      const connection = connections.get(code);
      const row = connection && (inForce(connection.versions, when) ?? shownOf(connection));
      const from = row?.fromNode ?? '';
      const to = row?.toNode ?? '';
      if (index === 0 && from) stop(from);
      else if (from && route.length && route[route.length - 1] !== from) problems.push({ kind: 'broken', say: `第 ${index} 段到「${named(route[route.length - 1])}」，第 ${index + 1} 段却从「${named(from)}」出发，接不上`, at: `leg:${index}`, fix: mine });
      parts.push({ kind: 'leg', index, code, connection, from, to, minutes: timesOf('CONNECTION', code)?.bufferMinutes, cost: costs.get(index), zone: zones.get(index) });
      if (to) stop(to);
      if (connection && inForce(connection.versions, when)) return;
      const opens = connection?.next?.effectiveFrom;
      problems.push({ kind: 'broken', say: opens && Date.parse(opens) > when ? `第 ${index + 1} 段的运输 ${code} ${dayText(opens)} 才起用` : `第 ${index + 1} 段的运输 ${code} 没有在用的版本`, at: `leg:${index}`, fix: mine });
    });
    if (!segments.length && shown.soleNode) stop(shown.soleNode);
    const last = route[route.length - 1] ?? '';
    const lastTimes = last ? timesOf('NODE', last) : undefined;
    const sole = !segments.length;
    if (last && (sole || lastTimes?.deliveryMinutes !== undefined || costs.has(segments.length) || zones.has(segments.length))) {
      parts.push({ kind: 'delivery', index: segments.length, from: last, to: '', minutes: lastTimes?.deliveryMinutes, departure: lastTimes?.deliveryDepartureLocalMinute, cost: costs.get(segments.length), zone: zones.get(segments.length) });
    }

    const covering = (node: string, role: 'origins' | 'destinations') =>
      [...areas.values()].filter((area) => {
        const coverage = inForce(area.versions, when)?.coverage;
        return !!coverage && !!(role === 'origins' ? coverage.originNodes : coverage.destinationNodes)?.includes(node);
      });
    const origins = route.length ? covering(route[0], 'origins') : [];
    const destinations = last ? covering(last, 'destinations') : [];
    if (route.length && !origins.length) problems.push({ kind: 'area', say: `没有哪个服务区域由「${named(route[0])}」揽收`, here: '没有服务区域由它揽收', at: 'stop:0', fix: { form: 'area', role: 'origin', node: route[0] } });
    if (last && !destinations.length) problems.push({ kind: 'area', say: `没有哪个服务区域由「${named(last)}」派送`, here: '没有服务区域由它派送', at: `stop:${route.length - 1}`, fix: { form: 'area', role: 'destination', node: last } });

    const own = haltsOf('LINE', held.code);
    const touching = [...own, ...route.flatMap((code) => haltsOf('NODE', code)), ...segments.flatMap((code) => haltsOf('CONNECTION', code))].filter((halt) => !over(halt));
    for (const halt of new Set(touching)) {
      const { targetKind, targetCode = '', source, kind = '' } = halt.record;
      const where = targetKind === 'NODE' ? { say: `「${named(targetCode)}」`, at: `stop:${route.indexOf(targetCode)}` } : targetKind === 'CONNECTION' ? { say: pair(connections.get(targetCode)?.from ?? '', connections.get(targetCode)?.to ?? ''), at: `leg:${segments.indexOf(targetCode)}` } : { say: '这条线路', at: undefined };
      if (halt.state !== 'on') {
        if (stops.includes(kind)) problems.push({ kind: 'halt', say: `${where.say} ${dayText(halt.record.effectiveAt ?? '')} 起${kind === 'CLOSURE' ? '关闭' : '停运'}（${source}）`, at: where.at, later: halt.record.effectiveAt, fix: { form: 'resume', halt: halt.code } });
      } else if (stops.includes(kind)) problems.push({ kind: 'halt', say: `${where.say}${kind === 'CLOSURE' ? '已关闭' : '停运中'}（${source}）`, at: where.at, fix: { form: 'resume', halt: halt.code } });
      else problems.push({ kind: 'broken', say: `${where.say}上有一条「范围调整」，选路读不懂它`, at: where.at, fix: { form: 'resume', halt: halt.code } });
    }

    for (const part of parts) {
      const place = partPlace(part);
      if (part.kind === 'stop') {
        const opens = part.node?.next?.effectiveFrom;
        if (!part.node || !inForce(part.node.versions, when)) problems.push({ kind: 'broken', say: part.node && opens && Date.parse(opens) > when ? `「${part.node.name}」${dayText(opens)} 才起用` : `网点 ${part.code} 没有在用的版本`, at: place, fix: opens ? mine : { form: 'node', code: part.code } });
        else if (part.minutes === undefined) problems.push({ kind: 'time', say: `「${part.node.name}」没写处理多久`, here: '没写处理多久', at: place, fix: { form: 'node', code: part.code } });
        continue;
      }
      if (part.minutes === undefined) {
        if (part.kind === 'leg') problems.push({ kind: 'time', say: `${pair(part.from, part.to)} 没写路上多久`, here: '没写路上多久', at: place, fix: { form: 'connection', code: part.code ?? '' } });
        else if (sole) problems.push({ kind: 'time', say: `「${named(last)}」没写派送多久`, here: '没写派送多久', at: place, fix: { form: 'node', code: last } });
      }
      const what = part.kind === 'leg' ? pair(part.from, part.to) : '末端派送';
      if (!part.cost) {
        if (part.kind === 'leg' || sole) problems.push({ kind: 'cost', say: `${what} 没挂成本价`, here: '没挂成本价', at: place, fix: mine });
        continue;
      }
      const card = cards(part.cost.reference, part.cost.kind, when);
      if (!card) continue;
      if (card.trouble) problems.push({ kind: 'cost', say: `${what} 的成本价 ${part.cost.reference.replace('/', ' ')} ${card.trouble}`, here: `成本价${card.trouble}`, at: place, fix: mine });
      else if (card.zoned === false && !part.zone) problems.push({ kind: 'zone', say: `${what} 没写按价卡上的哪个分区算`, here: '没写按价卡上的哪个分区算', at: place, fix: { form: 'zone', code: held.code } });
      if (!card.trouble && card.successor) problems.push({ kind: 'stale', say: `${what} 还照旧价比成本，${part.cost.reference.replace('/', ' ')} 已经让位给 ${card.successor}`, here: `还照旧价比，已经让位给 ${card.successor}`, at: place, fix: mine });
      if (!card.trouble && card.yields) problems.push({ kind: 'stale', say: `${what} 的成本价 ${part.cost.reference.replace('/', ' ')} ${dayText(card.yields.at)} 起让位给 ${card.yields.to}`, here: `${dayText(card.yields.at)} 起让位给 ${card.yields.to}`, at: place, fix: mine });
    }
    const scopes = shown.applicableScopes ?? [];
    const ruled = scopes.some((scope) => ruleAt(scope, when).length === 1 || (scope !== networkService && !ruleAt(scope, when).length && ruleAt(networkService, when).length === 1));
    if (!ruled && scopes.length) problems.push({ kind: 'strategy', say: '还没定几条线路里怎么选', fix: { form: 'strategy', scope: scopes[0] } });

    // 两头定不出来，或者两头都有服务区域、中间接不上，服务端就折不出这条线路，同一项服务的选路跟着停下；整条停着的不算进去。
    const bare = segments.length > 0 && [segments[0], segments[segments.length - 1]].some((code) => !inForce(connections.get(code)?.versions ?? [], when));
    const parked = own.some((halt) => halt.state === 'on' && stops.includes(halt.record.kind ?? ''));
    const jams = !parked && problems.some((p) => p.kind === 'broken') && (bare || (origins.length > 0 && destinations.length > 0));
    const spans = parts.filter((p) => p.kind !== 'delivery' || p.minutes !== undefined).map((p) => p.minutes);
    return {
      shown,
      scopes,
      parts,
      route,
      origins,
      destinations,
      problems,
      jams,
      halts: touching,
      minutes: route.length && spans.every((m) => m !== undefined) && !(sole && lastTimes?.deliveryMinutes === undefined) ? spans.reduce<number>((sum, m) => sum + (m ?? 0), 0) : undefined,
    };
  };
  const lines = new Map<string, LineEntry>();
  for (const held of heldBy(records.line, byCode, at).values()) {
    const { now, next } = held;
    // 还没到日子的线路照它起用那一刻看：连接和网点多半是同一天一起登的。
    const own = read(held, shownOf(held), now || !next ? at : Date.parse(next.effectiveFrom ?? ''));
    let problems = own.problems;
    if (now && next) {
      const from = next.effectiveFrom ?? '';
      const ahead = read(held, next, Date.parse(from)).problems.filter((p) => p.kind !== 'halt');
      const same = (p: Problem, q: Problem) => p.kind === q.kind && p.at === q.at;
      problems = [
        // 排着的那一版已经补上了的，不再催人去补：再改就是另排一版。
        ...problems.flatMap((p) => (p.later || (p.fix?.form !== 'line' && p.fix?.form !== 'zone') || ahead.some((q) => same(p, q)) ? [p] : p.kind === 'stale' ? [] : [{ ...p, say: `${p.say}；${dayText(from)} 起用的新一版补上了`, fix: null }])),
        ...ahead.filter((p) => !problems.some((q) => same(p, q))).map((p) => ({ ...p, say: `${dayText(from)} 起用的新一版：${p.say}`, later: from })),
      ];
    }
    lines.set(held.code, { ...held, ...own, problems: now || next ? problems : [], jams: !!now && own.jams, standing: 'ready' });
  }
  const jamming = [...lines.values()].filter((line) => line.jams);
  for (const line of lines.values()) {
    const { now, next } = line;
    const by = now && !line.jams ? jamming.find((j) => j.scopes.includes(networkService) || (line.scopes.length > 0 && line.scopes.every((scope) => j.scopes.includes(scope)))) : undefined;
    if (by) line.problems.push({ kind: 'dragged', say: `线路「${lineTitle({ nodes }, by)}」接不上，它没停下来，这条也选不上`, fix: { form: 'line', code: by.code } });
    line.problems.sort((a, b) => turn(a) - turn(b) || urgency.indexOf(a.kind) - urgency.indexOf(b.kind));
    const stuck = line.problems.filter(holds);
    // 整条停着的不管还差什么，先是停着。
    const parked = line.problems.some((p) => p.kind === 'halt' && !p.later && !p.at);
    line.standing = !now && !next ? 'ended' : parked || (stuck.length && stuck.every((p) => p.kind === 'halt' || p.kind === 'dragged') && stuck.some((p) => p.kind === 'halt')) ? 'halted' : stuck.length ? 'blocked' : now ? 'ready' : 'coming';
  }
  for (const line of lines.values()) {
    if (line.standing === 'ended') continue;
    for (const code of new Set(line.route)) nodes.get(code)?.lines.push(line);
    for (const code of new Set(line.shown.segments ?? [])) connections.get(code)?.lines.push(line);
    for (const area of new Set([...line.origins, ...line.destinations])) area.lines.push(line);
  }

  const scopesInUse = new Set([...lines.values()].filter((l) => l.standing !== 'ended').flatMap((l) => l.scopes));
  for (const held of rules.values()) for (const scope of (held.now ?? held.next)?.applicableScopes ?? []) scopesInUse.add(scope);
  const services = [...scopesInUse]
    .sort((a, b) => Number(b === networkService) - Number(a === networkService) || a.localeCompare(b))
    .map((scope): ServiceEntry => {
      const own = ruleAt(scope, at);
      const general = scope === networkService || own.length ? [] : ruleAt(networkService, at);
      return {
        scope,
        rules: own,
        coming: own.length ? undefined : [...rules.values()].find((held) => held.next?.applicableScopes?.includes(scope)),
        follows: general.length === 1 ? general[0] : undefined,
        lines: [...lines.values()].filter((l) => l.scopes.includes(scope)).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })),
      };
    });
  return { at, nodes, connections, areas, lines, rules, halts, services };
}

/** 屏上写网点一律写名称；没登名称的写编码。 */
export const nodeName = (book: Pick<NetworkBook, 'nodes'>, code: string) => book.nodes.get(code)?.name ?? code;
/** 一条线路从哪到哪；只派送的写那一个网点。 */
export function lineTitle(book: Pick<NetworkBook, 'nodes'>, line: Pick<LineEntry, 'route' | 'code'>): string {
  if (!line.route.length) return line.code;
  const first = nodeName(book, line.route[0]);
  return line.route.length === 1 ? `${first}（只派送）` : `${first} → ${nodeName(book, line.route[line.route.length - 1])}`;
}

/** 时长怎么写：整天写天，整小时写小时，其余写到分钟。 */
export function spanText(minutes: number): string {
  if (minutes === 0) return '0 分钟';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return [days ? `${days} 天` : '', hours ? `${hours} 小时` : '', rest ? `${rest} 分钟` : ''].filter(Boolean).join(' ');
}
export const clockText = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
/** 全程那一格只要个大概：不到两天写小时，再长写到半天。 */
export function aboutText(minutes: number): string {
  if (minutes < 2880) return `约 ${Math.max(1, Math.round(minutes / 60))} 小时`;
  return `约 ${Math.round(minutes / 720) / 2} 天`;
}
