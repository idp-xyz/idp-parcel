import { test } from 'node:test';
import { equal, match, ok } from 'node:assert/strict';
import { ownerAccountState, ownerPlaceholder } from './owner-account-empty';

test('货主账户仅在成功读到空册后才引导查看客户账户', () => {
  const retry = () => {};
  const empty = ownerAccountState('库存', {
    kind: 'outcome', status: 200,
    body: { outcome: 'CUSTOMER_ACCOUNTS_LISTED', accounts: [], page: { size: 0, next: null, total: null } },
  }, retry);
  ok(empty.kind === 'empty');
  equal(empty.action?.label, '查看客户账户');
  match(empty.description ?? '', /库存/);
  equal(ownerAccountState('商品', null, retry).kind, 'loading');
  for (const kind of ['unconfigured', 'notGranted', 'loginRequired'] as const) {
    const state = ownerAccountState('入库预报', { kind }, retry);
    equal(state.kind, kind);
    equal('action' in state, false);
    equal(ownerPlaceholder({ kind }).includes('没有货主'), false);
  }
  const error = ownerAccountState('商品', { kind: 'transport', message: '网络中断' }, retry);
  ok(error.kind === 'error');
  equal(error.onRetry, retry);
  equal('action' in error, false);
});
