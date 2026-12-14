// 辖区覆盖册的行（纯函数，node:test 直接跑）。一行是一版：一个辖区自某个起点起覆盖哪些国家 / 地区。

import { formatInstant } from '../catalogue-view';
import type { JurisdictionCoverageRecord } from './api';

export interface CoverageRow {
  key: string;
  values: Readonly<Record<string, string>>;
}

/** 一版此刻的状态：生效的那一版、起点还没到的新版、已被后一版取代的旧版。 */
export function coverageStanding(record: JurisdictionCoverageRecord, now: Date): string {
  if (record.inForce) return '生效中';
  return Date.parse(record.appliesFrom) > now.getTime() ? '还没到起点' : '已被新版取代';
}

/** 名单那一格：先说几个，再列名称；名称查不到的按码写。 */
export function coverageCountriesText(codes: readonly string[], nameOf: (code: string) => string): string {
  return `${codes.length} 个：${codes.map(nameOf).join('、')}`;
}

export function coverageRows(
  records: readonly JurisdictionCoverageRecord[],
  now: Date,
  nameOf: (code: string) => string,
  registrantOf: (registeredBy: string) => string,
): CoverageRow[] {
  return records.map((record) => ({
    key: `${record.jurisdiction}:${record.appliesFrom}`,
    values: {
      jurisdiction: record.jurisdiction,
      countries: coverageCountriesText(record.countries, nameOf),
      codes: record.countries.join(' '),
      appliesFrom: formatInstant(record.appliesFrom),
      standing: coverageStanding(record, now),
      basis: record.basis,
      registrant: record.registeredBy ? registrantOf(record.registeredBy) : '',
    },
  }));
}
