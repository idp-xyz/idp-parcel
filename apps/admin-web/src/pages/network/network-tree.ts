// 「网络与网点」左边三棵树怎么排、怎么筛：线路按服务分，网点下面是从它出发的运输，服务区域按国家分。
import { countryLabel } from '../refdata-names';
import { aboutText, holds, lineTitle, networkService, nodeName, partPlace, type AreaEntry, type ConnectionEntry, type LineEntry, type NetworkBook, type NodeEntry, type Part, type Problem, type ProblemKind, type ServiceEntry } from './network-book';

interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: boolean[];
  open?: boolean;
}
export type NetworkRow = Place &
  (
    | { kind: 'service'; service: ServiceEntry }
    | { kind: 'line'; service: ServiceEntry; line: LineEntry }
    | { kind: 'part'; line: LineEntry; part: Part }
    | { kind: 'node'; node: NodeEntry }
    | { kind: 'connection'; node: NodeEntry; connection: ConnectionEntry }
    | { kind: 'country'; country: string; areas: AreaEntry[] }
    | { kind: 'area'; area: AreaEntry }
  );
export type NetworkShow = 'lines' | 'nodes' | 'areas' | 'list';
export const networkShows: readonly NetworkShow[] = ['lines', 'nodes', 'areas', 'list'];

export type NetworkTask = 'blocked' | 'cost' | 'strategy' | 'halt' | 'stale';
export const networkTasks: readonly NetworkTask[] = ['blocked', 'strategy', 'cost', 'halt', 'stale'];
const kindsOf: Record<NetworkTask, readonly ProblemKind[]> = { blocked: ['broken', 'area', 'time'], cost: ['cost', 'zone'], strategy: ['strategy'], halt: ['halt'], stale: ['stale'] };
export const problemsIn = (line: LineEntry, task: NetworkTask): Problem[] => line.problems.filter((p) => kindsOf[task].includes(p.kind) && !(p.later && p.kind === 'halt'));
/** 没定怎么选线路的按服务算一件，其余一条线路一件。 */
export const taskCount = (book: NetworkBook, task: NetworkTask): number =>
  task === 'strategy' ? book.services.filter((s) => s.lines.some((l) => problemsIn(l, task).length)).length : [...book.lines.values()].filter((l) => problemsIn(l, task).length).length;

export interface NetworkFilter {
  phrase: string;
  task: NetworkTask | '';
  /** 停用了的、到期了的也列。 */
  ended: boolean;
}
export interface NetworkNames {
  /** 服务形态或产品编号怎么写。 */
  scope: (scope: string) => string;
}
export const scopeRank = (scope: string) => (scope === networkService ? 0 : 1);

const wordsOf = (phrase: string) => phrase.toLowerCase().split(/\s+/).filter(Boolean);
const has = (text: string, words: readonly string[]) => {
  const low = text.toLowerCase();
  return words.every((w) => low.includes(w));
};
const gone = (held: { now?: unknown; next?: unknown }) => !held.now && !held.next;

const areaText = (book: NetworkBook, area: AreaEntry) => [area.code, countryLabel(area.country), area.prefixes.join(' '), ...[...area.origins, ...area.destinations].map((n) => `${n} ${nodeName(book, n)}`)].join('\n');
/** 检索框里敲的是邮编时，看它落在谁那里：前缀对得上，或者没写前缀、整个国家都收。敲到一半也认。 */
export function coversPostal(area: Pick<AreaEntry, 'prefixes'>, word: string): boolean {
  if (!/\d/.test(word) || !/^[a-z0-9-]{2,10}$/i.test(word)) return false;
  const code = word.toUpperCase();
  return !area.prefixes.length || area.prefixes.some((p) => code.startsWith(p.toUpperCase()) || p.toUpperCase().startsWith(code));
}
const lineText = (book: NetworkBook, line: LineEntry, names: NetworkNames) =>
  [
    line.code,
    lineTitle(book, line),
    ...line.route.map((n) => `${n} ${nodeName(book, n)}`),
    ...line.scopes.map((s) => `${s} ${names.scope(s)}`),
    ...[...line.origins, ...line.destinations].map((a) => `${a.code} ${countryLabel(a.country)}`),
    ...(line.shown.costBases ?? []).map((c) => c.reference),
    ...line.problems.map((p) => p.say),
  ].join('\n');

/** 编号里的数字按大小排：SVC-2 在 SVC-10 前面。 */
const byName = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });

/** 平时不列出来的有几条。 */
export function endedCount(book: NetworkBook, show: NetworkShow): number {
  const from = show === 'lines' ? [...book.lines.values()] : show === 'nodes' ? [...book.nodes.values(), ...book.connections.values()] : show === 'areas' ? [...book.areas.values()] : [];
  return from.filter(gone).length;
}

/** `turned` 里是和起头样子相反的那几行：服务、网点、国家起头是展开的，线路起头是收着的。 */
export const unfolded = (key: string, turned: ReadonlySet<string>) => key.startsWith('line:') === turned.has(key);

