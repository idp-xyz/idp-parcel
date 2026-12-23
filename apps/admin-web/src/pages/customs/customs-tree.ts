// 「清关设置」左边两棵树怎么排、怎么筛：按「哪国、出口还是进口」摆口岸、清关方式和回执读法；网点按归在哪国摆。
import { countryLabel } from '../refdata-names';
import { resultLayers, shown, type BatchEntry, type CustomsBook, type Direction, type JurisdictionEntry, type NodeEntry, type PathEntry, type PortEntry, type Problem, type ProcedureEntry, type SideEntry } from './customs-book';

interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: boolean[];
  open?: boolean;
}
export type CustomsRow = Place &
  (
    | { kind: 'side'; side: SideEntry }
    | { kind: 'port'; side: SideEntry; port: PortEntry; path?: PathEntry }
    | { kind: 'procedure'; side: SideEntry; procedure: ProcedureEntry }
    | { kind: 'batch'; side: SideEntry; procedure: ProcedureEntry; batch: BatchEntry }
    | { kind: 'reading'; side: SideEntry; area: JurisdictionEntry }
    | { kind: 'country'; country: string; nodes: NodeEntry[] }
    | { kind: 'node'; node: NodeEntry }
  );
export type CustomsShow = 'sides' | 'nodes' | 'list';
export const customsShows: readonly CustomsShow[] = ['sides', 'nodes', 'list'];

/** 行的键：哪一种、在哪一侧、是谁。右栏照同一把键打开。 */
export const rowKey = (kind: CustomsRow['kind'], side: string, id = '', more = '') => [kind, side, id, more].join('|');
export function rowParts(key: string): { kind: string; side: string; id: string; more: string } {
  const [kind = '', side = '', id = '', more = ''] = key.split('|');
  return { kind, side, id, more };
}

export const sideCountries = (side: Pick<SideEntry, 'country'>) => side.country.split(' ').filter(Boolean);
export const directionLabel = (direction: Direction) => (direction === 'EXPORT' ? '出口' : '进口');
export function sideTitle(side: Pick<SideEntry, 'country' | 'direction'>): string {
  const names = sideCountries(side).map((code) => countryLabel(code));
  const where = !names.length ? '归不到国家的' : names.length > 3 ? `${names.slice(0, 2).join('、')}等 ${names.length} 国` : names.join('、');
  return `${where}${names.length ? ' ' : ''}${directionLabel(side.direction)}`;
}

export type CustomsTask = 'blocked' | 'short' | 'zone';
export const customsTasks: readonly CustomsTask[] = ['blocked', 'short', 'zone'];
/** 没有线路经过的那几侧差了格子不催；归不到国家的要催，摆在那里等于没登。 */
export const taskSides = (book: CustomsBook, task: CustomsTask): SideEntry[] =>
  task === 'zone' ? [] : book.sides.filter((side) => side.standing === task && (side.used || !side.country));
export const homelessNodes = (book: CustomsBook) => book.nodes.filter((node) => node.used && !node.country);
export const taskCount = (book: CustomsBook, task: CustomsTask) => (task === 'zone' ? homelessNodes(book).length : taskSides(book, task).length);

const byName = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });
const rank = (side: SideEntry) => (side.used ? 0 : side.country ? 2 : 1);
export const sortedSides = (sides: readonly SideEntry[]) => [...sides].sort((a, b) => rank(a) - rank(b) || byName(sideTitle(a), sideTitle(b)));

/** 这一行自己差的那一格；不耽误过关的也在这里提。 */
export const problemAt = (side: SideEntry, at: string): Problem | undefined => [...side.problems, ...side.notes].find((problem) => problem.at === at);

const wordsOf = (phrase: string) => phrase.toLowerCase().split(/\s+/).filter(Boolean);
const has = (text: string, words: readonly string[]) => {
  const low = text.toLowerCase();
  return words.every((word) => low.includes(word));
};
const portText = (port: PortEntry, path?: PathEntry) => [port.code, port.name, path?.code, path && shown(path).declarationMode].filter(Boolean).join('\n');
const procedureText = (entry: ProcedureEntry) => [entry.procedure, entry.jurisdiction, entry.basis, ...entry.batches.map((batch) => batch.batch)].join('\n');
const areaText = (area: JurisdictionEntry) => ['海关回执', area.code, ...resultLayers.flatMap((layer) => area.readings[layer].all.map((row) => row.rule))].join('\n');

export interface CustomsFilter {
  phrase: string;
  task: CustomsTask | '';
}
type Item = { place: Pick<CustomsRow, 'kind'> & Record<string, unknown>; key: string; text: string; under?: { key: string; row: Record<string, unknown> }[] };

/** `turned` 里是和起头样子相反的那几行：国家起头展开，清关方式底下的个别批次起头收着。 */
export const unfolded = (key: string, turned: ReadonlySet<string>) => key.startsWith('procedure|') === turned.has(key);

