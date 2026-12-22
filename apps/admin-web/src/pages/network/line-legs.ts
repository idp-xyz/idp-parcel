// 线路逐段的成本依据与计价区域：读口把两样随线路行带回，这里按段排好、说清每一段的状态，并装段计价区域的登记请求。
// 纯 TypeScript，node:test 直接测。

import type { LegPricingZoneRecord, LegPricingZoneRegistration, LineCostBasisRecord, NetworkVersionRecord } from './api';

/**
 * 一段的计价区域状态。要不要登由这一段所挂价卡定（ADR-0189）：卡绑了分区目录，计价按收件邮编查区，不用登；没绑，计价按这里登的区，
 * 不登就在这一段答待判断。这件事系统读得到卡，所以替人判，不让人自己去翻价卡。
 * - `registered`：登过区域。
 * - `needs-zone`：挂了成本、卡没绑分区目录、还没登——要登。
 * - `by-catalogue`：挂了成本、卡绑了分区目录——不用登。
 * - `checking`：挂了成本，卡还在读。
 * - `unknown`：挂了成本，卡读不回来（不在册或读口没答）——判断不了，照旧允许登。
 * - `no-cost`：没挂成本。成本随线路版本登，要补得登新的线路版本。
 */
export type LegZoneState = 'registered' | 'needs-zone' | 'by-catalogue' | 'checking' | 'unknown' | 'no-cost';

/**
 * 各段价卡绑没绑分区目录：键是成本依据的引用（「方案标识/方案版本」）。true 绑了、false 没绑、null 读不回；没有这个键是还在读。
 */
export type CardZoneBindings = ReadonlyMap<string, boolean | null>;

export interface LineLeg {
  /** 段号：段链下标，段链之后那一位是交付段。 */
  index: number;
  /** 经哪条运输连接；交付段没有。 */
  connection?: string;
  delivery: boolean;
  cost?: LineCostBasisRecord;
  zone?: LegPricingZoneRecord;
  state: LegZoneState;
}

const costKindLabels: Record<string, string> = {
  SUPPLIER_BUY_PLAN: '外包段 · 采购价卡方案',
  INTERNAL_POLICY: '自营段 · 内部价格政策',
};

export function costKindLabel(kind: string): string {
  return costKindLabels[kind] ?? kind;
}

/**
 * 按段排好。段链各段都列；交付段只在挂了成本或登了区域时列，只派送、不经连接的线路总列——那是它唯一的一段。
 * 不列空的交付段：多数线路的交付段不单独计价，列出来只会让人以为那里缺了什么。
 */
export function lineLegsOf(row: NetworkVersionRecord, bindings: CardZoneBindings = new Map()): LineLeg[] {
  const segments = row.segments ?? [];
  const costs = new Map((row.costBases ?? []).map((basis) => [basis.segmentIndex, basis]));
  const zones = new Map((row.legPricingZones ?? []).map((zone) => [zone.segmentIndex, zone]));
  const legOf = (index: number, connection: string | undefined): LineLeg => {
    const cost = costs.get(index);
    const zone = zones.get(index);
    return {
      index,
      connection,
      delivery: connection === undefined,
      cost,
      zone,
      state: zoneStateOf(zone, cost, bindings),
    };
  };
  const legs = segments.map((connection, index) => legOf(index, connection));
  const deliveryIndex = segments.length;
  if (segments.length === 0 || costs.has(deliveryIndex) || zones.has(deliveryIndex)) {
    legs.push(legOf(deliveryIndex, undefined));
  }
  return legs;
}

function zoneStateOf(zone: LegPricingZoneRecord | undefined, cost: LineCostBasisRecord | undefined, bindings: CardZoneBindings): LegZoneState {
  if (zone) return 'registered';
  if (!cost) return 'no-cost';
  if (!bindings.has(cost.reference)) return 'checking';
  const binding = bindings.get(cost.reference);
  return binding === null ? 'unknown' : binding ? 'by-catalogue' : 'needs-zone';
}

