import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import type { JurisdictionCoverageRecord } from './api';
import { coverageStanding } from './coverage-rows';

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

// Covers: 辖区覆盖一版的状态分生效中、还没到起点、已被新版取代。
test('辖区覆盖的状态说人话', () => {
  const future = { ...inForce, appliesFrom: '2031-01-01T00:00:00Z', inForce: false, registeredBy: undefined };
  const superseded = { ...inForce, appliesFrom: '2026-01-01T00:00:00Z', countries: ['DE', 'FR', 'GB'], inForce: false };
  equal(coverageStanding(inForce, now), '生效中');
  equal(coverageStanding(future, now), '还没到起点');
  equal(coverageStanding(superseded, now), '已被新版取代');
});
