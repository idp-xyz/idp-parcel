// 「供应商与采购」关系图的点与线：签约主体、供应商、采购协议、采购价格表各占一列，一份协议串起一条链；链断在哪，那里就摆一个待办的
// 虚线框。点落在哪一行、选中一处亮哪几条链、方向键怎么走都在这里，页面只按宽度画。纯函数，node:test 直接跑。

import { byName, supplierPool } from './supplier-coverage';
import {
  companyById,
  companyWords,
  cooperationBetween,
  cooperationStep,
  unitName,
  untilText,
  type Cooperation,
  type SupplyAgreement,
  type SupplyNetwork,
} from './supplier-network';
import { visibleAgreements, visibleVacancies, type SupplySelection, type TreeFilter, type Vacancy } from './supplier-tree';

export type GraphColumn = 0 | 1 | 2 | 3;
export const graphColumnNames: readonly string[] = ['签约主体', '供应商', '采购协议', '采购价格表'];
/** 各列一个点的高。 */
export const graphNodeHeights: readonly number[] = [52, 44, 44, 28];

interface Place {
  /** 点得开的写成 selectionText 的样子，待办的以 none: 开头。 */
  id: string;
  column: GraphColumn;
  /** 中心线离图顶多远。 */
  y: number;
  /** 在这一列里第几个、共几个，读屏用。 */
  position: number;
  siblings: number;
}
export type GraphNode = Place &
  (
    | {
        kind: 'company';
        companyId: string;
        suppliers: number;
        /** 名下的供应商从哪到哪。图高过窗口时，这一段在眼前主体就在眼前。 */
        from: number;
        to: number;
      }
    | {
        kind: 'supplier';
        supplierId: string;
        /** 办它的事先按哪家主体填：只连着一家的是那家，连着几家的是等着确认的那家，都不是为空。 */
        companyId: string;
        waiting: boolean;
      }
    | { kind: 'agreement'; agreement: SupplyAgreement }
    | {
        kind: 'plan';
        plan: string;
        /** 差在哪；空串是已发布，null 是没读到。 */
        note: string | null;
      }
    | { kind: 'todo'; todo: 'cooperate'; companyId: string }
    | { kind: 'todo'; todo: 'agreement'; vacancy: Vacancy }
    | { kind: 'todo'; todo: 'pricing'; agreement: SupplyAgreement }
  );
type Unplaced<T> = T extends unknown ? Omit<T, 'position' | 'siblings'> : never;

/** 线的样子：不写是接上了的；next 等日子到或在走审批，todo 连着待办，warn 差一步，past 已经结束。 */
export type GraphTone = 'next' | 'todo' | 'warn' | 'past';
export interface GraphEdge {
  key: string;
  from: string;
  to: string;
  tone?: GraphTone;
  /** 指着这条线时说的那一句。 */
  text: string;
  /** 图例里那几个字，只有 warn 有。 */
  gap?: string;
}

export interface SupplyGraph {
  nodes: ReadonlyMap<string, GraphNode>;
  /** 四列，各按从上到下。 */
  columns: readonly (readonly GraphNode[])[];
  edges: readonly GraphEdge[];
  /** 每条链从左到右经过哪几个点。 */
  strands: readonly (readonly string[])[];
  height: number;
  /** 眼下没有合作的供应商从哪一行起。 */
  apartFrom?: number;
}

const rowHeight = 50;
const planStep = 34;
const pad = 8;
const blockGap = 8;
const companyStep = graphNodeHeights[0] + 12;
/** 滚动中两家主体擦身而过时，至少还隔着的这么多。 */
const companyClear = graphNodeHeights[0] + 4;
const apartHeading = 34;

export const edgeKey = (from: string, to: string) => from + '\u0000' + to;
const live = (c: Cooperation) => c.state === 'EFFECTIVE' || c.state === 'SCHEDULED' || c.state === 'CANDIDATE';

/** 挨得太近的推开到 step，各自尽量留在想去的地方；整排不出 first 到 last，摆不下时先保住上面。 */
export function spreadOut(wanted: readonly number[], step: number, first: number, last = Infinity): number[] {
  // 减掉各自该隔开的距离后，要的就是一列不下降的数里离原位最近的那一列：后一组比前一组小就并起来取平均。
  const groups: { sum: number; count: number }[] = [];
  wanted.forEach((at, i) => {
    let group = { sum: at - i * step, count: 1 };
    for (let before = groups[groups.length - 1]; before && before.sum / before.count > group.sum / group.count; before = groups[groups.length - 1]) {
      groups.pop();
      group = { sum: before.sum + group.sum, count: before.count + group.count };
    }
    groups.push(group);
  });
  const end = last - (wanted.length - 1) * step;
  return groups.flatMap((g) => Array.from({ length: g.count }, () => Math.max(first, Math.min(end, g.sum / g.count)))).map((base, i) => base + i * step);
}

