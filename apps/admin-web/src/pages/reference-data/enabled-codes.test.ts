import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { EnablementListResponseBody, EnablementRecord } from './api';
import { enabledCodesFromAnswer, enabledCodesOf, enabledCountryOptions, enabledCurrencyOptions, selectableCurrencies } from './enabled-codes';

// 本文件钉登记表单拿到的启用范围：只有此刻启用着的码进选单；读不到不折成「一个都没启用」。

function record(code: string, standing: EnablementRecord['standing']): EnablementRecord {
  return { code, standing, latestRevision: 1, history: [] };
}

function listed(enablements: EnablementRecord[]): EnablementListResponseBody {
  return { outcome: 'REFERENCE_ENABLEMENTS_LISTED', kind: 'COUNTRY', asOf: '2026-12-03T00:00:00Z', enablements };
}

// Covers: 启用范围管住新登记（用户 2026-12-03 定）——选单只列此刻启用着的：已停用的、只登了将来才生效的（读口答未配置）都不在内，
// 按码排。
test('只有此刻启用着的码进候选，按码排', () => {
  deepEqual(enabledCodesOf([record('SG', 'ENABLED'), record('US', 'DISABLED'), record('CN', 'ENABLED'), record('DE', 'NOT_CONFIGURED')]), ['CN', 'SG']);
  deepEqual(enabledCodesOf([]), []);
});

// Covers: 读回了是一组码，空册就是空组（「还没有启用任何国家」）；还在读、没有授予、读不到都是 null——表单那时退回手填，
// 不把读不到当成一个都没启用。
test('读不到启用范围不等于一个都没启用', () => {
  deepEqual(enabledCodesFromAnswer({ kind: 'outcome', status: 200, body: listed([record('CN', 'ENABLED')]) }), ['CN']);
  deepEqual(enabledCodesFromAnswer({ kind: 'outcome', status: 200, body: listed([]) }), []);
  equal(enabledCodesFromAnswer(null), null);
  equal(enabledCodesFromAnswer({ kind: 'notGranted' }), null);
  equal(enabledCodesFromAnswer({ kind: 'transport', message: 'ECONNREFUSED' }), null);
});

// Covers: 选项的值是码、字带名字；名表里没有的码原样显码。
test('选项显名字，值是码', () => {
  const names = { countries: new Map([['CN', '中国']]), currencies: new Map([['CNY', '人民币']]) };
  deepEqual(enabledCountryOptions(['CN', 'SG'], names), [
    { value: 'CN', label: '中国（CN）' },
    { value: 'SG', label: 'SG' },
  ]);
  deepEqual(enabledCurrencyOptions(['CNY', 'USD'], names), [
    { value: 'CNY', label: '人民币（CNY）' },
    { value: 'USD', label: 'USD' },
  ]);
});

// Covers: 拿整本币种目录当选单的表单不摆 ISO 已撤销的码。
test('已撤销的币种不进候选', () => {
  const rows = [{ code: 'BGN', withdrawnOn: '2026-01' }, { code: 'EUR' }];
  deepEqual(selectableCurrencies(rows).map((row) => row.code), ['EUR']);
});