/** 这一段能不能在这里登区域：要登的，与判断不了的（读不回卡时不替人拦）。 */
export function legZoneEditable(leg: LineLeg): boolean {
  return leg.state === 'needs-zone' || leg.state === 'unknown';
}

/** 段的称呼：第几段与从哪到哪（连接的屏上写法由页面给，查不到就是编码），交付段说末端派送。 */
export function legTitle(leg: LineLeg, connectionLabel: (code: string) => string = (code) => code): string {
  return leg.delivery ? `第 ${leg.index + 1} 段 · 末端派送（交付段）` : `第 ${leg.index + 1} 段 · ${connectionLabel(leg.connection ?? '')}`;
}

/** 这一段计价区域那一格的话：系统已判出要不要登，直接说结论。 */
export function legZoneText(leg: LineLeg): string {
  switch (leg.state) {
    case 'registered':
      return `区域 ${leg.zone?.zone}（依据 ${leg.zone?.basis}）`;
    case 'needs-zone':
      return '要登区域：这一段的价卡没绑分区目录，不登时计价在这一段答待判断';
    case 'by-catalogue':
      return '不用登区域：这一段的价卡绑了分区目录，计价按收件邮编查区';
    case 'checking':
      return '正在读这一段的价卡，判断要不要登区域…';
    case 'unknown':
      return '读不到这一段的价卡，判断不了要不要登区域；价卡没绑分区目录时才需要登';
    case 'no-cost':
      return '没挂成本，登不了区域：成本随线路版本一起登，要补就登一个新的线路版本';
  }
}

/** 成本依据的引用「方案标识/方案版本」拆成两半；版本在最后一个「/」之后，拆不出答 null。 */
export function planOfReference(reference: string): { planId: string; planVersion: string } | null {
  const cut = reference.lastIndexOf('/');
  if (cut <= 0 || cut === reference.length - 1) return null;
  return { planId: reference.slice(0, cut), planVersion: reference.slice(cut + 1) };
}

/** 价卡内容（规范化文档）绑没绑分区目录：referenceCatalogues 里有一条 ZONE。 */
export function cardBindsZoneCatalogue(document: unknown): boolean {
  if (typeof document !== 'object' || document === null) return false;
  const links = (document as { referenceCatalogues?: unknown }).referenceCatalogues;
  return Array.isArray(links) && links.some((link) => typeof link === 'object' && link !== null && (link as { kind?: unknown }).kind === 'ZONE');
}

export interface LegZoneDraft {
  /** 段号 → 填的区域；空白即这一段这次不登。 */
  zones: Readonly<Record<number, string>>;
  basis: string;
}

export type LegZoneRequestResult =
  | { kind: 'ready'; request: LegPricingZoneRegistration; count: number }
  | { kind: 'incomplete'; reason: string };

/**
 * 装段计价区域的登记请求。只收能登的段（legZoneEditable）；区域与依据去掉首尾空白再交——区域词原样交给计价，首尾带空白的区会让整次
 * 候选成本取数停下，登进去就只能另起线路版本。
 */
export function legZoneRequestOf(row: NetworkVersionRecord, legs: readonly LineLeg[], draft: LegZoneDraft): LegZoneRequestResult {
  if (!row.code) return { kind: 'incomplete', reason: '这一行没有线路编码' };
  const basis = draft.basis.trim();
  const zones = legs
    .filter(legZoneEditable)
    .map((leg) => ({ segment_index: leg.index, zone: (draft.zones[leg.index] ?? '').trim(), basis }))
    .filter((zone) => zone.zone !== '');
  if (zones.length === 0) return { kind: 'incomplete', reason: '至少给一段填区域' };
  if (basis === '') return { kind: 'incomplete', reason: '填登记依据：这些区域是凭哪份文件定的' };
  return { kind: 'ready', request: { line_code: row.code, version: row.version, zones }, count: zones.length };
}