export function supplyGraphOf(network: SupplyNetwork, filter: TreeFilter): SupplyGraph {
  const order = new Map(network.companies.map((c, i) => [c.entityId, i]));
  const rank = (companyId: string) => order.get(companyId) ?? order.size;
  const named = byName(network);
  const shortOf = (companyId: string) => companyById(network, companyId)?.short ?? companyId;

  interface Block {
    supplierId: string;
    agreements: SupplyAgreement[];
    vacancies: Vacancy[];
  }
  const blocks = new Map<string, Block>();
  const blockOf = (supplierId: string) => {
    const block = blocks.get(supplierId) ?? { supplierId, agreements: [], vacancies: [] };
    blocks.set(supplierId, block);
    return block;
  };
  for (const a of visibleAgreements(network, filter)) blockOf(a.supplierId).agreements.push(a);
  for (const v of visibleVacancies(network, filter)) blockOf(v.cooperation.supplierId).vacancies.push(v);
  const buyersOf = (b: Block) => [...new Set([...b.agreements.map((a) => a.companyId), ...b.vacancies.map((v) => v.cooperation.companyId)])].sort((x, y) => rank(x) - rank(y));

  const linked = new Set([...blocks.values()].flatMap(buyersOf));
  const phrase = filter.phrase.trim().toLowerCase();
  // 还没有供应商的主体也摆出来，它正是要从那里拉出第一条线的。
  const bare = network.companies.filter(
    (c) => !filter.task && !c.closed && !linked.has(c.entityId) && (!filter.companyId || filter.companyId === c.entityId) && (!phrase || companyWords(network, c.entityId).includes(phrase)),
  );
  // 同一家主体的供应商挨在一起，几家共用的落在它们之间，线才少交叉。
  const rows: ({ rank: number } & ({ block: Block } | { companyId: string }))[] = [
    ...[...blocks.values()].map((block) => {
      const ranks = buyersOf(block).map(rank);
      return { rank: ranks.reduce((sum, r) => sum + r, 0) / ranks.length, block };
    }),
    ...bare.map((c) => ({ rank: rank(c.entityId), companyId: c.entityId })),
  ].sort((a, b) => a.rank - b.rank || Number('companyId' in a) - Number('companyId' in b) || ('block' in a && 'block' in b ? named(a.block.supplierId, b.block.supplierId) : 0));

  const nodes = new Map<string, Unplaced<GraphNode>>();
  const edges = new Map<string, GraphEdge>();
  const strands: string[][] = [];
  const link = (from: string, to: string, edge: Omit<GraphEdge, 'key' | 'from' | 'to'>) => {
    const key = edgeKey(from, to);
    if (!edges.has(key)) edges.set(key, { key, from, to, ...edge });
  };
  let y = pad;

  for (const row of rows) {
    if ('companyId' in row) {
      const { companyId } = row;
      const id = 'none:cooperate:' + companyId;
      nodes.set(id, { kind: 'todo', todo: 'cooperate', id, column: 1, y: y + rowHeight / 2, companyId });
      strands.push(['company:' + companyId, id]);
      link('company:' + companyId, id, { tone: 'todo', text: shortOf(companyId) + ' 还没有供应商' });
      y += rowHeight + blockGap;
      continue;
    }
    const { supplierId, agreements, vacancies } = row.block;
    const self = 'supplier:' + supplierId;
    const top = y;
    const buyers = buyersOf(row.block);
    for (const companyId of buyers) {
      const buyer = 'company:' + companyId;
      const own = agreements.filter((a) => a.companyId === companyId);
      const open = vacancies.find((v) => v.cooperation.companyId === companyId);
      const cooperation = cooperationBetween(network, supplierId, companyId);
      const step = cooperationStep(cooperation);
      // 名下只剩已经结束的协议时，合作断了不是等人办的事。
      const running = !!open || own.some((a) => !a.ended);
      const tone = cooperation.state === 'EFFECTIVE' ? undefined : cooperation.state === 'SCHEDULED' ? 'next' : running ? 'warn' : 'past';
      link(buyer, self, { tone, text: `${unitName(network, supplierId)} 与 ${shortOf(companyId)}：${step.text}`, gap: tone === 'warn' ? step.gap : undefined });
      own.sort((a, b) => a.record.objectId.localeCompare(b.record.objectId, 'en', { numeric: true }) || Date.parse(a.startsAt) - Date.parse(b.startsAt));
      for (const a of own) {
        const id = 'agreement:' + a.key;
        // 几份协议共用的价格表只在头一份旁边摆一次，后面的把线拉过去。
        const fresh = a.plans.filter((plan) => !nodes.has('plan:' + plan));
        const height = Math.max(rowHeight, fresh.length * planStep + 8);
        const middle = y + height / 2;
        nodes.set(id, { kind: 'agreement', id, column: 2, y: middle, agreement: a });
        const late = a.lapsed || (!a.draft && !a.ended && a.state !== '已生效' && a.state !== '待生效');
        link(self, id, {
          tone: a.ended ? 'past' : late ? 'warn' : a.draft || a.state === '待生效' ? 'next' : undefined,
          text: `${a.record.objectId} ${a.record.version}：${untilText(a)}`,
          gap: late ? '协议' + a.state : undefined,
        });
        const chain = [buyer, self, id];
        a.plans.forEach((plan) => {
          const planId = 'plan:' + plan;
          const at = fresh.indexOf(plan);
          const note = a.planNotes ? a.planNotes[a.plans.indexOf(plan)] : null;
          if (at >= 0) nodes.set(planId, { kind: 'plan', id: planId, column: 3, y: middle + (at - (fresh.length - 1) / 2) * planStep, plan, note });
          else {
            const known = nodes.get(planId);
            // 业务范围各份协议不同，一份对得上、另一份对不上的，点上说对不上的那句。
            if (known?.kind === 'plan') known.note = known.note || note;
          }
          link(id, planId, {
            tone: a.ended ? 'past' : note ? 'warn' : undefined,
            text: plan.split('@')[0] + '：' + (note === null ? '没核对' : note || '已发布'),
            gap: note && !a.ended ? '价格表没配好' : undefined,
          });
          strands.push([...chain, planId]);
        });
        if (!a.plans.length && !a.ended) {
          const none = 'none:pricing:' + a.key;
          nodes.set(none, { kind: 'todo', todo: 'pricing', id: none, column: 3, y: middle, agreement: a });
          link(id, none, { tone: 'warn', text: '还没选采购价格表', gap: '没选价格表' });
          strands.push([...chain, none]);
        } else if (!a.plans.length) strands.push(chain);
        y += height;
      }
      if (open) {
        const none = 'none:agreement:' + supplierId + ':' + companyId;
        nodes.set(none, { kind: 'todo', todo: 'agreement', id: none, column: 2, y: y + rowHeight / 2, vacancy: open });
        link(self, none, { tone: 'todo', text: open.hadAgreements ? '没有在用的协议' : '还没有协议' });
        strands.push([buyer, self, none]);
        y += rowHeight;
      }
    }
    const waiting = buyers.filter((id) => cooperationBetween(network, supplierId, id).state === 'CANDIDATE');
    nodes.set(self, {
      kind: 'supplier',
      id: self,
      column: 1,
      y: (top + y) / 2,
      supplierId,
      companyId: filter.companyId || (buyers.length === 1 ? buyers[0] : waiting.length === 1 ? waiting[0] : ''),
      waiting: waiting.length > 0,
    });
    y += blockGap;
  }

  // 眼下和谁都没有合作的供应商排在最下面：新登记的一家要拉的第一条线，另一头得有它。筛着主体或待办时只看连着的。
  const apart =
    filter.companyId || filter.task
      ? []
      : supplierPool(network, filter).filter(
          ({ supplierId }) =>
            !blocks.has(supplierId) && !network.companies.some((c) => live(cooperationBetween(network, supplierId, c.entityId))) && !network.agreements.some((a) => !a.ended && a.supplierId === supplierId),
        );
  if (apart.length) y += blockGap;
  const apartFrom = apart.length ? y : undefined;
  if (apart.length) y += apartHeading;
  for (const { supplierId } of apart) {
    const id = 'supplier:' + supplierId;
    nodes.set(id, { kind: 'supplier', id, column: 1, y: y + rowHeight / 2, supplierId, companyId: '', waiting: false });
    strands.push([id]);
    y += rowHeight;
  }

  // 主体停在自己那几家供应商的正中。
  const buyers = [...new Set([...linked, ...bare.map((c) => c.entityId)])]
    .map((companyId) => {
      const ends = [...edges.values()].filter((e) => e.from === 'company:' + companyId).map((e) => nodes.get(e.to)!);
      const at = ends.map((n) => n.y);
      return { companyId, suppliers: ends.filter((n) => n.kind === 'supplier').length, middle: at.reduce((sum, v) => sum + v, 0) / at.length, from: Math.min(...at), to: Math.max(...at) };
    })
    .sort((a, b) => a.middle - b.middle || rank(a.companyId) - rank(b.companyId));
  const half = graphNodeHeights[0] / 2;
  const middles = spreadOut(buyers.map((b) => b.middle), companyStep, pad + half).map(Math.round);
  buyers.forEach(({ companyId, suppliers, from, to }, i) => {
    const id = 'company:' + companyId;
    nodes.set(id, { kind: 'company', id, column: 0, y: middles[i], companyId, suppliers, from: Math.min(from, middles[i]) - half, to: Math.max(to, middles[i]) + half });
  });
  const height = Math.max(y, (middles[middles.length - 1] ?? 0) + half) + pad;

  const columns = graphColumnNames.map((_, column) => {
    const own = [...nodes.values()].filter((n) => n.column === column).sort((a, b) => a.y - b.y);
    return own.map((n, i) => ({ ...n, position: i + 1, siblings: own.length }) as GraphNode);
  });
  return { nodes: new Map(columns.flat().map((n) => [n.id, n])), columns, edges: [...edges.values()], strands, height, apartFrom };
}

