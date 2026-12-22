// 「供应商与采购」层级视图的行：照选定的分组次序把协议铺成一棵树，外加有合作还没协议的那几格。展开、换层级、键盘走行与有效期
// 迷你条的刻度也在这里，页面只负责画。纯函数，node:test 直接跑。

import { partyServiceCategoryCodes } from './presentation';
import {
  agreementHasTask,
  agreementStateWord,
  agreementWords,
  companyById,
  companyWords,
  readinessOf,
  serviceName,
  unitName,
  unitWords,
  type Cooperation,
  type SupplyAgreement,
  type SupplyNetwork,
  type SupplyTask,
} from './supplier-network';

export const treeDimensions = ['company', 'supplier', 'service', 'status'] as const;
export type TreeDimension = (typeof treeDimensions)[number];
export const treeDimensionLabels: Record<TreeDimension, string> = { company: '签约主体', supplier: '供应商', service: '采购服务', status: '协议状态' };
export const defaultTreeDimensions: readonly TreeDimension[] = ['company', 'supplier'];

/** 记在视图里的分组次序；认不出的词去掉，一层都不剩时回到缺省。 */
export function treeDimensionsOf(text: string): TreeDimension[] {
  const known = [...new Set(text.split(','))].filter((d): d is TreeDimension => (treeDimensions as readonly string[]).includes(d));
  return known.length ? known : [...defaultTreeDimensions];
}

/** 把一层放到第 at 个空位（0 是最前）；已经在里面的是换位置。 */
export function placeTreeDimension(dimensions: readonly TreeDimension[], dimension: TreeDimension, at: number): TreeDimension[] {
  const was = dimensions.indexOf(dimension);
  const rest = dimensions.filter((d) => d !== dimension);
  rest.splice(was >= 0 && was < at ? at - 1 : at, 0, dimension);
  return rest;
}

/** 有合作关系而没有在用协议的一对双方。 */
export interface Vacancy {
  cooperation: Cooperation;
  /** 以前签过，如今都结束了。 */
  hadAgreements: boolean;
}

interface RowPlace {
  key: string;
  level: number;
  /** 上面各层后面还有没有同级行，画竖线用；顶层不画。 */
  guides: boolean[];
  last: boolean;
  position: number;
  siblings: number;
  /** 这一行在哪家签约主体之下，拖放按它认落点；没按主体分组时为空。 */
  companyId: string;
  supplierId: string;
}
export interface GroupSummary {
  agreements: number;
  /** 其中已结束的，勾了「显示已结束」才会有。 */
  ended: number;
  suppliers: number;
  due: number;
  lapsed: number;
  ready: number;
  earliestEnd?: string;
}
export type TreeRow = RowPlace &
  (
    | { kind: 'group'; dimension: TreeDimension; id: string; open: boolean; summary: GroupSummary }
    | { kind: 'agreement'; agreement: SupplyAgreement; open: boolean }
    | { kind: 'plan'; agreement: SupplyAgreement; plan: string }
    | { kind: 'vacancy'; vacancy: Vacancy }
    /** 一家还没有供应商的主体，留着它才有地方落。 */
    | { kind: 'bare' }
  );

export interface TreeFilter {
  companyId: string;
  task: SupplyTask | '';
  phrase: string;
  /** 连已结束的版本一起列。 */
  ended: boolean;
}

type Item = { kind: 'agreement'; agreement: SupplyAgreement } | { kind: 'vacancy'; vacancy: Vacancy };
const itemCompany = (i: Item) => (i.kind === 'agreement' ? i.agreement.companyId : i.vacancy.cooperation.companyId);
const itemSupplier = (i: Item) => (i.kind === 'agreement' ? i.agreement.supplierId : i.vacancy.cooperation.supplierId);

export function visibleAgreements(network: SupplyNetwork, filter: TreeFilter): SupplyAgreement[] {
  const phrase = filter.phrase.trim().toLowerCase();
  return network.agreements.filter(
    (a) =>
      (filter.ended || !a.ended || filter.task === 'stray') &&
      (!filter.companyId || a.companyId === filter.companyId) &&
      (!filter.task || agreementHasTask(network, a, filter.task)) &&
      (!phrase || agreementWords(network, a).includes(phrase)),
  );
}

