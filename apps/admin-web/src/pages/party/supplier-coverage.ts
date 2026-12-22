// 「供应商与采购」服务覆盖视图的格子：每家签约主体在各物流环节用谁、哪些还没签约、没签约的有谁可承接。行先照一票货走的先后排，再是
// 一家负责多个环节的那几种；保险与其他有人登记或有人在用才列。纯函数，node:test 直接跑。
//
// 没签约只说这家主体在这个环节没有协议，不等于办不成事：整票交给全程服务商的，本来就不必另找。

import { endLabel } from './agreement-period';
import {
  companyById,
  companyWords,
  cooperationBetween,
  serviceName,
  unitName,
  unitWords,
  type Cooperation,
  type CooperationState,
  type SupplyAgreement,
  type SupplyCompany,
  type SupplyNetwork,
} from './supplier-network';
import { byEnd, visibleAgreements, type TreeFilter } from './supplier-tree';

export const legServices: readonly string[] = ['PICKUP_DRAYAGE', 'WAREHOUSING', 'CUSTOMS_BROKERAGE', 'AIR_LINEHAUL', 'OCEAN_LINEHAUL', 'ROAD_LINEHAUL', 'RAIL_LINEHAUL', 'LAST_MILE'];
export const wholeServices: readonly string[] = ['EXPRESS_POSTAL', 'CHANNEL_PROVIDER', 'END_TO_END'];
/** 其中从头到尾都由它负责的。渠道商转卖的是别家承运商的服务，管到哪个环节要看它卖的是什么，不算在内。 */
const throughServices: readonly string[] = ['EXPRESS_POSTAL', 'END_TO_END'];

/** 一格的编号，右栏的选中与键盘光标都按它认。 */
export const segmentId = (companyId: string, service: string) => companyId + '/' + service;
export function segmentPlace(id: string): { companyId: string; service: string } {
  const at = id.lastIndexOf('/');
  return { companyId: id.slice(0, at), service: id.slice(at + 1) };
}

export type CoverageFilter = Pick<TreeFilter, 'companyId' | 'task' | 'phrase'>;

export interface CoverageCell {
  id: string;
  companyId: string;
  service: string;
  /** 筛选之后列出来的，在用的在前。 */
  agreements: SupplyAgreement[];
  /** 有协议而被筛掉的份数：照没签约的画，会让人以为还缺供应商。 */
  hidden: number;
  /** 一份协议都没有时，可承接的供应商，离能签最近的在前。 */
  able: string[];
  /** 没有协议也没有可办的：主体停用了，或这一行是「未写明服务」。点不开。 */
  idle: boolean;
  /** 正筛着，而这一格与找的东西无关：退到后面，让找到的显出来。 */
  aside: boolean;
}
export interface CoverageRow {
  service: string;
  /** 列出来的主体里有没有哪家眼下有协议在用。 */
  covered: boolean;
  cells: CoverageCell[];
}
export interface CoverageColumn {
  companyId: string;
  /** 协议上写的主体在册上找不到时没有这一格；列还在，协议才不会从表上消失。 */
  company?: SupplyCompany;
  agreements: number;
  hidden: number;
  due: number;
  lapsed: number;
}
export interface Coverage {
  columns: CoverageColumn[];
  groups: { key: 'legs' | 'wholes' | 'others'; rows: CoverageRow[] }[];
}

const servicesOf = (a: SupplyAgreement) => (a.services.length ? a.services : ['']);
const inForce = (a: SupplyAgreement) => a.state === '已生效';
const rank = (a: SupplyAgreement) => (inForce(a) ? 0 : a.draft ? 2 : a.lapsed ? 3 : 1);
const byStanding = (a: SupplyAgreement, b: SupplyAgreement) => rank(a) - rank(b) || byEnd(a, b);
const collator = new Intl.Collator('zh-CN', { numeric: true });
export const byName = (network: SupplyNetwork) => (a: string, b: string) => collator.compare(unitName(network, a), unitName(network, b));

