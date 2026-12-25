import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { entryLinkHash, entryLinkOf, hashWithoutEntryLink } from './entry-link';

test('表单链接：标量与数组各按各的键写，一个值的数组读回仍是数组；空串与空数组不写', () => {
  const hash = entryLinkHash('transport-fulfillment-review', {
    targetId: 'dispatch-task',
    values: { kind: 'DELIVERY', objects: ['SYN-PARCEL-1'], place: 'DPR-1:SYN-TENANT-01/REQ-1/DELIVERY_PLACE/baseline', windowFrom: '', goods: [] },
  });
  equal(hash.startsWith('#/transport-fulfillment-review?entry=dispatch-task&'), true, hash);
  deepEqual(entryLinkOf(hash), {
    targetId: 'dispatch-task',
    values: { kind: 'DELIVERY', objects: ['SYN-PARCEL-1'], place: 'DPR-1:SYN-TENANT-01/REQ-1/DELIVERY_PLACE/baseline' },
  });
  equal(entryLinkOf('#/transport-fulfillment-review?q=SYN'), null);
  equal(entryLinkOf('#/transport-fulfillment-review'), null);
});

test('用过之后的地址只去掉链接那几个键，检索词这类别的键原样留着', () => {
  equal(hashWithoutEntryLink('#/label-transactions?entry=selected-establishment&list.parcels=P1&q=SYN'), '#/label-transactions?q=SYN');
  equal(hashWithoutEntryLink('#/label-transactions?entry=x&set.scope=S'), '#/label-transactions');
  equal(hashWithoutEntryLink('#/label-transactions'), '#/label-transactions');
});