/** 点开、右键、按键说的是谁。待办的框替它缺着的那一环说话：缺协议的是那对双方，缺价格表的是那份协议。 */
export function graphSubject(node: GraphNode): { selection: SupplySelection | null; companyId: string } {
  const of = (kind: SupplySelection['kind'], id: string, companyId = '') => ({ selection: id ? { kind, id } : null, companyId });
  if (node.kind === 'company') return of('company', node.companyId);
  if (node.kind === 'supplier') return of('supplier', node.supplierId, node.companyId);
  if (node.kind === 'plan') return of('plan', node.plan);
  if (node.kind === 'agreement' || node.todo === 'pricing') return of('agreement', node.agreement.key);
  if (node.todo === 'cooperate') return of('company', node.companyId);
  return of('supplier', node.vacancy.cooperation.supplierId, node.vacancy.cooperation.companyId);
}

export interface GraphChain {
  nodes: ReadonlySet<string>;
  edges: ReadonlySet<string>;
}
/** 经过这一处的每条链，从主体到价格表。图上没有它时答 null。 */
export function chainOf(graph: SupplyGraph, id: string | null): GraphChain | null {
  if (id === null || !graph.nodes.has(id)) return null;
  const nodes = new Set([id]);
  const edges = new Set<string>();
  for (const strand of graph.strands)
    if (strand.includes(id))
      strand.forEach((at, i) => {
        nodes.add(at);
        if (i) edges.add(edgeKey(strand[i - 1], at));
      });
  return { nodes, edges };
}