/** 哪些供应商可承接哪项服务：资料上登记了的，和已经有协议在用的（值为真）。停用的不算。 */
function ableSuppliers(network: SupplyNetwork): Map<string, Map<string, boolean>> {
  const able = new Map<string, Map<string, boolean>>();
  const add = (service: string, supplierId: string, used: boolean) => {
    const unit = network.units.get(supplierId);
    if (!service || !unit || unit.closed) return;
    const group = able.get(service) ?? new Map<string, boolean>();
    able.set(service, group.set(supplierId, used || !!group.get(supplierId)));
  };
  for (const unit of network.units.values()) for (const service of unit.party?.serviceCategories ?? []) add(service, unit.partyId, false);
  for (const a of network.agreements) if (inForce(a)) for (const service of a.services) add(service, a.supplierId, true);
  return able;
}

const nearness: Record<CooperationState, number> = { EFFECTIVE: 0, SCHEDULED: 1, CANDIDATE: 2, ENDED: 3, NONE: 4 };
/** 离能签最近的在前：先看和这家主体合作到哪一步，再看有没有主体正用着它。 */
function nearestFirst(network: SupplyNetwork, able: ReadonlyMap<string, boolean> | undefined, companyId: string): string[] {
  const own = companyById(network, companyId)?.partyId;
  const named = byName(network);
  return [...(able ?? [])]
    .filter(([id]) => id !== own)
    .map(([id, used]) => ({ id, far: nearness[cooperationBetween(network, id, companyId).state] * 2 + Number(!used) }))
    .sort((a, b) => a.far - b.far || named(a.id, b.id))
    .map(({ id }) => id);
}

export function coverageOf(network: SupplyNetwork, filter: CoverageFilter): Coverage {
  // 找没办结的审批稿时，挂着稿的那一版结束了也占着格子，不然点了提醒，哪一格都没有它。
  const live = network.agreements.filter((a) => (!a.ended || (filter.task === 'stray' && !!a.stray)) && (!filter.companyId || a.companyId === filter.companyId));
  const shown = new Set(visibleAgreements(network, { ...filter, ended: false }).map((a) => a.key));
  const segments = new Map<string, SupplyAgreement[]>();
  for (const a of live)
    for (const service of servicesOf(a)) {
      const id = segmentId(a.companyId, service);
      const segment = segments.get(id);
      if (segment) segment.push(a);
      else segments.set(id, [a]);
    }
  const used = new Set(live.map((a) => a.companyId));
  const columns = [
    ...network.companies.filter((c) => (!filter.companyId || c.entityId === filter.companyId) && (!c.closed || used.has(c.entityId))).map((company) => ({ companyId: company.entityId, company })),
    ...[...used].filter((id) => !companyById(network, id)).map((companyId) => ({ companyId, company: undefined })),
  ].map(({ companyId, company }): CoverageColumn => {
    const all = live.filter((a) => a.companyId === companyId);
    const own = all.filter((a) => shown.has(a.key));
    return { companyId, company, agreements: own.length, hidden: all.length - own.length, due: own.filter((a) => a.due).length, lapsed: own.filter((a) => a.lapsed).length };
  });
  const able = ableSuppliers(network);
  const phrase = filter.phrase.trim().toLowerCase();
  /** 按词找的时候，词说的是这个环节、这家主体，或可承接的供应商。 */
  const named = (companyId: string, service: string, suppliers: readonly string[]) =>
    !!phrase && !filter.task && [serviceName(service).toLowerCase(), companyWords(network, companyId), ...suppliers.map((id) => unitWords(network, id))].some((text) => text.includes(phrase));
  const rowOf = (service: string): CoverageRow => {
    const all = columns.map(({ companyId }) => segments.get(segmentId(companyId, service)) ?? []);
    return {
      service,
      covered: all.some((list) => list.some(inForce)),
      cells: columns.map(({ companyId, company }, i) => {
        const agreements = all[i].filter((a) => shown.has(a.key)).sort(byStanding);
        const suppliers = all[i].length || !company || company.closed ? [] : nearestFirst(network, able.get(service), companyId);
        return {
          id: segmentId(companyId, service),
          companyId,
          service,
          agreements,
          hidden: all[i].length - agreements.length,
          able: suppliers,
          idle: !all[i].length && (!service || !company || !!company.closed),
          aside: (!!phrase || !!filter.task) && !agreements.length && !named(companyId, service, suppliers),
        };
      }),
    };
  };
  const ordered = [...legServices, ...wholeServices];
  const others = [...new Set([...able.keys(), ...live.flatMap(servicesOf)])].filter((s) => !ordered.includes(s)).sort((a, b) => Number(!a) - Number(!b) || serviceName(a).localeCompare(serviceName(b), 'zh-CN'));
  return {
    columns,
    groups: [
      { key: 'legs', rows: legServices.map(rowOf) },
      { key: 'wholes', rows: wholeServices.map(rowOf) },
      ...(others.length ? [{ key: 'others' as const, rows: others.map(rowOf) }] : []),
    ],
  };
}