export function customsRows(book: CustomsBook, show: CustomsShow, filter: CustomsFilter, turned: ReadonlySet<string>): CustomsRow[] {
  const words = wordsOf(filter.phrase);
  const rows: CustomsRow[] = [];
  if (show === 'sides') {
    const from = sortedSides(filter.task && filter.task !== 'zone' ? taskSides(book, filter.task) : book.sides);
    const kept = from.flatMap((side) => {
      const own = [sideTitle(side), ...sideCountries(side), side.problems.map((problem) => problem.say).join('\n')].join('\n');
      const items: Item[] = [
        ...side.ports.flatMap((port): Item[] => {
          const paths = port.paths.filter((path) => path.direction === side.direction);
          return (paths.length ? paths : [undefined]).map((path) => ({ place: { kind: 'port', side, port, path }, key: rowKey('port', side.key, port.code, path?.code), text: portText(port, path) }));
        }),
        ...side.procedures.map((procedure): Item => {
          const key = rowKey('procedure', side.key, procedure.key);
          return { place: { kind: 'procedure', side, procedure }, key, text: procedureText(procedure), under: procedure.batches.map((batch) => ({ key: rowKey('batch', side.key, procedure.key, batch.batch), row: { kind: 'batch', side, procedure, batch } })) };
        }),
        ...side.jurisdictions.filter((area) => side.procedures.some((entry) => entry.required && entry.jurisdiction === area.code)).map((area): Item => ({ place: { kind: 'reading', side, area }, key: rowKey('reading', side.key, area.code), text: areaText(area) })),
      ];
      // 几个词可以分落在国家和它底下那一行上：「中国 深圳」。
      const wanted = has(own, words) ? items : items.filter((item) => has(`${own}\n${item.text}`, words));
      return wanted.length || has(own, words) ? [{ side, items: wanted }] : [];
    });
    kept.forEach(({ side, items }, i) => {
      const key = rowKey('side', side.key);
      const open = items.length ? unfolded(key, turned) : undefined;
      rows.push({ kind: 'side', key, side, level: 0, position: i + 1, siblings: kept.length, last: i === kept.length - 1, guides: [], open });
      if (!open) return;
      items.forEach((item, j) => {
        const last = j === items.length - 1;
        // 找的就是某个批次时，不用再点一下才看得见。
        const wide = item.under?.length ? (words.length && item.under.some((batch) => has(String((batch.row.batch as BatchEntry).batch), words)) ? true : unfolded(item.key, turned)) : undefined;
        rows.push({ ...item.place, key: item.key, level: 1, position: j + 1, siblings: items.length, last, guides: [], open: wide } as unknown as CustomsRow);
        if (wide) item.under!.forEach((batch, k) => rows.push({ ...batch.row, key: batch.key, level: 2, position: k + 1, siblings: item.under!.length, last: k === item.under!.length - 1, guides: [!last] } as unknown as CustomsRow));
      });
    });
  } else if (show === 'nodes') {
    const groups = new Map<string, NodeEntry[]>();
    // 拖得过去的国家先占好位：还没有网点的也要看得见、放得下。
    if (!words.length && !filter.task) for (const country of nodeCountries(book)) groups.set(country, []);
    for (const node of [...book.nodes].sort((a, b) => Number(b.used) - Number(a.used) || byName(a.name, b.name))) {
      if (filter.task === 'zone' && (node.country || !node.used)) continue;
      const text = `${node.code}\n${node.name}\n${node.country} ${node.country ? countryLabel(node.country) : '没归到国家'}\n${node.zone.now?.zone ?? ''}`;
      if (has(text, words)) groups.set(node.country, [...(groups.get(node.country) ?? []), node]);
    }
    const kept = [...groups].sort(([a], [b]) => Number(!!a) - Number(!!b) || byName(countryLabel(a), countryLabel(b)));
    kept.forEach(([country, nodes], i) => {
      const key = rowKey('country', country);
      const open = nodes.length ? unfolded(key, turned) : undefined;
      rows.push({ kind: 'country', key, country, nodes, level: 0, position: i + 1, siblings: kept.length, last: i === kept.length - 1, guides: [], open });
      if (open) nodes.forEach((node, j) => rows.push({ kind: 'node', key: rowKey('node', '', node.code), node, level: 1, position: j + 1, siblings: nodes.length, last: j === nodes.length - 1, guides: [] }));
    });
  }
  return rows;
}

/** 网点可能归去的国家：有口岸、有清关方式、有线路经过的，和已经有网点归着的。 */
export const nodeCountries = (book: CustomsBook): string[] =>
  [...new Set([...book.sides.flatMap(sideCountries), ...[...book.ports.values()].map((port) => port.country), ...book.nodes.map((node) => node.country)])].filter(Boolean);

/** 国家那一行写什么。 */
export function standingWords(side: SideEntry): { label: string; tone: 'good' | 'warn' | 'bad' | 'muted'; note: string } {
  const more = side.problems.length > 1 ? `，另有 ${side.problems.length - 1} 处` : '';
  const note = side.problems.length ? side.problems[0].say + more : '';
  if (side.standing === 'blocked') return { label: '走不通', tone: 'bad', note };
  if (!side.used && side.country) return { label: '没有线路经过', tone: 'muted', note };
  if (side.problems.length) return { label: '还差一格', tone: 'warn', note };
  return { label: '设好了', tone: 'good', note: side.procedures.length && side.procedures.every((entry) => !entry.required) ? '不用立清关单' : '' };
}
export const readingCount = (area: JurisdictionEntry) => resultLayers.filter((layer) => area.readings[layer].now).length;
