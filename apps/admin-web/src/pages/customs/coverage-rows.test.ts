import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { JurisdictionCoverageRecord } from './api';
import { coverageCountriesText, coverageRows, coverageStanding } from './coverage-rows';

const now = new Date('2026-12-13T00:00:00Z');

const inForce: JurisdictionCoverageRecord = {
  jurisdiction: 'SYN-JUR-UNION',
  appliesFrom: '2026-07-01T00:00:00Z',
  countries: ['DE', 'FR'],
  basis: 'SYN-BASIS-UNION',
  inForce: true,
  registeredBy: 'SYN-ISSUER#SYN-OPERATOR-01',
  registeredAt: '2026-06-20T08:00:00Z',
};

// Covers: 辖区覆盖的行——一版一行；状态分生效中、还没到起点、已被新版取代；名单先说几个再列名称，查不到名称的按码写；
// 命令行工具登的那一版没有登记人。
test('辖区覆盖一版一行，状态与名单都说人话', () => {
  const future = { ...inForce, appliesFrom: '2031-01-01T00:00:00Z', inForce: false, registeredBy: undefined };
  const superseded = { ...inForce, appliesFrom: '2026-01-01T00:00:00Z', countries: ['DE', 'FR', 'GB'], inForce: false };
  equal(coverageStanding(inForce, now), '生效中');
  equal(coverageStanding(future, now), '还没到起点');
  equal(coverageStanding(superseded, now), '已被新版取代');

  const names: Record<string, string> = { DE: '德国', FR: '法国' };
  const nameOf = (code: string) => names[code] ?? code;
  equal(coverageCountriesText(['DE', 'FR', 'GB'], nameOf), '3 个：德国、法国、GB');

  const rows = coverageRows([future, inForce, superseded], now, nameOf, () => '林培');
  deepEqual(
    rows.map((row) => [row.values.standing, row.values.registrant, row.values.codes]),
    [
      ['还没到起点', '', 'DE FR'],
      ['生效中', '林培', 'DE FR'],
      ['已被新版取代', '林培', 'DE FR GB'],
    ],
  );
  equal(new Set(rows.map((row) => row.key)).size, 3);
  equal(rows[1].values.jurisdiction, 'SYN-JUR-UNION');
  equal(rows[1].values.basis, 'SYN-BASIS-UNION');
});