export function networkRows(book: NetworkBook, show: NetworkShow, filter: NetworkFilter, names: NetworkNames, turned: ReadonlySet<string>): NetworkRow[] {
  const words = wordsOf(filter.phrase);
  const rows: NetworkRow[] = [];
  if (show === 'lines') {
    const kept = book.services.flatMap((service) => {
      const lines = service.lines.filter((l) => (filter.task ? problemsIn(l, filter.task).length > 0 : filter.ended || l.standing !== 'ended') && has(lineText(book, l, names), words));
      return lines.length || (!filter.task && !words.length && (service.rules.length || service.coming)) ? [{ service, lines }] : [];
    });
    kept.forEach(({ service, lines }, i) => {
      const key = 'service:' + service.scope;
      const open = lines.length ? unfolded(key, turned) : undefined;
      rows.push({ kind: 'service', key, service, level: 0, position: i + 1, siblings: kept.length, last: i === kept.length - 1, guides: [], open });
      if (!open) return;
      lines.forEach((line, j) => {
        const own = `line:${service.scope}/${line.code}`;
        const last = j === lines.length - 1;
        const wide = line.parts.length ? unfolded(own, turned) : undefined;
        rows.push({ kind: 'line', key: own, service, line, level: 1, position: j + 1, siblings: lines.length, last, guides: [], open: wide });
        if (wide) line.parts.forEach((part, k) => rows.push({ kind: 'part', key: `${own}/${partPlace(part)}`, line, part, level: 2, position: k + 1, siblings: line.parts.length, last: k === line.parts.length - 1, guides: [!last] }));
      });
    });
  } else if (show === 'nodes') {
    const kept = [...book.nodes.values()]
      .filter((n) => filter.ended || !gone(n))
      .sort((a, b) => byName(a.name, b.name))
      .flatMap((node) => {
        const own = has(`${node.code} ${node.name} ${node.zone}`, words);
        const out = [...node.out, ...(filter.ended ? [...book.connections.values()].filter((c) => c.from === node.code && gone(c)) : [])].filter((c) => own || has(`${c.code} ${c.to} ${nodeName(book, c.to)} ${node.name}`, words));
        return own || out.length ? [{ node, out }] : [];
      });
    kept.forEach(({ node, out }, i) => {
      const key = 'node:' + node.code;
      const open = out.length ? unfolded(key, turned) : undefined;
      rows.push({ kind: 'node', key, node, level: 0, position: i + 1, siblings: kept.length, last: i === kept.length - 1, guides: [], open });
      if (open) out.forEach((connection, j) => rows.push({ kind: 'connection', key: 'connection:' + connection.code, node, connection, level: 1, position: j + 1, siblings: out.length, last: j === out.length - 1, guides: [] }));
    });
  } else if (show === 'areas') {
    const groups = new Map<string, AreaEntry[]>();
    for (const area of [...book.areas.values()].sort((a, b) => byName(a.code, b.code))) {
      if (!filter.ended && gone(area)) continue;
      const text = areaText(book, area);
      if (words.every((w) => has(text, [w]) || coversPostal(area, w))) groups.set(area.country, [...(groups.get(area.country) ?? []), area]);
    }
    const kept = [...groups].sort(([a], [b]) => byName(countryLabel(a), countryLabel(b)));
    kept.forEach(([country, areas], i) => {
      const key = 'country:' + country;
      const open = unfolded(key, turned);
      rows.push({ kind: 'country', key, country, areas, level: 0, position: i + 1, siblings: kept.length, last: i === kept.length - 1, guides: [], open });
      if (open) areas.forEach((area, j) => rows.push({ kind: 'area', key: 'area:' + area.code, area, level: 1, position: j + 1, siblings: areas.length, last: j === areas.length - 1, guides: [] }));
    });
  }
  return rows;
}

/** 线路那一行「走不走得通」写什么。没有缺口而将来才起用的写哪天。 */
export function standingWords(line: LineEntry, day: (at: string) => string): { label: string; tone: 'good' | 'warn' | 'bad' | 'info' | 'muted'; note: string } {
  const stuck = line.problems.filter(holds);
  const more = stuck.length > 1 ? `，另有 ${stuck.length - 1} 处` : '';
  if (line.standing === 'ended') return { label: '不用了', tone: 'muted', note: line.versions[0].effectiveTo ? `用到 ${day(line.versions[0].effectiveTo)}` : '' };
  if (line.standing === 'halted') return { label: '停运中', tone: 'warn', note: (stuck.find((p) => p.kind === 'halt') ?? stuck[0]).say + more };
  if (line.standing === 'blocked' && stuck.every((p) => p.kind === 'dragged')) return { label: '定不出路线', tone: 'bad', note: stuck[0].say };
  if (line.standing === 'blocked') return { label: stuck.every((p) => p.kind === 'cost' || p.kind === 'zone' || p.kind === 'strategy') ? '还选不上' : '走不通', tone: 'bad', note: stuck[0].say + more };
  if (line.standing === 'coming') return { label: `${day(line.next?.effectiveFrom ?? '')} 起用`, tone: 'info', note: '' };
  const [first, ...rest] = line.problems;
  return { label: '能走', tone: 'good', note: first ? first.say + (rest.length ? `，另有 ${rest.length} 处` : '') : '' };
}
export const lineMinutes = (line: LineEntry) => (line.minutes === undefined ? '' : aboutText(line.minutes));
