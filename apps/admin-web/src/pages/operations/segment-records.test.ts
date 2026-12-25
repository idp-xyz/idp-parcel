import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { catalogueRequestPath } from '../catalogue-query';
import type { PlannedLegRecord } from '../network/api';
import {
  participationCounts,
  participationLine,
  planActualRowsOf,
  segmentConditions,
  segmentHash,
  segmentRecordsEndpoint,
  type FulfillmentParticipationRecord,
} from './segment-records';

const leg = (reference: string, from: string, to: string): PlannedLegRecord => ({
  reference,
  kind: 'LINEHAUL',
  from,
  to,
  responsible: 'SYN-CARRIER-01',
  earliest: '2026-09-11T01:00:00Z',
  latest: '2026-09-11T09:00:00Z',
  windowBasis: 'SCHEDULE',
});

const participation = (extra: Partial<FulfillmentParticipationRecord>): FulfillmentParticipationRecord => ({
  segment: 'SYN-SEG-01',
  object: 'SYN-PARCEL-01',
  entryKind: 'TRANSPORT_HANDOVER',
  entryBasis: 'SYN-HANDOVER/1',
  enteredAt: '2026-09-11T02:00:00Z',
  state: 'ENDED',
  serviceAction: 'LINEHAUL',
  segmentClosed: false,
  recordedAt: '2026-09-11T02:00:01Z',
  ...extra,
});

test('计划段按计划顺序列，各挂上声明指它的运输段；没进段的计划段照列', () => {
  const legs = [leg('SYN-RPV-1#1', 'SYN-NODE-A', 'SYN-NODE-B'), leg('SYN-RPV-1#2', 'SYN-NODE-B', 'SYN-NODE-C')];
  const rows = planActualRowsOf(legs, [participation({ plannedLeg: 'SYN-RPV-1#1' })]);
  assert.deepEqual(
    rows.map((row) => [row.leg?.reference, row.participations.map((record) => record.segment), row.unplanned]),
    [
      ['SYN-RPV-1#1', ['SYN-SEG-01'], undefined],
      ['SYN-RPV-1#2', [], undefined],
    ],
  );
});

test('对不上的运输段各成一行计划外：没指计划段与指了别的计划版本分开说', () => {
  const legs = [leg('SYN-RPV-2#1', 'SYN-NODE-A', 'SYN-NODE-B')];
  const rows = planActualRowsOf(legs, [
    participation({ segment: 'SYN-SEG-OLD', entryBasis: 'SYN-HANDOVER/old', plannedLeg: 'SYN-RPV-1#1', enteredAt: '2026-09-11T01:00:00Z' }),
    participation({ segment: 'SYN-SEG-NONE', entryBasis: 'SYN-HANDOVER/none', enteredAt: '2026-09-11T03:00:00Z' }),
  ]);
  assert.deepEqual(
    rows.map((row) => [row.leg?.reference, row.participations.map((record) => record.segment), row.unplanned]),
    [
      ['SYN-RPV-2#1', [], undefined],
      [undefined, ['SYN-SEG-OLD'], 'OTHER_PLAN'],
      [undefined, ['SYN-SEG-NONE'], 'NO_PLANNED_LEG'],
    ],
  );
});

test('被更正的旧版与改判失效的那一版不算走过，不进对照', () => {
  assert.equal(participationCounts(participation({ state: 'IN_CONTROL' })), true);
  assert.equal(participationCounts(participation({ state: 'ENDED' })), true);
  assert.equal(participationCounts(participation({ state: 'SUPERSEDED' })), false);
  assert.equal(participationCounts(participation({ state: 'VOIDED' })), false);
  const rows = planActualRowsOf(undefined, [
    participation({ state: 'SUPERSEDED', entryBasis: 'SYN-HANDOVER/v1' }),
    participation({ state: 'IN_CONTROL', entryBasis: 'SYN-HANDOVER/v2', supersedes: 'SYN-HANDOVER/v1' }),
  ]);
  assert.deepEqual(
    rows.map((row) => row.participations.map((record) => record.entryBasis)),
    [['SYN-HANDOVER/v2']],
  );
});

test('一条参与写成一句：在段上的不说离段', () => {
  const at = (instant: string) => instant.slice(11, 16);
  assert.equal(participationLine(participation({ state: 'IN_CONTROL' }), at), '交接进段 02:00，在段上');
  assert.equal(
    participationLine(participation({ endKind: 'EFFECTIVE_DELIVERY', endedAt: '2026-09-11T06:30:00Z' }), at),
    '交接进段 02:00，有效交付离段 06:30',
  );
});

test('同一秒里的两次进段按时刻排，不按串排', () => {
  const rows = planActualRowsOf(undefined, [
    participation({ segment: 'SYN-SEG-LATE', entryBasis: 'SYN-HANDOVER/late', enteredAt: '2026-09-11T02:00:00.5Z' }),
    participation({ segment: 'SYN-SEG-EARLY', entryBasis: 'SYN-HANDOVER/early', enteredAt: '2026-09-11T02:00:00Z' }),
  ]);
  assert.deepEqual(
    rows.map((row) => row.participations[0].segment),
    ['SYN-SEG-EARLY', 'SYN-SEG-LATE'],
  );
});

test('按对象读参与：registry 是选择器，对象是多值筛选维', () => {
  assert.equal(
    catalogueRequestPath(
      segmentRecordsEndpoint,
      segmentConditions('fulfillment-participation', { filters: { object: ['SYN-PARCEL-02', 'SYN-PARCEL-01'] }, pageSize: 200 }),
      null,
    ),
    '/transport-fulfillment-records?registry=fulfillment-participation&object=SYN-PARCEL-01&object=SYN-PARCEL-02&pageSize=200',
  );
});

test('一段的地址是运输页上打开它的右栏，段号里的斜杠转义', () => {
  assert.equal(segmentHash('SYN-SEG-01'), '#/transport-fulfillment-review?open=SYN-SEG-01');
  assert.equal(segmentHash('SYN/SEG'), '#/transport-fulfillment-review?open=SYN%2FSEG');
});
