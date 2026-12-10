import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { SupplierAgreementRecord } from '../party/api';
import type { ChannelSelectionSourcingRecord } from './api';
import { agreementPin, buyPlanPin, closedAgreementVersions, sourcingsPinningAgreement, sourcingsPinningBuyPlan } from './sourcing-pins';

const following = { candidate: 'SYN-CHANNEL-A', authorization: 'SYN-AUTH-A', agreement: 'SYN-AGREEMENT-A', buyPlan: 'SYN-PLAN-A' };
const pinned = { ...following, candidate: 'SYN-CHANNEL-B', agreementVersion: 'v1', buyPlanVersion: 'v2' };

const rows: ChannelSelectionSourcingRecord[] = [
  { scope: 'SYN-SCOPE-1', constraint: 'UNCONSTRAINED', allowedChannels: [], pricingScope: 'SYN-PRICING', candidates: [following, pinned], revision: 3, registeredAt: '2026-12-09T00:00:00Z', registeredBy: 'OPERATOR/SYN' },
  { scope: 'SYN-SCOPE-2', constraint: 'UNCONSTRAINED', allowedChannels: [], pricingScope: 'SYN-PRICING', candidates: [{ ...pinned, agreementVersion: 'v2' }], revision: 1, registeredAt: '2026-12-09T00:00:00Z', registeredBy: 'OPERATOR/SYN' },
];

test('留空的写随换版，锁定的写所锁的版本，那一版已不在用的点明并标出', () => {
  deepEqual(agreementPin(following), { text: 'SYN-AGREEMENT-A（随协议换版）', stale: false });
  deepEqual(buyPlanPin(following), { text: 'SYN-PLAN-A（随价卡调价）', stale: false });
  deepEqual(agreementPin(pinned), { text: 'SYN-AGREEMENT-A@v1（锁定）', stale: false });
  equal(agreementPin(pinned, new Set(['SYN-AGREEMENT-A@v1'])).stale, true);
  equal(buyPlanPin(pinned, new Set(['SYN-PLAN-A@v2'])).stale, true);
  equal(buyPlanPin(pinned, new Set(['SYN-PLAN-A@v1'])).stale, false);
});

test('收尾预览只列锁着这一版的候选，随换版的不在此列', () => {
  deepEqual(sourcingsPinningAgreement('SYN-AGREEMENT-A', 'v1', rows), [{ scope: 'SYN-SCOPE-1', candidate: 'SYN-CHANNEL-B' }]);
  deepEqual(sourcingsPinningAgreement('SYN-AGREEMENT-A', 'v3', rows), []);
  deepEqual(sourcingsPinningBuyPlan('SYN-PLAN-A', 'v2', rows), [
    { scope: 'SYN-SCOPE-1', candidate: 'SYN-CHANNEL-B' },
    { scope: 'SYN-SCOPE-2', candidate: 'SYN-CHANNEL-B' },
  ]);
});

test('已不在用的协议版本：非在用状态、截止点已过、区间到头；截止点未到的仍在用', () => {
  const now = new Date('2026-12-09T08:00:00Z');
  const record = (version: string, extra: Partial<SupplierAgreementRecord>): SupplierAgreementRecord => ({
    objectId: 'SYN-AGREEMENT-A', version, scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', publishedAt: '2026-01-01T00:00:00Z', contentRegistered: true, ...extra,
  });
  const closed = closedAgreementVersions(
    [
      record('v1', { status: 'RETIRED' }),
      record('v2', { selectionEndsAt: '2026-12-01T00:00:00Z' }),
      record('v3', { selectionEndsAt: '2027-01-01T00:00:00Z' }),
      record('v4', { effectiveEndsAt: '2026-12-09T07:00:00Z' }),
      record('v5', {}),
    ],
    now,
  );
  deepEqual([...closed].sort(), ['SYN-AGREEMENT-A@v1', 'SYN-AGREEMENT-A@v2', 'SYN-AGREEMENT-A@v4']);
});
