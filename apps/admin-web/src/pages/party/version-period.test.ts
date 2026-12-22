import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { labelFor } from '../../vocabulary/status';
import { versionPeriodText, versionStanding } from './version-period';

const start = '2026-01-04T00:00:00Z';

test('有效期取最早的终点，零点到期的写前一天；收尾截出来的说是哪一种', () => {
  equal(versionPeriodText(start, undefined, {}), '2026-01-04 起，长期有效');
  equal(versionPeriodText(start, '2026-12-01T00:00:00Z', {}), '2026-01-04 至 2026-11-30（含）');
  equal(versionPeriodText('2026-01-04T08:30:00Z', '2026-12-01T09:00:00Z', {}), '2026-01-04 08:30:00 至 2026-12-01 09:00:00 前');
  equal(
    versionPeriodText(start, undefined, { selectionEndsAt: '2026-06-01T00:00:00Z' }),
    '2026-01-04 至 2026-05-31（含），后继截止',
  );
  equal(
    versionPeriodText(start, '2026-12-01T00:00:00Z', { retiredAt: '2026-05-01T00:00:00Z', selectionEndsAt: '2026-06-01T00:00:00Z' }),
    '2026-01-04 至 2026-04-30（含），已退役',
  );
});

test('登的终点比收尾还早时，终点就是登的那个，不说收尾', () => {
  equal(
    versionPeriodText(start, '2026-03-01T00:00:00Z', { selectionEndsAt: '2026-06-01T00:00:00Z' }),
    '2026-01-04 至 2026-02-28（含）',
  );
});

test('走到终点的版本：被后继截止的说已截止，自己到期的说已到期；截止点没到仍是已生效', () => {
  equal(labelFor(versionStanding({ status: 'EXPIRED', selectionEndsAt: '2026-06-01T00:00:00Z' })), '已截止');
  equal(labelFor(versionStanding({ status: 'EXPIRED' })), '已到期');
  equal(labelFor(versionStanding({ status: 'EFFECTIVE', selectionEndsAt: '2099-06-01T00:00:00Z' })), '已生效');
  equal(labelFor(versionStanding({ status: 'RETIRED' })), '已退役');
});
