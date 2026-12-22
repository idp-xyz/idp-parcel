import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { directoryConditions, emptyDirectoryFilters, maintenanceLines, relationshipLines, validityWindow } from './party-directory';
import { viewValue } from '../../templates/view-memory';
import type { BusinessPartyRecord } from './api';

// Covers: 组合过滤和日期边界按显示时区折算，跨夏令时的自然日也只覆盖当天；筛选按标签记得住。
test('单位名录筛选与视图记忆', () => {
  const extra = { ...emptyDirectoryFilters, relationship: 'CANDIDATE', hasContact: 'false',
    effectiveSince: '2026-03-08', effectiveUntil: '2026-03-08' };
  const filters = directoryConditions(extra, 'America/New_York');
  deepEqual(filters, { relationship: ['CANDIDATE'], hasContact: ['false'],
    effectiveSince: ['2026-03-08T05:00:00Z'], effectiveUntil: ['2026-03-09T03:59:59.999999Z'] });
  equal(viewValue('business-parties.filter', extra), true);
  equal(viewValue('business-parties.filter', { ...extra, q: 'SYN' }), false);
  equal(viewValue('business-parties.filter', { ...extra, companyPartyId: 'user@example.invalid' }), false);
});

// Covers: 一个单位可以同时有已生效、待确认和待生效的关系，过期提醒优先。
test('单位关系与维护提醒分开显示', () => {
  const row = { directory: { cooperating: 3, candidates: 2, scheduled: 1, relationship: 'EFFECTIVE',
    companyIds: [], issues: ['MISSING', 'EXPIRED'] } } as unknown as BusinessPartyRecord;
  deepEqual(relationshipLines(row), ['合作中 3', '待确认 2', '待生效 1']);
  deepEqual(maintenanceLines(row), ['已过期', '资料待补']);
});

// Covers: 证照提醒的起止日期：操作者这边的今天起 60 天。
test('证照提醒的区间', () => {
  equal(validityWindow(new Date(2026, 0, 1, 0, 1)), '2026-01-01..2026-03-02');
});
