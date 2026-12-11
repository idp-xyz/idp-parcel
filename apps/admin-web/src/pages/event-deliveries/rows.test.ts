import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { ParkedDeliveryRecord, ParkedListBody } from './api';
import {
  assemblyGapGroupsOf,
  assemblyGapSpanWords,
  countDeliveryRows,
  deliveryRowsOf,
  filterDeliveryRows,
  nextWords,
  reasonWords,
  redeliveryAnswerOf,
  redeliveryReasonProblem,
  requesterWords,
  statusOf,
  truncatedSentence,
  waitedWords,
} from './rows';

const at = '2026-12-10T08:00:00Z';

function record(over: Partial<ParkedDeliveryRecord> = {}): ParkedDeliveryRecord {
  return {
    source: 'idp-parcel/parcel-shipment',
    eventId: 'SYN-EVENT-1',
    eventType: 'parcel_shipment.shipment_request.submitted',
    subject: 'SYN-REQUEST-1',
    status: 'ABANDONED',
    parkedAt: '2026-12-08T05:30:00Z',
    parkedCode: 'dispatch.publish_failed',
    redriveAttempts: 0,
    hardFailures: 0,
    lastCode: 'dispatch.publish_failed',
    lastError: 'SYN 下游写库失败',
    ...over,
  };
}

function body(entries: ParkedDeliveryRecord[], total = entries.length): ParkedListBody {
  return { outcome: 'PARKED_DELIVERIES_LISTED', at, total, entries };
}

test('停了多久：分钟、小时、天各一种说法', () => {
  equal(waitedWords('2026-12-10T07:59:30Z', at), '不到 1 分钟');
  equal(waitedWords('2026-12-10T07:15:00Z', at), '45 分钟');
  equal(waitedWords('2026-12-10T05:00:00Z', at), '3 小时');
  equal(waitedWords('2026-12-10T04:50:00Z', at), '3 小时 10 分');
  equal(waitedWords('2026-12-08T05:30:00Z', at), '2 天 2 小时');
});

test('失败码译成一句，认不出的码原样给', () => {
  match(reasonWords('dispatch.consumer_undecided'), /依赖没到位/);
  equal(reasonWords('dispatch.something_new'), 'dispatch.something_new');
  equal(reasonWords(''), '—');
});

// Covers: 自动重投中的给下次时刻，到点了的说下一拍就送；等人决定的说不再自动重投。
test('接下来会怎样', () => {
  equal(nextWords(record({ status: 'WAITING', nextAttemptAt: '2026-12-10T07:59:00Z' }), at), '下一拍就送');
  match(nextWords(record({ status: 'WAITING', nextAttemptAt: '2026-12-10T09:00:00Z' }), at), /再送$/);
  equal(nextWords(record(), at), '不再自动重投，等人决定');
});

// Covers: 请求在最近一次重投之后说「已请求重新投递」；之后又送过一次仍未决的，回到自动重投。
test('重新投递请求之后的状态说法', () => {
  const redelivery = { requestedBy: 'OPERATOR/http://iss#syn-ops-1', reason: 'SYN 下游已修好', requestedAt: '2026-12-10T07:00:00Z' };
  equal(statusOf(record({ status: 'WAITING', redelivery, lastAttemptedAt: '2026-12-10T06:00:00Z' })).label, '已请求重新投递');
  equal(statusOf(record({ status: 'WAITING', redelivery, lastAttemptedAt: '2026-12-10T07:30:00Z' })).label, '自动重投中');
  equal(statusOf(record({ status: 'WAITING' })).label, '自动重投中');
  equal(statusOf(record()).tone, 'bad');
  equal(requesterWords(redelivery.requestedBy, new Map([['http://iss#syn-ops-1', 'SYN 值班员']])), 'SYN 值班员');
});

test('行、计数与筛选：等人决定的醒目，已送到的不能再请求', () => {
  const rows = deliveryRowsOf(
    body([
      record(),
      record({ eventId: 'SYN-EVENT-2', status: 'WAITING', lastCode: 'dispatch.consumer_undecided', subject: 'SYN-REQUEST-2', redriveAttempts: 3 }),
      record({ eventId: 'SYN-EVENT-3', status: 'DELIVERED', deliveredAt: '2026-12-10T07:00:00Z' }),
    ]),
  );
  deepEqual(
    rows.map((row) => [row.needsPerson, row.mayRedeliver]),
    [
      [true, true],
      [false, true],
      [false, false],
    ],
  );
  equal(rows[1].attempts, '等依赖 3 次');
  deepEqual(countDeliveryRows(rows), { total: 3, waiting: 1, abandoned: 1 });
  deepEqual(
    filterDeliveryRows(rows, { search: '', filter: 'WAITING' }).map((row) => row.record.eventId),
    ['SYN-EVENT-2'],
  );
  deepEqual(
    filterDeliveryRows(rows, { search: 'request-2', filter: 'ALL' }).map((row) => row.record.eventId),
    ['SYN-EVENT-2'],
  );
});