export function visibleVacancies(network: SupplyNetwork, filter: TreeFilter): Vacancy[] {
  if (filter.task && filter.task !== 'cooperation') return [];
  const phrase = filter.phrase.trim().toLowerCase();
  return [...network.cooperations.values()].flatMap((cooperation) => {
    const { supplierId, companyId, state } = cooperation;
    if (state === 'NONE' || state === 'ENDED' || (filter.task && state !== 'CANDIDATE')) return [];
    if (filter.companyId && companyId !== filter.companyId) return [];
    if (phrase && !(unitWords(network, supplierId) + '\n' + companyWords(network, companyId)).includes(phrase)) return [];
    const own = network.agreements.filter((a) => a.supplierId === supplierId && a.companyId === companyId);
    return own.some((a) => !a.ended) ? [] : [{ cooperation, hadAgreements: own.length > 0 }];
  });
}

const vacancyStatus = '没有在用的协议';
const statusOrder = ['已退回', '待审批', '待发布', '即将到期', '已到期', '已生效', '待生效', '已终止', '已替代', '待核对', vacancyStatus];

function groupIds(item: Item, dimension: TreeDimension, network: SupplyNetwork): string[] {
  if (dimension === 'company') return [itemCompany(item)];
  if (dimension === 'supplier') return [itemSupplier(item)];
  if (dimension === 'status') return [item.kind === 'agreement' ? agreementStateWord(item.agreement) : vacancyStatus];
  // 一份协议买几种服务，就在几种服务下各列一次：按服务找的人不该因为它排在第二项而漏看。
  const services = item.kind === 'agreement' ? item.agreement.services : (network.units.get(itemSupplier(item))?.party?.serviceCategories ?? []);
  return services.length ? [...services] : [''];
}

function groupOrder(dimension: TreeDimension, network: SupplyNetwork) {
  const rank = (list: readonly string[], id: string) => {
    const at = list.indexOf(id);
    return at < 0 ? list.length : at;
  };
  if (dimension === 'company') {
    const ids = network.companies.map((c) => c.entityId);
    return (a: string, b: string) => rank(ids, a) - rank(ids, b);
  }
  if (dimension === 'supplier') return (a: string, b: string) => unitName(network, a).localeCompare(unitName(network, b), 'zh-CN', { numeric: true });
  const list: readonly string[] = dimension === 'status' ? statusOrder : partyServiceCategoryCodes;
  return (a: string, b: string) => rank(list, a) - rank(list, b);
}

export function treeGroupLabel(network: SupplyNetwork, dimension: TreeDimension, id: string): string {
  if (dimension === 'company') return companyById(network, id)?.name ?? (id || '没有登记签约主体');
  if (dimension === 'supplier') return network.units.get(id)?.name ?? (id || '没有登记供应商');
  if (dimension === 'service') return serviceName(id);
  return id;
}

export function groupSummaryOf(agreements: readonly SupplyAgreement[], suppliers: number): GroupSummary {
  const ends = agreements.flatMap((a) => (a.endsAt && !a.ended && !a.lapsed ? [a.endsAt] : [])).sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    agreements: agreements.length,
    ended: agreements.filter((a) => a.ended).length,
    suppliers,
    due: agreements.filter((a) => a.due).length,
    lapsed: agreements.filter((a) => a.lapsed).length,
    ready: agreements.filter((a) => !a.ended && readinessOf(a.steps).state === 'ready').length,
    earliestEnd: ends[0],
  };
}

/** 先到期的在前，长期有效的在最后。 */
export const byEnd = (a: SupplyAgreement, b: SupplyAgreement) =>
  (a.endsAt ? Date.parse(a.endsAt) : Infinity) - (b.endsAt ? Date.parse(b.endsAt) : Infinity) || a.key.localeCompare(b.key, 'en', { numeric: true });

