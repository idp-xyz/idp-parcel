import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { currentEffectiveEntries, timelineOf } from './tracking-list';
import type { ProjectionEntryRecord } from './api';

// 本文件钉一件包裹的先后几步：替代关系只在同源同事实的版本间成立；先后照业务发生时间，不照条目在投影里的位置。

const entry = (overrides: Partial<ProjectionEntryRecord>): ProjectionEntryRecord => ({
  source: 'PARCEL_SHIPMENT',
  fact: 'F-1',
  kind: 'final-outcome-adopted',
  factVersion: 'v1',
  occurredAt: '2026-10-28T10:00:00Z',
  effectiveAt: '2026-10-28T10:00:00Z',
  receivedAt: '2026-10-28T10:00:00Z',
  mappingVersion: 'M-1',
  ...overrides,
});

test('被同源同事实的后版指名为前身的条目不算当前有效；别的源指名不算', () => {
  const entries = [
    entry({ fact: 'F-1', factVersion: 'v1' }),
    entry({ fact: 'F-1', factVersion: 'v2', supersedes: 'v1' }),
    // 别的源指名「v1」为前身：那是它自己那条事实的 v1，不碰托运那条 F-1 的 v1。
    entry({ source: 'NODE_OPERATIONS', fact: 'F-9', factVersion: 'v2', supersedes: 'v1', kind: 'node-intake' }),
  ];
  deepEqual(
    currentEffectiveEntries(entries).map((item) => `${item.source}/${item.factVersion}`),
    ['PARCEL_SHIPMENT/v2', 'NODE_OPERATIONS/v2'],
  );
});

// Covers: 事后补录的承运商轨迹追加在投影末尾，发生却在签收之前——最后一步按业务发生时间取，不按条目位置；同时刻的后登的在上。
test('补录的早先轨迹排在末尾也不顶替签收', () => {
  const steps = timelineOf([
    entry({ fact: 'H-1', kind: 'handover-handed-over', occurredAt: '2026-12-08T10:13:00Z' }),
    entry({ fact: 'D-1', kind: 'effective-delivery', occurredAt: '2026-12-08T10:27:16Z' }),
    entry({ fact: 'X-1', kind: 'external-carrier-tracking', occurredAt: '2026-12-08T10:27:00Z' }),
    entry({ fact: 'X-0', kind: 'external-carrier-tracking', occurredAt: '2026-12-08T10:13:00Z' }),
  ]);
  deepEqual(steps.map(({ fact }) => fact), ['D-1', 'X-1', 'X-0', 'H-1']);
});
