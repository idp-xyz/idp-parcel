import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { directoryConditions, emptyDirectoryFilters, maintenanceLines, relationshipLines, refreshCheckedParties, validityWindow } from './party-directory';
import { viewValue } from '../../templates/view-memory';
import { businessPartyListConditions } from './business-party-list';
import type { BusinessPartyRecord } from './api';

// Covers: 组合过滤和日期边界按显示时区下推，跨夏令时的自然日也只覆盖当天。
test('单位名录筛选、排序与视图记忆', () => {
  const extra = { ...emptyDirectoryFilters, relationship: 'CANDIDATE', hasContact: 'false',
    effectiveSince: '2026-03-08', effectiveUntil: '2026-03-08' };
  const filters = directoryConditions(extra, 'America/New_York');
  deepEqual(filters, { relationship: ['CANDIDATE'], hasContact: ['false'],
    effectiveSince: ['2026-03-08T05:00:00Z'], effectiveUntil: ['2026-03-09T03:59:59.999999Z'] });
  const query = businessPartyListConditions('SYN', 'EFFECTIVE', 'SUPPLIER', { key: 'name', dir: 1 }, 'LAST_MILE', filters);
  equal(query.sort, 'partyName');
  deepEqual(query.filters, { ...filters, status: ['EFFECTIVE'], categories: ['SUPPLIER'], serviceCategories: ['LAST_MILE'] });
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

// Covers: 勾选后刷新，切换到另一页再导出也保留已经展示过的新值。
test('跨页选择保留最新资料和选择顺序', () => {
  const a = { partyId: 'SYN-A', partyName: 'SYN old' } as BusinessPartyRecord;
  const b = { partyId: 'SYN-B' } as BusinessPartyRecord;
  const changed = { ...a, partyName: 'SYN new' };
  const original = new Map([[a.partyId, a]]);
  const page = refreshCheckedParties(original, [changed]);
  equal(refreshCheckedParties(page, [b]), page);
  deepEqual([...page.values()], [changed]);
  equal(original.get(a.partyId), a);
  equal(validityWindow(new Date(2026, 0, 1, 0, 1)), '2026-01-01..2026-03-02');
});
