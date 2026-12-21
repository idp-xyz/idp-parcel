import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { CurrencyRecord, EnablementRecord } from './api';
import { filterCurrencies } from './rows';
import { currencyAction, currencyStatusParts, currencySelection, recommendedCurrencies, currencyScopeMatch, currencySummary } from './currency-model';

function currency(code: string, nameEn: string, country: string, symbol: string, withdrawnOn?: string): CurrencyRecord {
  return { code, nameZh: code, nameEn, countries: country ? [country] : [], symbol, minorUnitScale: 2, numeric: '999', withdrawnOn };
}
const rows = [
  currency('SAR', 'Saudi Riyal', 'SA', 'SR'),
  currency('AUD', 'Australian Dollar', 'AU', 'A$'),
  currency('UAH', 'Ukrainian Hryvnia', 'UA', '₴'),
  currency('USD', 'US Dollar', 'US', '$'),
  currency('CNY', 'Yuan', 'CN', '¥'),
  currency('JPY', 'Yen', 'JP', '¥'),
  currency('GBP', 'Pound', 'GB', '£'),
  currency('BGN', 'Lev', '', 'BGN', '2026-01'),
];
test('精确代码优先，用户主动展开后才显示子串匹配，别名和共享货币符号不误选', () => {
  const find = (search: string, more = false) => filterCurrencies(rows, { search, more, scale: 'ALL' }).map((row) => row.code);
  deepEqual(find(' aud '), ['AUD']);
  deepEqual(find('AUD', true), ['AUD', 'SAR']);
  deepEqual(find('US'), ['USD']);
  deepEqual(find('UK'), ['GBP']);
  deepEqual(find('rmb'), ['CNY']);
  deepEqual(find('¥'), ['CNY', 'JPY']);
  deepEqual(find('$'), ['USD']);
  deepEqual(filterCurrencies(rows, { search: 'CNY', scale: 'ALL', scope: 'ENABLED_COUNTRIES', enabledCountries: ['US'] }), []);
});
const asOf = '2030-01-01T00:00:00Z';
const scheduled: EnablementRecord = {
  code: 'AUD',
  standing: 'NOT_CONFIGURED',
  latestRevision: 1,
  history: [{ revision: 1, status: 'ENABLED', effectiveFrom: '2030-01-02T00:00:00Z', recordedAt: asOf, registeredBy: 'test' }],
};
const status = new Map<string, EnablementRecord>([
  ['AUD', scheduled],
  ['USD', { code: 'USD', standing: 'ENABLED', latestRevision: 1, history: [] }],
  ['JPY', { code: 'JPY', standing: 'DISABLED', latestRevision: 2, history: [] }],
]);
test('推荐只涵盖关联国家使用且尚未设置的现行币种，计划、已停用、已启用和已撤销不自动选入', () => {
  const countries = ['US', 'JP', 'AU', 'GB'];
  deepEqual(
    recommendedCurrencies(rows, status, asOf, countries).map((r) => r.code),
    ['GBP'],
  );
  equal(currencyScopeMatch(rows[4], 'RELATED', countries, []), false);
  equal(currencyAction(rows[1], scheduled, asOf), null);
  equal(currencyAction(rows[7], undefined, asOf), null);
  equal(currencyAction(rows[7], { ...scheduled, standing: 'ENABLED', history: [] }, asOf), 'DISABLE');
  equal(currencyAction(rows[5], status.get('JPY'), asOf), 'ENABLE');
  equal(currencyAction(rows[4], undefined, undefined), null);
});
test('批量粘贴去重并区分未知、撤销、待生效与已启用', () => {
  const result = currencySelection('rmb, CNY；BGN AUD USD XXX', rows, status, asOf);
  deepEqual(result.codes, ['CNY', 'USD']);
  deepEqual(result.invalid, ['XXX']);
  deepEqual(result.retired, ['BGN']);
  deepEqual(result.pending, ['AUD']);
  deepEqual(result.enabled, ['USD']);
  deepEqual(result.duplicates, ['CNY']);
});
test('状态与目录分开统计，仍在使用的已撤销币种需要保留停用入口', () => {
  const records = new Map(status);
  records.set('BGN', { code: 'BGN', standing: 'ENABLED', history: [], latestRevision: 1 });
  const stats = currencySummary(rows, records, asOf);
  equal(stats.WITHDRAWN, 1);
  equal(stats.ENABLED, 2);
  equal(stats.PENDING, 1);
  equal(stats.NOT_CONFIGURED, 5);
});

test('列表和导出区分撤销与企业启用状态，撤销币种仍可显示启用记录', () => {
  const retired = currency('BGN', 'Lev', '', 'BGN', '2026-01');
  const records = new Map(status);
  deepEqual(currencyStatusParts(retired, records, asOf), { retired: '已撤销', showStanding: false });
  records.set('BGN', { code: 'BGN', standing: 'ENABLED', history: [], latestRevision: 1 });
  deepEqual(currencyStatusParts(retired, records, asOf), { retired: '已撤销', showStanding: true });
  deepEqual(currencyStatusParts(rows[0], records, asOf), { retired: '', showStanding: true });
});
