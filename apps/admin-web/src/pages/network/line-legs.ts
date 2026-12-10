// 线路逐段的成本依据与计价区域：读口把两样随线路行带回，这里按段排好、说清每一段的状态，并装段计价区域的登记请求。
// 纯 TypeScript，node:test 直接测。

import type { LegPricingZoneRecord, LegPricingZoneRegistration, LineCostBasisRecord, NetworkVersionRecord } from './api';

/**
 * 一段的计价区域状态。
 * - `registered`：登过区域。
 * - `open`：挂了成本、没登区域。只有这一种能在这里登：区域只增不改，没挂成本的段无卡可依。
 * - `no-cost`：没挂成本。成本随线路版本登，要补得登新的线路版本。
 */
export type LegZoneState = 'registered' | 'open' | 'no-cost';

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
export function lineLegsOf(row: NetworkVersionRecord): LineLeg[] {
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
      state: zone ? 'registered' : cost ? 'open' : 'no-cost',
    };
  };
  const legs = segments.map((connection, index) => legOf(index, connection));
  const deliveryIndex = segments.length;
  if (segments.length === 0 || costs.has(deliveryIndex) || zones.has(deliveryIndex)) {
    legs.push(legOf(deliveryIndex, undefined));
  }
  return legs;
}

/** 段的称呼：第几段与经哪条连接，交付段说交付段。 */
export function legTitle(leg: LineLeg): string {
  return leg.delivery ? `第 ${leg.index + 1} 段 · 交付段` : `第 ${leg.index + 1} 段 · ${leg.connection}`;
}

/** 这一段计价区域那一格的话。没登不一律说成缺：价卡绑了分区目录时区由邮编查出，不靠这里。 */
export function legZoneText(leg: LineLeg): string {
  switch (leg.state) {
    case 'registered':
      return `区域 ${leg.zone?.zone}（依据 ${leg.zone?.basis}）`;
    case 'open':
      return '没登区域：这一段的价卡绑了分区目录就不用登；没绑时，计价在这一段答待判断';
    case 'no-cost':
      return '没挂成本，登不了区域：成本随线路版本一起登，要补就登一个新的线路版本';
  }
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
 * 装段计价区域的登记请求。只收 `open` 的段；区域与依据去掉首尾空白再交——区域词原样交给计价，首尾带空白的区会让整次
 * 候选成本取数停下，登进去就只能另起线路版本。
 */
export function legZoneRequestOf(row: NetworkVersionRecord, legs: readonly LineLeg[], draft: LegZoneDraft): LegZoneRequestResult {
  if (!row.code) return { kind: 'incomplete', reason: '这一行没有线路编码' };
  const basis = draft.basis.trim();
  const zones = legs
    .filter((leg) => leg.state === 'open')
    .map((leg) => ({ segment_index: leg.index, zone: (draft.zones[leg.index] ?? '').trim(), basis }))
    .filter((zone) => zone.zone !== '');
  if (zones.length === 0) return { kind: 'incomplete', reason: '至少给一段填区域' };
  if (basis === '') return { kind: 'incomplete', reason: '填登记依据：这些区域是凭哪份文件定的' };
  return { kind: 'ready', request: { line_code: row.code, version: row.version, zones }, count: zones.length };
}
