// 网点（物流节点）与口岸的显示名称索引（ADR-0353）：编码 → 此刻生效那一版登的名称。纯函数，node:test 钉着；取数与缓存在
// use-place-names.ts。
//
// 名称是可选的版本内容：登了名称的版本读口带 displayName，没登的不带这个键。所以按编码取名只看此刻生效的那一版——旧版登过的
// 名称不顶到新版上，新版没登就是没有名称；没有名称或查不到时调用方显编码，不猜、不写「未登记」（名称是可选格，缺席不是漏填）。

import { validityOf } from './network-rows';

/** 一行带生效区间与可选名称的版本，网点版本行与口岸行都能折成这个形状。 */
export interface NamedVersion {
  code: string;
  displayName?: string;
  from?: string;
  to?: string;
}

export type PlaceNameIndex = ReadonlyMap<string, string>;

/** 只收此刻生效且登了名称的版本；同一编码有多版同时生效（库面不许，读口兜错）时取先到的那一版。 */
export function placeNameIndexOf(versions: readonly NamedVersion[], now: Date): PlaceNameIndex {
  const index = new Map<string, string>();
  for (const version of versions) {
    if (!version.displayName || index.has(version.code)) continue;
    if (validityOf(version.from, version.to, now) === 'IN_FORCE') index.set(version.code, version.displayName);
  }
  return index;
}

/** 屏上写法：有名称显名称，没有显编码本身。 */
export function placeLabel(index: PlaceNameIndex, code: string | undefined): string {
  if (!code) return '—';
  return index.get(code) ?? code;
}

/** 「A → B」一类两端格的屏上写法，两端各自查名。 */
export function placePairLabel(index: PlaceNameIndex, from: string | undefined, to: string | undefined): string {
  return `${placeLabel(index, from)} → ${placeLabel(index, to)}`;
}

/** 运输连接的两端：编码 → 此刻生效那一版的出发与到达网点。线路与日历的行首按它说「从哪到哪」。 */
export type ConnectionEndsIndex = ReadonlyMap<string, { from: string; to: string }>;

/** 只收此刻生效的版本；同一编码多版同时生效时取先到的那一版（同 placeNameIndexOf）。 */
export function connectionEndsIndexOf(
  versions: readonly { code: string; from?: string; to?: string; fromNode?: string; toNode?: string }[],
  now: Date,
): ConnectionEndsIndex {
  const index = new Map<string, { from: string; to: string }>();
  for (const version of versions) {
    if (!version.fromNode || !version.toNode || index.has(version.code)) continue;
    if (validityOf(version.from, version.to, now) === 'IN_FORCE') index.set(version.code, { from: version.fromNode, to: version.toNode });
  }
  return index;
}

/** 一条运输连接的屏上写法：查得到两端就是「A → B」（两端各自查名），查不到显编码本身。 */
export function connectionLabel(names: PlaceNameIndex, ends: ConnectionEndsIndex, code: string | undefined): string {
  if (!code) return '—';
  const pair = ends.get(code);
  return pair ? placePairLabel(names, pair.from, pair.to) : code;
}

/**
 * 线路的走向：按段链首尾相接说出经过的网点，「深圳口岸站 → 洛杉矶枢纽 → 美国末端交接站」。一段的两端查不到，或前一段的到达不是
 * 后一段的出发（段链断了），那一段改说编码——不替断开的段链编一个接上的样子。
 */
export function lineRouteLabel(names: PlaceNameIndex, ends: ConnectionEndsIndex, segments: readonly string[]): string {
  const stops: string[] = [];
  let last: string | undefined;
  for (const code of segments) {
    const pair = ends.get(code);
    if (!pair) {
      stops.push(`[${code}]`);
      last = undefined;
      continue;
    }
    if (last !== pair.from) stops.push(placeLabel(names, pair.from));
    stops.push(placeLabel(names, pair.to));
    last = pair.to;
  }
  return stops.join(' → ');
}

export interface LineVersion {
  code: string;
  version: number;
  segments: readonly string[];
  soleNode?: string;
}
/** 「线路编码@版本」经过哪几站；不走运输的线路只有一个网点。查不到这一版就答编码。 */
export function lineVersionLabel(names: PlaceNameIndex, ends: ConnectionEndsIndex, lines: readonly LineVersion[], reference: string): string {
  const [code, version] = reference.split('@');
  const line = lines.find((row) => row.code === code && String(row.version) === version);
  if (!line) return reference;
  return line.segments.length ? lineRouteLabel(names, ends, line.segments) : line.soleNode ? placeLabel(names, line.soleNode) : code;
}
