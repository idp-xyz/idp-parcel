import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import type { ChannelSelectionSourcingRecord } from './api';
import { sourcingsPinningAgreement, sourcingsPinningBuyPlan } from './sourcing-pins';

const following = { candidate: 'SYN-CHANNEL-A', authorization: 'SYN-AUTH-A', agreement: 'SYN-AGREEMENT-A', buyPlan: 'SYN-PLAN-A' };
const pinned = { ...following, candidate: 'SYN-CHANNEL-B', agreementVersion: 'v1', buyPlanVersion: 'v2' };

const rows: ChannelSelectionSourcingRecord[] = [
  { scope: 'SYN-SCOPE-1', constraint: 'UNCONSTRAINED', allowedChannels: [], pricingScope: 'SYN-PRICING', candidates: [following, pinned], revision: 3, registeredAt: '2026-12-09T00:00:00Z', registeredBy: 'OPERATOR/SYN' },
  { scope: 'SYN-SCOPE-2', constraint: 'UNCONSTRAINED', allowedChannels: [], pricingScope: 'SYN-PRICING', candidates: [{ ...pinned, agreementVersion: 'v2' }], revision: 1, registeredAt: '2026-12-09T00:00:00Z', registeredBy: 'OPERATOR/SYN' },
];

test('收尾预览只列锁着这一版的候选，随换版的不在此列', () => {
  deepEqual(sourcingsPinningAgreement('SYN-AGREEMENT-A', 'v1', rows), [{ scope: 'SYN-SCOPE-1', candidate: 'SYN-CHANNEL-B' }]);
  deepEqual(sourcingsPinningAgreement('SYN-AGREEMENT-A', 'v3', rows), []);
  deepEqual(sourcingsPinningBuyPlan('SYN-PLAN-A', 'v2', rows), [
    { scope: 'SYN-SCOPE-1', candidate: 'SYN-CHANNEL-B' },
    { scope: 'SYN-SCOPE-2', candidate: 'SYN-CHANNEL-B' },
  ]);
});
