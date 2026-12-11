import { deepEqual, equal, match } from 'node:assert/strict';
import { test } from 'node:test';
import { entryLinkHash, entryLinkOf } from '../../templates/entry-link';
import { manualTransportFactTargets } from './manual-transport-facts';
import {
  deliveredChoiceLabel,
  deliveredChoicesOf,
  deliveryAttemptPrefillOf,
  deliveryPrefillOf,
  manualFactSeedOf,
  openDeliveryTaskOptionLabel,
} from './manual-entry-pickers';
import type { DeliveredAttemptRecord, OpenDeliveryTaskRecord } from './records-api';

const task: OpenDeliveryTaskRecord = {
  task: 'TASK-1',
  place: 'DPR-1:SYN-TENANT-01/SYN-REQ-1/DELIVERY_PLACE/baseline',
  windowFrom: '2026-12-03T08:00:00Z',
  windowTo: '2026-12-03T12:00:00Z',
  conditions: 'CLO-1',
  openedAt: '2026-12-02T00:00:00Z',
  objects: ['DPCL-1', 'DPCL-2'],
};

test('派送结果挑一项开着的任务：任务、地点、计划窗口带上，每件货一行、结果留给人选', () => {
  deepEqual(deliveryAttemptPrefillOf(task), {
    task: 'TASK-1',
    place: task.place,
    plannedFrom: '2026-12-03T08:00:00Z',
    plannedTo: '2026-12-03T12:00:00Z',
    objects: [
      { object: 'DPCL-1', outcome: '', basis: '', occurredAt: '' },
      { object: 'DPCL-2', outcome: '', basis: '', occurredAt: '' },
    ],
  });
  match(openDeliveryTaskOptionLabel(task), /^TASK-1 · 1、2 · 窗口 /);
});

test('有效交付只给妥投了的货挑，每件一个选项，带上派送尝试与货', () => {
  const attempts: DeliveredAttemptRecord[] = [
    {
      attempt: 'ATT-1',
      task: 'TASK-1',
      executedBy: 'SYN-CARRIER-01',
      place: task.place,
      plannedFrom: task.windowFrom,
      arrivedAt: '2026-12-03T09:00:00Z',
      results: [
        { object: 'DPCL-1', outcome: 'DELIVERED' },
        { object: 'DPCL-2', outcome: 'REFUSED' },
      ],
    },
  ];
  const choices = deliveredChoicesOf(attempts);
  equal(choices.length, 1);
  deepEqual(deliveryPrefillOf(choices[0]), { attempt: 'ATT-1', object: 'DPCL-1' });
  match(deliveredChoiceLabel(choices[0]), /^1 · 派送尝试 ATT-1 · 任务 TASK-1 · 到场 /);
});

test('别的页送来的链接落到派送任务那一口：货摆成一行一个；指名的口不在这一签就当没有', () => {
  const link = entryLinkOf(
    entryLinkHash('transport-fulfillment-review', {
      targetId: 'dispatch-task',
      values: { kind: 'DELIVERY', objects: ['DPCL-1', 'DPCL-2'], place: task.place, conditions: 'CLO-1' },
    }),
  );
  deepEqual(manualFactSeedOf(manualTransportFactTargets, link), {
    targetId: 'dispatch-task',
    values: { kind: 'DELIVERY', objects: 'DPCL-1\nDPCL-2', place: task.place, conditions: 'CLO-1' },
  });
  equal(manualFactSeedOf(manualTransportFactTargets, { targetId: 'selected-establishment', values: {} }), null);
  equal(manualFactSeedOf(manualTransportFactTargets, null), null);
});