test('总数比给的多时说一句', () => {
  equal(truncatedSentence(body([record()])), null);
  match(truncatedSentence(body([record()], 250)) ?? '', /共 250 份/);
});

test('重新投递：原因必填，各结果各一句', () => {
  equal(redeliveryReasonProblem('  ') !== null, true);
  equal(redeliveryReasonProblem('SYN 下游已修好'), null);
  const scheduled = redeliveryAnswerOf({ kind: 'outcome', status: 202, body: { outcome: 'REDELIVERY_SCHEDULED' } });
  equal(scheduled.landed, true);
  equal(scheduled.tone, 'success');
  equal(redeliveryAnswerOf({ kind: 'outcome', status: 200, body: { outcome: 'ALREADY_DELIVERED' } }).tone, 'info');
  const missing = redeliveryAnswerOf({ kind: 'callerProblem', status: 404, code: 'DELIVERY_NOT_FOUND' });
  equal(missing.landed, true);
  deepEqual(missing.technical, [
    { label: 'HTTP 状态', value: '404' },
    { label: '问题码', value: 'DELIVERY_NOT_FOUND' },
  ]);
  match(redeliveryAnswerOf({ kind: 'notGranted' }).words, /^重新投递：/);
});

// Covers: 没有接收方的投递不进表，按事件类型归组：份数多的在前，组里记最早与最近停下的时刻和最近一份的主体；已送到的
// 照常进表，别的失败码不归进来。
test('装配缺口按事件类型归组，不进表', () => {
  const gap = (eventId: string, eventType: string, parkedAt: string, subject: string) =>
    record({ eventId, eventType, parkedAt, subject, parkedCode: 'dispatch.no_subscriber', lastCode: 'dispatch.no_subscriber' });
  const listed = body([
    record(),
    gap('SYN-GAP-1', 'syn-context.unwired-a.happened', '2026-12-08T05:30:00Z', 'SYN-A-1'),
    gap('SYN-GAP-2', 'syn-context.unwired-b.happened', '2026-12-09T05:30:00Z', 'SYN-B-1'),
    gap('SYN-GAP-3', 'syn-context.unwired-b.happened', '2026-12-10T05:30:00Z', 'SYN-B-2'),
    gap('SYN-GAP-4', 'syn-context.unwired-b.happened', '2026-12-07T05:30:00Z', 'SYN-B-0'),
    record({ eventId: 'SYN-DELIVERED', status: 'DELIVERED', parkedCode: 'dispatch.no_subscriber', lastCode: 'dispatch.no_subscriber', deliveredAt: at }),
  ]);
  deepEqual(
    deliveryRowsOf(listed).map((row) => row.record.eventId),
    ['SYN-EVENT-1', 'SYN-DELIVERED'],
  );
  const groups = assemblyGapGroupsOf(listed);
  deepEqual(
    groups.map((group) => [group.eventType, group.count, group.firstParkedAt, group.lastParkedAt, group.latestSubject]),
    [
      ['syn-context.unwired-b.happened', 3, '2026-12-07T05:30:00Z', '2026-12-10T05:30:00Z', 'SYN-B-2'],
      ['syn-context.unwired-a.happened', 1, '2026-12-08T05:30:00Z', '2026-12-08T05:30:00Z', 'SYN-A-1'],
    ],
  );
  match(assemblyGapSpanWords(groups[0]), /起，最近一份/);
  match(assemblyGapSpanWords(groups[1]), /停下$/);
  deepEqual(assemblyGapGroupsOf(body([record()])), []);
});

// Covers: 派发自动排回重投的说「已接上装配」，送过之后回到常规说法；自动了结的终局事实说「已了结」，接下来一栏说自动了结。
test('派发自动动过的行各一种说法', () => {
  const requeued = record({
    status: 'WAITING',
    nextAttemptAt: at,
    lastAttemptedAt: '2026-12-08T05:30:00Z',
    automatic: { cause: 'ROUTE_WIRED', at: '2026-12-10T07:59:00Z' },
  });
  equal(statusOf(requeued).label, '已接上装配');
  equal(statusOf({ ...requeued, lastAttemptedAt: '2026-12-10T07:59:30Z' }).label, '自动重投中');
  const settled = record({ status: 'DELIVERED', deliveredAt: at, automatic: { cause: 'DECLARED_TERMINAL', at } });
  equal(statusOf(settled).label, '已了结');
  match(nextWords(settled, at), /自动了结$/);
  equal(statusOf(record({ status: 'DELIVERED', deliveredAt: at })).label, '已送到');
});
