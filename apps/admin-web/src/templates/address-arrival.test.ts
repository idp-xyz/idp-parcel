import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { noteArrival, takeArrival } from './address-arrival';

test('进来一次只认一回；不归它的留给该认的那一页', () => {
  const list = (hash: string) => hash.startsWith('#/reconciliation');
  equal(takeArrival(list), null);
  noteArrival('#/reconciliation?view=v1');
  equal(takeArrival((hash) => hash.startsWith('#/claims')), null);
  equal(takeArrival(list), '#/reconciliation?view=v1');
  equal(takeArrival(list), null);
});
