import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { entryLinkHash, entryLinkOf, entryLinkPrefill, hashWithoutEntryLink } from './entry-link';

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

test('链接落成预填：只收那一口有的格；一行一项的格摆成一行一个，标量格不收数组', () => {
  const fields = [
    { path: 'objects', kind: 'string-list' },
    { path: 'place', kind: 'text' },
    { path: 'mapping', kind: 'select' },
  ];
  deepEqual(entryLinkPrefill(fields, { objects: ['P1', 'P2'], place: 'DPR-1:T/R/DELIVERY_PLACE/baseline', mapping: ['M1'], stray: 'x' }), {
    objects: 'P1\nP2',
    place: 'DPR-1:T/R/DELIVERY_PLACE/baseline',
  });
});
