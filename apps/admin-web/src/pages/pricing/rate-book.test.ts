import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ReferenceSeriesCoverageRecord } from './api';
import { groupKey, nextToReview, rateGroups, rateKey, rateRows, rateStateOf } from './rate-book';

const series = (seriesId: string, of: Partial<ReferenceSeriesCoverageRecord> = {}) =>
  ({ seriesId, kind: 'FUEL_RATE', unreviewedVersionCount: 0, returnedVersionCount: 0, registeredVersionCount: 1, standing: 'CURRENT', inForce: { version: 'v1' }, ...of }) as ReferenceSeriesCoverageRecord;

// Covers: 有等复核的先复核；断了的催，旺季金额两段之间空着不算断；没升级的服务端不说旧不旧。
test('一项此刻差哪一步', () => {
  const state = (of: Partial<ReferenceSeriesCoverageRecord>) => rateStateOf(series('SYN-F', of));
  equal(state({ unreviewedVersionCount: 1, returnedVersionCount: 1, standing: 'OVERDUE' }), 'review');
  equal(state({ returnedVersionCount: 1, standing: 'NOT_IN_FORCE' }), 'returned');
  equal(state({ standing: 'NOT_IN_FORCE', inForce: undefined }), 'gap');
  const before = { startsAt: '2026-11-01T00:00:00Z', value: '1' };
  equal(state({ standing: 'OUT_OF_PERIOD', previousPeriod: before }), 'gap');
  equal(state({ standing: 'OUT_OF_PERIOD', previousPeriod: before, kind: 'PUBLISHED_AMOUNT' }), 'idle');
  deepEqual([state({ standing: 'OVERDUE' }), state({ standing: 'UNSCHEDULED' }), state({}), state({ standing: undefined })], ['due', 'unscheduled', 'using', 'using']);
});

// Covers: 按种类分层，收起的不展开；检索认编号与界面上的字；复核完接着往下一项走，到底了从头来。
test('怎么排、怎么筛、接着看哪一项', () => {
  const rows = [series('SYN-B', { unreviewedVersionCount: 1 }), series('SYN-A', { unreviewedVersionCount: 1 }), series('SYN-X', { kind: 'EXCHANGE_RATE' })];
  const keys = (phrase = '', closed: string[] = []) => rateRows(rateGroups(rows, { phrase, task: '' }, (r) => (r.kind === 'EXCHANGE_RATE' ? '汇率' : '燃油费率')), new Set(closed)).map((r) => r.key);
  deepEqual(keys(), ['kind:EXCHANGE_RATE', 'EXCHANGE_RATE:SYN-X', 'kind:FUEL_RATE', 'FUEL_RATE:SYN-A', 'FUEL_RATE:SYN-B']);
  deepEqual(keys('燃油 a', [groupKey('FUEL_RATE')]), ['kind:FUEL_RATE']);
  deepEqual([nextToReview(rows, rateKey(rows[0]))?.row.seriesId, nextToReview(rows, rateKey(rows[1]))?.row.seriesId, nextToReview(rows, null)?.left], ['SYN-A', 'SYN-B', 2]);
  equal(nextToReview([rows[0]], rateKey(rows[0])), null);
});
