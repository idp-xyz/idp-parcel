import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import type { NetworkVersionRecord } from './api';
import { linesCostedBy } from './line-cost-pins';

const now = new Date('2026-12-17T00:00:00Z');
const cost = (segmentIndex: number, reference: string) => ({ segmentIndex, kind: 'SUPPLIER_BUY_PLAN', reference });

const rows: NetworkVersionRecord[] = [
  { code: 'SYN-LINE-A', version: 1, effectiveTo: '2026-12-08T00:00:00Z', costBases: [cost(0, 'SYN-PLAN-A/v1')] },
  { code: 'SYN-LINE-A', version: 2, costBases: [cost(0, 'SYN-PLAN-A/v1'), cost(1, 'SYN-PLAN-B/v1'), cost(2, 'SYN-PLAN-A/v1')] },
  { code: 'SYN-LINE-B', version: 1, effectiveFrom: '2027-01-01T00:00:00Z', costBases: [cost(0, 'SYN-PLAN-A/v1')] },
  { code: 'SYN-LINE-C', version: 1 },
];

test('只列还会用到、且照这一版价卡取成本的线路；到期的线路版本不列，没到起点的照列', () => {
  deepEqual(linesCostedBy('SYN-PLAN-A', 'v1', rows, now), [
    { line: 'SYN-LINE-A', version: 2, segments: [0, 2] },
    { line: 'SYN-LINE-B', version: 1, segments: [0] },
  ]);
});

test('按方案与版本逐字比：同一方案的别版、名字是它前缀的别的方案都不算', () => {
  deepEqual(linesCostedBy('SYN-PLAN-A', 'v2', rows, now), []);
  deepEqual(linesCostedBy('SYN-PLAN', 'v1', rows, now), []);
});