export function treeRowsOf(
  network: SupplyNetwork,
  filter: TreeFilter,
  dimensions: readonly TreeDimension[],
  /** 收起的分组；没列在里面的都展开。 */
  closed: ReadonlySet<string>,
  /** 展开到价格表的协议行。 */
  opened: ReadonlySet<string>,
): TreeRow[] {
  const agreements = visibleAgreements(network, filter);
  const vacancies = visibleVacancies(network, filter);
  const items: Item[] = [...agreements.map((agreement) => ({ kind: 'agreement' as const, agreement })), ...vacancies.map((vacancy) => ({ kind: 'vacancy' as const, vacancy }))];
  const rows: TreeRow[] = [];
  const walk = (list: Item[], depth: number, path: string, level: number, guides: boolean[], companyId: string, supplierId: string) => {
    const dimension = dimensions[depth];
    if (dimension === undefined) {
      const own = list.flatMap((i) => (i.kind === 'agreement' ? [i.agreement] : [])).sort(byEnd);
      const open = list.flatMap((i) => (i.kind === 'vacancy' ? [i.vacancy] : []));
      const siblings = own.length + open.length;
      own.forEach((agreement, i) => {
        const last = i === siblings - 1;
        const key = path + '/' + agreement.key;
        const expanded = opened.has(key) && agreement.plans.length > 0;
        const place = { level, guides, companyId, supplierId };
        rows.push({ ...place, kind: 'agreement', key, last, position: i + 1, siblings, agreement, open: expanded });
        if (expanded)
          agreement.plans.forEach((plan, j) =>
            rows.push({
              ...place,
              kind: 'plan',
              key: key + '/' + plan,
              level: level + 1,
              guides: [...guides, !last],
              last: j === agreement.plans.length - 1,
              position: j + 1,
              siblings: agreement.plans.length,
              agreement,
              plan,
            }),
          );
      });
      open.forEach((vacancy, i) =>
        rows.push({ kind: 'vacancy', key: path + '/none:' + vacancy.cooperation.supplierId + ':' + vacancy.cooperation.companyId, level, guides, last: own.length + i === siblings - 1, position: own.length + i + 1, siblings, companyId, supplierId, vacancy }),
      );
      return;
    }
    const groups = new Map<string, Item[]>();
    // 没有供应商的主体也摆出来：它是拖放的落点，也是给它找第一家供应商的地方。
    if (dimension === 'company' && depth === 0 && !filter.task && dimensions.includes('supplier'))
      for (const company of network.companies)
        if (!company.closed && (!filter.companyId || filter.companyId === company.entityId) && (!filter.phrase.trim() || companyWords(network, company.entityId).includes(filter.phrase.trim().toLowerCase())))
          groups.set(company.entityId, []);
    for (const item of list)
      for (const id of groupIds(item, dimension, network)) {
        const group = groups.get(id);
        if (group) group.push(item);
        else groups.set(id, [item]);
      }
    const ids = [...groups.keys()].sort(groupOrder(dimension, network));
    ids.forEach((id, i) => {
      const group = groups.get(id)!;
      const key = path + '/' + dimension + ':' + id;
      const last = i === ids.length - 1;
      const open = !closed.has(key);
      const company = dimension === 'company' ? id : companyId;
      const supplier = dimension === 'supplier' ? id : supplierId;
      rows.push({
        kind: 'group',
        key,
        level,
        guides,
        last,
        position: i + 1,
        siblings: ids.length,
        companyId: company,
        supplierId: supplier,
        dimension,
        id,
        open,
        summary: groupSummaryOf(group.flatMap((x) => (x.kind === 'agreement' ? [x.agreement] : [])), new Set(group.map(itemSupplier)).size),
      });
      if (!open) return;
      const inner = level === 0 ? [] : [...guides, !last];
      if (group.length) walk(group, depth + 1, key, level + 1, inner, company, supplier);
      else rows.push({ kind: 'bare', key: key + '/none:', level: level + 1, guides: inner, last: true, position: 1, siblings: 1, companyId: company, supplierId: supplier });
    });
  };
  walk(items, 0, '', 0, [], '', '');
  return rows;
}

/**
 * 整棵树上能展开的行：分组，和选了价格表的协议。不看眼下筛着什么——「全部」收起之后换一家主体、去掉筛选，不该又冒出一片展开的。
 */
export function foldableKeys(network: SupplyNetwork, dimensions: readonly TreeDimension[]): { groups: string[]; agreements: string[] } {
  const rows = treeRowsOf(network, { companyId: '', task: '', phrase: '', ended: true }, dimensions, new Set(), new Set());
  return {
    groups: rows.flatMap((r) => (r.kind === 'group' ? [r.key] : [])),
    agreements: rows.flatMap((r) => (r.kind === 'agreement' && rowExpandable(r) ? [r.key] : [])),
  };
}

/**
 * 眼下列着的行里还有没有展开着的。展开与收起共用一个按钮，有一处开着就给「全部收起」，都收着才给「全部展开」：
 * 收起之后逐家点开看，看完要的多半是再收起来。
 */
export const anyRowOpen = (rows: readonly TreeRow[]) => rows.some((r) => rowOpen(r));

/** 全部收起之后光标落在原来那一行的最外层上，不跟着藏起来的行一起丢。 */
export function outermostKey(rows: readonly TreeRow[], current: string | null): string | null {
  for (let i = rows.findIndex((r) => r.key === current); i >= 0; i--) if (rows[i].level === 0) return rows[i].key;
  return null;
}