/** 上下在同一列里走，左右沿着线换列：往右到最上面那一个，往左到离得最近的那一个。到头不绕回；那一侧没有线时答 null。 */
export function graphStep(graph: SupplyGraph, current: string | null, key: string, page = 8): string | null {
  const at = current === null ? undefined : graph.nodes.get(current);
  const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity };
  if (!at) return key in moves || key === 'ArrowLeft' || key === 'ArrowRight' ? ((graph.columns[1][0] ?? graph.columns[0][0])?.id ?? null) : null;
  if (key in moves) {
    const column = graph.columns[at.column];
    return column[Math.max(0, Math.min(column.length - 1, at.position - 1 + moves[key]))].id;
  }
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  const ends = graph.edges.flatMap((e) => (key === 'ArrowRight' ? (e.from === at.id ? [e.to] : []) : e.to === at.id ? [e.from] : [])).map((id) => graph.nodes.get(id)!);
  const far = (n: GraphNode) => (key === 'ArrowRight' ? n.y : Math.abs(n.y - at.y));
  return ends.sort((a, b) => far(a) - far(b))[0]?.id ?? null;
}

/** 图例只说眼前画着的。差一步的有好几种，差的是哪几样照实写出来。 */
export function graphLegend(graph: SupplyGraph): { tone: GraphTone; label: string }[] {
  const has = (tone: GraphTone) => graph.edges.some((e) => e.tone === tone);
  const gaps = [...new Set(graph.edges.flatMap((e) => (e.gap ? [e.gap] : [])))];
  return [
    ...(gaps.length ? [{ tone: 'warn' as const, label: gaps.slice(0, 3).join('、') + (gaps.length > 3 ? '等' : '') }] : []),
    ...(has('next') ? [{ tone: 'next' as const, label: '还没生效' }] : []),
    ...(has('past') ? [{ tone: 'past' as const, label: '已结束' }] : []),
  ];
}