// ── 一格的详情 ──────────────────────────────────────────────

export interface SegmentCandidate {
  supplierId: string;
  cooperation: Cooperation;
  /** 别家主体在这个环节正用着它的那一份，可以照着起草。 */
  elsewhere?: SupplyAgreement;
  /** 资料上没登记这项服务，也没有主体用它做过。 */
  unlisted: boolean;
}
export interface Segment {
  /** 没结束的，在用的在前。 */
  agreements: SupplyAgreement[];
  /** 已经结束的。 */
  past: SupplyAgreement[];
  /** 还没有协议而可承接的，离能签最近的在前。 */
  candidates: SegmentCandidate[];
  /** 这家主体另有的、从头到尾都由一家负责的在用协议：整票交给它们时，这个环节不必另找。 */
  through: { supplierId: string; services: string[] }[];
}

/** brought 是刚和这家主体办好合作、冲着这个环节来的供应商：资料上没登记这项服务也列在最前，不然办完合作没有地方接着起草。 */
export function segmentOf(network: SupplyNetwork, companyId: string, service: string, brought?: string): Segment {
  const own = network.agreements.filter((a) => a.companyId === companyId);
  const here = own.filter((a) => servicesOf(a).includes(service));
  const agreements = here.filter((a) => !a.ended).sort(byStanding);
  const signed = new Set(agreements.map((a) => a.supplierId));
  const elsewhere = new Map<string, SupplyAgreement>();
  for (const a of network.agreements) {
    if (a.companyId === companyId || !inForce(a) || !a.record.contentRegistered || !a.services.includes(service)) continue;
    const known = elsewhere.get(a.supplierId);
    if (!known || Date.parse(a.record.publishedAt) > Date.parse(known.record.publishedAt)) elsewhere.set(a.supplierId, a);
  }
  const able = ableSuppliers(network).get(service);
  const candidates = [...new Set([...(brought ? [brought] : []), ...nearestFirst(network, able, companyId)])]
    .filter((id) => !signed.has(id))
    .map((supplierId): SegmentCandidate => ({ supplierId, cooperation: cooperationBetween(network, supplierId, companyId), elsewhere: elsewhere.get(supplierId), unlisted: !able?.has(supplierId) }));
  const through = new Map<string, Set<string>>();
  if (legServices.includes(service))
    for (const a of own) {
      const whole = inForce(a) && !here.includes(a) ? a.services.filter((s) => throughServices.includes(s)) : [];
      if (whole.length) through.set(a.supplierId, new Set([...(through.get(a.supplierId) ?? []), ...whole]));
    }
  return {
    agreements,
    past: here.filter((a) => a.ended).sort((a, b) => byEnd(b, a)),
    candidates,
    through: [...through].map(([supplierId, services]) => ({ supplierId, services: [...services] })),
  };
}

/** 这个环节眼下有没有协议在用。在用的都快到期、后面又没接上时点出签到哪天。 */
export function segmentStanding(agreements: readonly SupplyAgreement[]): { label: string; tone: 'good' | 'info' | 'warn' | 'muted' } {
  if (!agreements.length) return { label: '未签约', tone: 'muted' };
  const running = agreements.filter(inForce);
  const next = agreements.filter((a) => a.state === '待生效');
  if (running.length) {
    const last = Math.max(...running.map((a) => (a.endsAt ? Date.parse(a.endsAt) : Infinity)));
    if (running.every((a) => a.due) && !next.some((a) => Date.parse(a.startsAt) <= last)) return { label: '仅签至 ' + endLabel(new Date(last).toISOString()).slice(0, 10), tone: 'warn' };
    return { label: '在用', tone: 'good' };
  }
  if (next.length) return { label: '待生效', tone: 'info' };
  if (agreements.some((a) => a.draft)) return { label: '审批中', tone: 'info' };
  return { label: agreements.every((a) => a.lapsed) ? '已到期' : '待核对', tone: 'warn' };
}

// ── 供应商名单 ──────────────────────────────────────────────

export interface PoolUnit {
  supplierId: string;
  services: readonly string[];
  /** 筛着一家主体时是对它的合作情形；没筛时只在有合作等着确认时给。 */
  cooperation?: CooperationState;
}