// ── 选中与键盘 ──────────────────────────────────────────────

/** 右栏里开着的那一样。segment 是服务覆盖里的一格，编号见 supplier-coverage.ts 的 segmentId。 */
export type SupplySelection = { kind: 'agreement' | 'supplier' | 'company' | 'plan' | 'segment'; id: string };

/** 点开一行在右栏看什么；服务、状态这类分组没有自己的资料。 */
export function rowSelection(row: TreeRow): SupplySelection | null {
  if (row.kind === 'agreement') return { kind: 'agreement', id: row.agreement.key };
  if (row.kind === 'plan') return { kind: 'plan', id: row.plan };
  if (row.kind === 'group' && (row.dimension === 'company' || row.dimension === 'supplier') && row.id) return { kind: row.dimension, id: row.id };
  return null;
}
export const selectionText = (s: SupplySelection | null) => (s ? s.kind + ':' + s.id : null);
export function selectionOf(text: string | null): SupplySelection | null {
  const at = text?.indexOf(':') ?? -1;
  if (!text || at < 0) return null;
  const kind = text.slice(0, at);
  return ['agreement', 'supplier', 'company', 'plan', 'segment'].includes(kind) ? { kind: kind as SupplySelection['kind'], id: text.slice(at + 1) } : null;
}

export const rowExpandable = (row: TreeRow) => row.kind === 'group' || (row.kind === 'agreement' && row.agreement.plans.length > 0);
export const rowOpen = (row: TreeRow) => (row.kind === 'group' || row.kind === 'agreement') && row.open;

export type TreeStep = { focus: string } | { toggle: TreeRow } | null;
/** 方向键照树的惯例走：→ 先展开、再进下一层，← 先收起、再回上一层。到头不绕回。 */
export function treeStep(rows: readonly TreeRow[], current: string | null, key: string, page = 10): TreeStep {
  if (!rows.length) return null;
  const at = current === null ? -1 : rows.findIndex((r) => r.key === current);
  const to = (index: number): TreeStep => ({ focus: rows[Math.max(0, Math.min(rows.length - 1, index))].key });
  if (key === 'Home') return to(0);
  if (key === 'End') return to(rows.length - 1);
  if (at < 0) return key.startsWith('Arrow') || key.startsWith('Page') ? to(key === 'ArrowUp' ? rows.length - 1 : 0) : null;
  if (key === 'ArrowDown') return to(at + 1);
  if (key === 'ArrowUp') return to(at - 1);
  if (key === 'PageDown') return to(at + page);
  if (key === 'PageUp') return to(at - page);
  const row = rows[at];
  if (key === 'ArrowRight') {
    if (rowExpandable(row) && !rowOpen(row)) return { toggle: row };
    return rows[at + 1] && rows[at + 1].level > row.level ? to(at + 1) : null;
  }
  if (key === 'ArrowLeft') {
    if (rowExpandable(row) && rowOpen(row)) return { toggle: row };
    for (let i = at - 1; i >= 0; i--) if (rows[i].level < row.level) return to(i);
  }
  return null;
}

// ── 有效期迷你条 ────────────────────────────────────────────

const day = 86400000;
export interface LifeScale {
  from: number;
  to: number;
}
/** 全表共用一把刻度，长短才比得出来。往前至多带一年、往后至多三年：一份十年的老协议不该把别的都压成一个点。 */
export function lifeScaleOf(agreements: readonly SupplyAgreement[], now: number): LifeScale {
  const starts = agreements.map((a) => Date.parse(a.startsAt)).filter(Number.isFinite);
  const ends = agreements.flatMap((a) => (a.endsAt ? [Date.parse(a.endsAt)] : [])).filter(Number.isFinite);
  return {
    from: Math.max(now - 365 * day, Math.min(now - 30 * day, ...starts)),
    to: Math.min(now + 1095 * day, Math.max(now + 365 * day, ...ends) + 30 * day),
  };
}
export const lifePercent = (scale: LifeScale, at: number) => Math.round(Math.max(0, Math.min(1, (at - scale.from) / (scale.to - scale.from))) * 1000) / 10;
export function lifeBarOf(scale: LifeScale, a: Pick<SupplyAgreement, 'startsAt' | 'endsAt'>): { left: number; right: number } {
  return { left: lifePercent(scale, Date.parse(a.startsAt)), right: Math.round((100 - (a.endsAt ? lifePercent(scale, Date.parse(a.endsAt)) : 100)) * 10) / 10 };
}
