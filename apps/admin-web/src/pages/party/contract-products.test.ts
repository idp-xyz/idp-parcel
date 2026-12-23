import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import type { ServiceProductRecord } from './api';
import { contractProductChoices } from './contract-products';

const product = (objectId: string, over: Partial<ServiceProductRecord> = {}): ServiceProductRecord =>
  ({ objectId, version: 'v1', scope: 'SYN-SC', status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', publishedAt: '2026-01-01T00:00:00Z', ...over }) as ServiceProductRecord;

test('能勾的是这个业务范围里在用的产品，同一个产品几版只摆一次；没选范围时一个都不摆', () => {
  const records = [product('SYN-B'), product('SYN-A'), product('SYN-A', { version: 'v0', status: 'RETIRED' }), product('SYN-C', { scope: 'SYN-OTHER' }), product('SYN-D', { status: 'RETIRED' })];
  deepEqual(contractProductChoices(records, 'SYN-SC', []), [
    { id: 'SYN-A', inUse: true },
    { id: 'SYN-B', inUse: true },
  ]);
  deepEqual(contractProductChoices(records, '', []), []);
});

test('合同已经写了、范围里却没有在用的，照样摆出来标明，好让人去掉', () => {
  deepEqual(contractProductChoices([product('SYN-A')], 'SYN-SC', ['SYN-D', 'SYN-A']), [
    { id: 'SYN-A', inUse: true },
    { id: 'SYN-D', inUse: false },
  ]);
});
