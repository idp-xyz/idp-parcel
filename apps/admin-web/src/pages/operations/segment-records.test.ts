import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { catalogueRequestPath } from '../catalogue-query';
import type { PlannedLegRecord } from '../network/api';
import {
  adoptionLine,
  carrierLine,
  participationCounts,
  participationLine,
  participationTerminationForm,
  planActualRowsOf,
  segmentConditions,
  segmentHash,
  segmentRecordsEndpoint,
  segmentStandingLabels,
  segmentStandingTone,
  selfPerformanceActions,
  wordOf,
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

test('承运商与委托两格照读口交回的状况说：没形成、待确认、已确认；没采用、已解除、当前一代', () => {
  assert.equal(carrierLine({ carrierStanding: 'NOT_FORMED' }), '还没有承运商判断');
  assert.equal(
    carrierLine({ carrierStanding: 'PENDING', carrier: { version: 1, pendingReason: 'SOURCE_CONFLICT', businessTime: '' } }),
    '待确认：几份证据说的不是同一家',
  );
  assert.equal(
    carrierLine(
      { carrierStanding: 'IDENTIFIED', carrier: { version: 2, subject: 'SYN-CARRIER-01', subjectKind: 'EXTERNAL_PARTY', businessTime: '' } },
      (id) => `名·${id}`,
    ),
    '名·SYN-CARRIER-01',
  );
  assert.equal(adoptionLine({ adoptionStanding: 'NOT_ADOPTED' }), '没指定委托');
  const head = { generation: 2, commission: 'SYN-TC-01', provider: 'SYN-CARRIER-01', startedAt: '', withdrawn: false };
  assert.equal(adoptionLine({ adoptionStanding: 'ADOPTED', adoption: head }), 'SYN-TC-01（第 2 代）');
  assert.equal(
    adoptionLine({ adoptionStanding: 'NOT_ADOPTED', adoption: { ...head, commissionDocumentNumber: 'WT-0001', withdrawn: true } }),
    '没指定（第 2 代 WT-0001 已解除）',
  );
  const declared = { generation: 1, basis: '本公司车队上门揽收', declaredBy: 'SYN-OPERATOR', recordedAt: '', withdrawn: false };
  assert.equal(adoptionLine({ adoptionStanding: 'SELF_PERFORMED', selfPerformance: declared }), '本公司自营（第 1 代）');
  assert.equal(adoptionLine({ adoptionStanding: 'SELF_PERFORMED' }), '本公司自营');
  assert.equal(
    adoptionLine({ adoptionStanding: 'NOT_ADOPTED', selfPerformance: { ...declared, withdrawn: true } }),
    '没指定（第 1 代自营声明已解除）',
  );
});

// Covers: 自营两张表按段此刻的状况二选一；授予答出之前照摆，明确没有那一种才收起并说一句。
test('正自营的段只摆解除，其余摆声明；缺授予的那一张收起', () => {
  const held = { declare: true, withdraw: true };
  assert.deepEqual(selfPerformanceActions({ adoptionStanding: 'NOT_ADOPTED' }, held), { declare: true, withdraw: false, hiddenForGrant: [] });
  assert.deepEqual(selfPerformanceActions({ adoptionStanding: 'ADOPTED' }, held), { declare: true, withdraw: false, hiddenForGrant: [] });
  assert.deepEqual(selfPerformanceActions({ adoptionStanding: 'SELF_PERFORMED' }, held), { declare: false, withdraw: true, hiddenForGrant: [] });
  assert.deepEqual(selfPerformanceActions({ adoptionStanding: 'SELF_PERFORMED' }, { declare: true, withdraw: false }), {
    declare: false,
    withdraw: false,
    hiddenForGrant: ['withdraw'],
  });
  assert.deepEqual(selfPerformanceActions(undefined, { declare: false, withdraw: true }), { declare: false, withdraw: false, hiddenForGrant: ['declare'] });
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

test('段状况三词都有说法与色调，读口多出的词原样显示', () => {
  for (const code of Object.keys(segmentStandingLabels)) assert.notEqual(segmentStandingTone(code), 'muted');
  assert.equal(wordOf(segmentStandingLabels, 'SOMETHING_NEW'), 'SOMETHING_NEW');
  assert.equal(wordOf(segmentStandingLabels, undefined), '—');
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

test('单据页地址：段号里的斜杠转义后整段编码，一段一张标签', () => {
  assert.equal(segmentHash('SYN-SEG-01'), '#/transport-segments/SYN-SEG-01');
  assert.equal(segmentHash('SYN/SEG'), '#/transport-segments/SYN%252FSEG');
});

test('终止参与：段上还在的货成选单，一件都没读到时让人手填', () => {
  const picked = participationTerminationForm(['SYN-PARCEL-01']).fields.find((field) => field.path === 'object');
  assert.equal(picked?.kind, 'select');
  assert.deepEqual(picked?.options?.map((option) => option.value), ['SYN-PARCEL-01']);
  assert.equal(participationTerminationForm([]).fields.find((field) => field.path === 'object')?.kind, 'text');
});
