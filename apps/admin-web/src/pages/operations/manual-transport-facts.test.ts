import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { buildGuidedPayload } from '../../components/guided-form/guided-forms';
import {
  dispatchTaskEndpoint,
  dispatchTaskForm,
  deliveryRevocationEndpoint,
  deliveryRevocationForm,
  manualDeliveryAttemptEndpoint,
  manualDeliveryEndpoint,
  manualDeliveryForm,
  manualDeliveryFormWith,
  manualHandoverEndpoint,
  manualHandoverForm,
  manualTransportFactTargets,
} from './manual-transport-facts';
import type { EffectiveDeliveryRecord } from './records-api';
import { deliveryRevocationLine, deliveryRevocationPrefillOf, revocableDeliveriesOf } from './manual-entry-pickers';

const handover = {
  objects: 'SYN-PARCEL-1\nSYN-PARCEL-2，SYN-PARCEL-3',
  scope: 'HOS-1',
  version: 'HOV-1',
  releasedBy: 'SYN-NODE-SHA-HUB',
  receivedBy: 'SYN-CARRIER-1',
  verdict: 'HANDED_OVER',
  releasingEvidence: 'SYN-NOTE-1',
  receivingEvidence: 'SYN-NOTE-1',
  rule: 'SYN-RULE-1',
  judgedAt: '2026-12-08T18:00:00+08:00',
  segment: 'SEG-1',
  segmentServiceAction: 'LINEHAUL',
  releasingNode: 'SYN-NODE-SHA-HUB',
  originalDocument: 'SYN-NOTE-1',
};

// Covers: transport-fulfillment「入口」手工登记交接——表单组装成设备口同一份内容加所凭原件；空着的可选格不进载荷。
test('已交接的一张单组装成交接载荷，货一行一件', () => {
  const built = buildGuidedPayload(manualHandoverForm, handover);
  equal(built.ok, true);
  if (!built.ok) return;
  deepEqual(built.payload, { ...handover, objects: ['SYN-PARCEL-1', 'SYN-PARCEL-2', 'SYN-PARCEL-3'] });
});

// Covers: 拒收要依据、声明段动作要带段——编排会答未受理的搭配，表单先拦。
test('拒收没依据、只声明段动作不带段都拦下', () => {
  const refused = buildGuidedPayload(manualHandoverForm, { ...handover, verdict: 'REFUSED' });
  equal(refused.ok, false);
  const noSegment = buildGuidedPayload(manualHandoverForm, { ...handover, segment: '' });
  equal(noSegment.ok, false);
  const noOriginal = buildGuidedPayload(manualHandoverForm, { ...handover, originalDocument: '' });
  equal(noOriginal.ok, false);
});

// Covers: 手工建的派送任务不能占系统自动形成任务的保留起头。
test('派送任务标识不能落在自动形成任务的起头下', () => {
  const task = {
    task: 'DELIVERY-DISPATCH/v2/x',
    kind: 'DELIVERY',
    objects: 'SYN-PARCEL-1',
    place: 'SYN-PLACE-1',
    windowFrom: '2026-12-09T09:00:00+08:00',
    windowTo: '2026-12-09T18:00:00+08:00',
    conditions: 'SYN-COND-1',
    openedAt: '2026-12-09T08:00:00+08:00',
  };
  equal(buildGuidedPayload(dispatchTaskForm, task).ok, false);
  const fine = buildGuidedPayload(dispatchTaskForm, { ...task, task: 'TASK-1' });
  equal(fine.ok, true);
  if (fine.ok) deepEqual(fine.payload.objects, ['SYN-PARCEL-1']);
});

// Covers: 有效交付必带所凭原件。
test('有效交付缺原件拦下', () => {
  const delivery = { attempt: 'ATT-1', object: 'SYN-PARCEL-1', method: 'HAND_TO_RECIPIENT', recipient: 'SYN-R', proof: 'SYN-POD-1' };
  equal(buildGuidedPayload(manualDeliveryForm, delivery).ok, false);
  equal(buildGuidedPayload(manualDeliveryForm, { ...delivery, originalDocument: 'SYN-SLIP-1' }).ok, true);
});

// Covers: 撤销签收要原因与原件，版本随挑中的那一条带进去；已撤销的不再给挑。
test('撤销签收缺原件拦下，已撤销的签收不给挑', () => {
  const delivery: EffectiveDeliveryRecord = {
    object: 'DPCL-SYN1', attempt: 'ATT-1', version: 'v2', place: 'P', method: 'M', recipient: 'SYN-R', proof: 'SYN-POD-1',
    occurredAt: '2026-12-10T02:00:00Z', recordedAt: '2026-12-10T03:00:00Z',
  };
  const filled = { ...deliveryRevocationPrefillOf(delivery), revokedAt: '2026-12-11T09:00:00+08:00', reason: '收件人否认' };
  equal(buildGuidedPayload(deliveryRevocationForm, filled).ok, false);
  const built = buildGuidedPayload(deliveryRevocationForm, { ...filled, originalDocument: 'SYN-DISPUTE-1' });
  equal(built.ok && built.payload.version, 'v2');
  const revoked = { ...delivery, revocation: { revokedAt: '2026-12-11T01:00:00Z', reason: '投错', originalDocument: 'SYN-DISPUTE-1', revokedBy: 'x', recordedAt: '2026-12-11T01:00:00Z' } };
  deepEqual(revocableDeliveriesOf([delivery, revoked]), [delivery]);
  equal(deliveryRevocationLine(delivery), '');
  equal(deliveryRevocationLine(revoked).startsWith('已撤销'), true);
});

// Covers: 交付方式从读回的候选里选，也能照交付条件上自己的写法填；控制格不进报文，候选读不到退回手填。
test('有效交付的交付方式：从候选里选或照着写，报文只有 method 一格', () => {
  const form = manualDeliveryFormWith([{ value: 'SYN-METHOD-A', label: '当面交付' }]);
  const base = { attempt: 'ATT-1', object: 'SYN-PARCEL-1', recipient: 'SYN-R', proof: 'SYN-POD-1', originalDocument: 'SYN-SLIP-1' };
  const listed = buildGuidedPayload(form, { ...base, methodSource: 'LISTED', method: 'SYN-METHOD-A' });
  const written = buildGuidedPayload(form, { ...base, methodSource: 'OWN', method: '门卫代收' });
  equal(listed.ok && listed.payload.method, 'SYN-METHOD-A');
  equal(written.ok && written.payload.method, '门卫代收');
  equal(listed.ok && 'methodSource' in listed.payload, false);
  equal(manualDeliveryFormWith(null), manualDeliveryForm);
});

// Covers: 各口指自己的端点，选册键不重。
test('各口有自己的端点', () => {
  const ids = manualTransportFactTargets.map((target) => target.id);
  equal(new Set(ids).size, ids.length);
  deepEqual(
    manualTransportFactTargets.map((target) => target.endpoint),
    [manualHandoverEndpoint, dispatchTaskEndpoint, manualDeliveryAttemptEndpoint, manualDeliveryEndpoint, deliveryRevocationEndpoint].map((path) => `POST ${path}`),
  );
});