/** 可以拖进格子的供应商：有采购合作的，和资料上登记了服务的。筛主体不筛它——往一家主体里拖的，多半正是还没和它合作的。 */
export function supplierPool(network: SupplyNetwork, filter: CoverageFilter): PoolUnit[] {
  const phrase = filter.phrase.trim().toLowerCase();
  const ours = new Set(network.companies.map((c) => c.partyId));
  const cooperations = [...network.cooperations.values()].filter((c) => c.state !== 'NONE');
  const partners = new Set(cooperations.map((c) => c.supplierId));
  const signed = new Set(network.agreements.filter((a) => !a.ended).map((a) => a.supplierId));
  const waiting = new Set(cooperations.filter((c) => c.state === 'CANDIDATE' && (!filter.companyId || c.companyId === filter.companyId)).map((c) => c.supplierId));
  const visible = new Set(visibleAgreements(network, { ...filter, ended: false }).map((a) => a.supplierId));
  /** 名单第二行写着服务，按服务名找也该找得到。 */
  const named = (id: string, services: readonly string[]) => [unitWords(network, id), ...services.map((s) => serviceName(s).toLowerCase())].some((text) => text.includes(phrase));
  const order = byName(network);
  return [...network.units.values()]
    .filter((unit) => {
      const id = unit.partyId;
      const services = unit.party?.serviceCategories ?? [];
      if (!partners.has(id) && (!services.length || ours.has(id))) return false;
      if (unit.closed && !signed.has(id)) return false;
      if (filter.task) return visible.has(id) || (filter.task === 'cooperation' && waiting.has(id) && (!phrase || named(id, services)));
      return !phrase || visible.has(id) || named(id, services);
    })
    .map((unit) => ({
      supplierId: unit.partyId,
      services: unit.party?.serviceCategories ?? [],
      cooperation: filter.companyId ? cooperationBetween(network, unit.partyId, filter.companyId).state : waiting.has(unit.partyId) ? ('CANDIDATE' as const) : undefined,
    }))
    .sort((a, b) => order(a.supplierId, b.supplierId));
}

// ── 找到了什么 ──────────────────────────────────────────────

export const cellsOf = (coverage: Coverage): CoverageCell[] => coverage.groups.flatMap((g) => g.rows.flatMap((r) => r.cells));

/** 找的东西哪里都没有。只看协议份数不够：按主体或服务找时，找到的可能正是那几格没签约的。 */
export const coverageMisses = (coverage: Coverage, pool: readonly PoolUnit[]): boolean => !coverage.columns.length || (!pool.length && cellsOf(coverage).every((c) => c.aside));

/** 从筛选框按 ↓ 落到哪一格：先是有协议的，再是没签约而相干的；只在名单里找到时答 null。 */
export function firstFound(coverage: Coverage): string | null {
  const cells = cellsOf(coverage);
  return (cells.find((c) => c.agreements.length) ?? cells.find((c) => !c.aside))?.id ?? null;
}

// ── 键盘 ────────────────────────────────────────────────────

const clamp = (index: number, length: number) => Math.max(0, Math.min(length - 1, index));

/** 方向键在格子间走，到边停住；Home、End 到这一行的两头。不是走格子的键答 null。 */
export function coverageStep(coverage: Coverage, current: string | null, key: string): string | null {
  const rows = coverage.groups.flatMap((g) => g.rows);
  const width = coverage.columns.length;
  const moves: Record<string, [number, number]> = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1], PageDown: [5, 0], PageUp: [-5, 0], Home: [0, -width], End: [0, width] };
  const move = moves[key];
  if (!move || !width) return null;
  const row = rows.findIndex((r) => r.cells.some((c) => c.id === current));
  if (row < 0) return rows[0].cells[0].id;
  const column = rows[row].cells.findIndex((c) => c.id === current);
  return rows[clamp(row + move[0], rows.length)].cells[clamp(column + move[1], width)].id;
}

export function poolStep(pool: readonly PoolUnit[], current: string | null, key: string, page = 10): string | null {
  const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -pool.length, End: pool.length };
  const move = moves[key];
  if (move === undefined || !pool.length) return null;
  const at = pool.findIndex((u) => u.supplierId === current);
  return pool[at < 0 ? 0 : clamp(at + move, pool.length)].supplierId;
}