// ── 摆在屏上 ────────────────────────────────────────────────

const columnShares: readonly { share: number; min: number; max: number }[] = [
  { share: 0.145, min: 108, max: 190 },
  { share: 0.155, min: 132, max: 230 },
  { share: 0.26, min: 170, max: 380 },
  { share: 0.19, min: 126, max: 250 },
];
/** 列间至少留这么宽，线才看得出是从哪拐过去的。 */
const columnGap = 24;
export const graphMinWidth = columnShares.reduce((sum, c) => sum + c.min, columnGap * 3);

/** 四列各从哪起、多宽，余下的匀给列间；窄过最小宽度时按最小宽度排，左右滚着看。 */
export function graphColumnsOf(width: number): { width: number; columns: { x: number; width: number }[] } {
  const total = Math.max(graphMinWidth, Math.floor(width));
  const widths = columnShares.map((c) => Math.round(Math.max(c.min, Math.min(c.max, total * c.share))));
  const gap = (total - widths.reduce((sum, w) => sum + w, 0)) / 3;
  let x = 0;
  return {
    width: total,
    columns: widths.map((w) => {
      const column = { x: Math.round(x), width: w };
      x += w + gap;
      return column;
    }),
  };
}

type CompanyNode = Extract<GraphNode, { kind: 'company' }>;

/**
 * 图高过窗口时，主体停在窗口里不跟着滚走，不然翻过第一屏，线就不知道是从谁那里来的。答每家停在窗口里多高（中心线离列头下沿），
 * 按它在图上的位置等比缩过来；窗口矮到摆不下时答 null，照图上的位置画。
 */
export function companyStops(graph: SupplyGraph, height: number): ReadonlyMap<string, number> | null {
  const companies = graph.columns[0];
  const half = graphNodeHeights[0] / 2;
  if (height <= 0 || companies.length * companyStep + pad > height) return null;
  const scale = Math.min(1, height / graph.height);
  const stops = spreadOut(companies.map((n) => n.y * scale), companyStep, pad + half, height - pad - half);
  return new Map(companies.map((n, i) => [n.id, Math.round(stops[i])]));
}

/** 主体可以停留的那一段。上下相邻的两家，下面那家不比上面的先走、上面那家不比下面的后到，滚动中才不会叠在一起。 */
export function companyRails(graph: SupplyGraph): ReadonlyMap<string, { from: number; to: number }> {
  const companies = graph.columns[0] as readonly CompanyNode[];
  const rails = companies.map((n) => ({ from: n.from, to: n.to }));
  for (let i = 1; i < rails.length; i++) rails[i].to = Math.min(graph.height, Math.max(rails[i].to, rails[i - 1].to + companyClear));
  for (let i = rails.length - 2; i >= 0; i--) rails[i].from = Math.max(0, Math.min(rails[i].from, rails[i + 1].from - companyClear));
  return new Map(companies.map((n, i) => [n.id, rails[i]]));
}

/** 滚到 top 时主体的中心线在图上哪里；与样式里 position: sticky 停的是同一处，线才接得上。 */
export function companyAt(rail: { from: number; to: number }, stop: number, top: number): number {
  const half = graphNodeHeights[0] / 2;
  return Math.max(rail.from + half, Math.min(rail.to - half, top + stop));
}

export interface WireEnd {
  x: number;
  y: number;
  /** 线从这一头往哪边出去：1 往右，-1 往左。 */
  toward: 1 | -1;
}
export function wirePath(a: WireEnd, b: WireEnd): string {
  const bend = Math.max(24, Math.abs(b.x - a.x) / 2);
  const n = (value: number) => Math.round(value * 10) / 10;
  return `M${n(a.x)} ${n(a.y)}C${n(a.x + a.toward * bend)} ${n(a.y)} ${n(b.x + b.toward * bend)} ${n(b.y)} ${n(b.x)} ${n(b.y)}`;
}
