import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { labelFor } from '../../vocabulary/status';
import { versionPeriodText, versionStanding } from './version-period';

const start = '2026-01-04T00:00:00Z';

test('有效期取最早的终点，收尾截出来的说是哪一种', () => {
  equal(versionPeriodText(start, undefined, {}), '2026-01-04 00:00:00 UTC → 持续有效');
  equal(versionPeriodText(start, '2026-12-01T00:00:00Z', {}), '2026-01-04 00:00:00 UTC → 2026-12-01 00:00:00 UTC');
  equal(
    versionPeriodText(start, undefined, { selectionEndsAt: '2026-06-01T00:00:00Z' }),
    '2026-01-04 00:00:00 UTC → 2026-06-01 00:00:00 UTC（后继截止）',
  );
  equal(
    versionPeriodText(start, '2026-12-01T00:00:00Z', { retiredAt: '2026-05-01T00:00:00Z', selectionEndsAt: '2026-06-01T00:00:00Z' }),
    '2026-01-04 00:00:00 UTC → 2026-05-01 00:00:00 UTC（已退役）',
  );
});

test('登的终点比收尾还早时，终点就是登的那个，不说收尾', () => {
  equal(
    versionPeriodText(start, '2026-03-01T00:00:00Z', { selectionEndsAt: '2026-06-01T00:00:00Z' }),
    '2026-01-04 00:00:00 UTC → 2026-03-01 00:00:00 UTC',
  );
});

test('走到终点的版本：被后继截止的说已截止，自己到期的说已到期；截止点没到仍是已生效', () => {
  equal(labelFor(versionStanding({ status: 'EXPIRED', selectionEndsAt: '2026-06-01T00:00:00Z' })), '已截止');
  equal(labelFor(versionStanding({ status: 'EXPIRED' })), '已到期');
  equal(labelFor(versionStanding({ status: 'EFFECTIVE', selectionEndsAt: '2099-06-01T00:00:00Z' })), '已生效');
  equal(labelFor(versionStanding({ status: 'RETIRED' })), '已退役');
});
