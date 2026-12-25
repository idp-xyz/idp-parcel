import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deliveryNext, deliveryPill, sheetPill } from './transport-queues';
import type { DeliveryAttemptFact, DeliveryFact, DeliveryStandingRecord, DeliveryStandingsBody, DeliveryTaskFact, HandoverSheetRecord, HandoverSheetsBody } from './transport-registers';

// Go 测试把 GET /transport-fulfillment-records 这两本册真答出的响应体写在夹具里并逐字节守着，这里读同一份校手写的 TS 类型：键清单与
// 类型在编译期对齐（多列少列都红），与夹具在运行时对齐。
const fixture = <Body>(name: string) => JSON.parse(readFileSync(`../../internal/transportfulfillment/adapters/http/testdata/${name}.json`, 'utf8')) as Body;
const goods = fixture<DeliveryStandingsBody>('delivery_standings');
const sheets = fixture<HandoverSheetsBody>('handover_sheets');

type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T];
type OptionalKeys<T> = Exclude<keyof T, RequiredKeys<T>>;
type Listed<T> = { required: Record<RequiredKeys<T>, true>; optional: Record<OptionalKeys<T>, true> };

const goodsKeys: Listed<DeliveryStandingRecord> = {
  required: { object: true, nextStep: true, waitingSince: true, updatedAt: true, attempts: true },
  optional: { segment: true, carrier: true, handedTo: true, left: true, pending: true, task: true, attempt: true, delivery: true },
};
const taskKeys: Listed<DeliveryTaskFact> = { required: { task: true, state: true, place: true, windowFrom: true, windowTo: true, conditions: true, openedAt: true, openedBy: true }, optional: {} };
const attemptKeys: Listed<DeliveryAttemptFact> = {
  required: { attempt: true, task: true, executedBy: true, place: true, plannedFrom: true, plannedTo: true, arrivedAt: true, evidence: true, outcome: true, source: true, occurredAt: true },
  optional: { basis: true, confirmedAt: true, confirmedBy: true, manualEntry: true },
};
const deliveryKeys: Listed<DeliveryFact> = {
  required: { object: true, attempt: true, version: true, place: true, method: true, recipient: true, proof: true, occurredAt: true, recordedAt: true },
  optional: { gateReading: true, manualEntry: true, revocation: true },
};
const sheetKeys: Listed<HandoverSheetRecord> = {
  required: { scope: true, standing: true, judgedAt: true, objects: true, handedOver: true, refused: true, pending: true, releasedBy: true, receivedBy: true, releasingNodes: true, receivingNodes: true, onwardNodes: true, serviceActions: true, segments: true, enteredBy: true, originals: true },
  optional: {},
};
function fits(what: string, value: object, { required, optional }: { required: object; optional: object }) {
  for (const key of Object.keys(required)) ok(key in value, `${what} 少了 ${key}`);
  for (const key of Object.keys(value)) ok(key in required || key in optional, `${what} 多了 ${key}`);
}

// Covers: 派送那一本——货、任务、尝试、签收各层的键与 TS 类型对得上；夹具里的每种下一步都说得出话。
test('派送那一本与 TS 类型逐键对得上，每种下一步都说得出话', () => {
  equal(goods.outcome, 'DELIVERY_STANDINGS_LISTED');
  for (const row of goods.goods) {
    fits(row.object, row, goodsKeys);
    if (row.task) fits(`${row.object} 的任务`, row.task, taskKeys);
    if (row.attempt) fits(`${row.object} 的尝试`, row.attempt, attemptKeys);
    if (row.delivery) fits(`${row.object} 的签收`, row.delivery, deliveryKeys);
    ok(deliveryPill(row).pill.label);
    equal(deliveryNext(row, () => true) === null, row.nextStep === 'NONE');
  }
  deepEqual([...new Set(goods.goods.map((row) => row.nextStep))].sort(), ['CONFIRM_RESULT', 'NONE', 'OPEN_TASK', 'RECORD_RESULT', 'REDELIVER']);
});

// Covers: 交接单那一本——键对得上；三种整张单的状况都说得出话。
test('交接单那一本与 TS 类型逐键对得上', () => {
  equal(sheets.outcome, 'HANDOVER_SHEETS_LISTED');
  for (const row of sheets.sheets) {
    fits(row.scope, row, sheetKeys);
    ok(sheetPill(row).label);
  }
});
