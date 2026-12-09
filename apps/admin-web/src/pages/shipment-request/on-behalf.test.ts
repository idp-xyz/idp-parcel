import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  cancellationDraftOf,
  detailOnBehalfActionOf,
  envelopeProblems,
  instructionProblems,
  onBehalfSubmissionOf,
  withdrawalDraftOf,
} from './on-behalf';
import type { ShipmentRequestDraft } from './api';

// 期望取 dox/decisions.md「运单代录」：每次必填客户指令的原件；页面只送内容，租户与代录人不在草案里。

test('原因与原件缺哪一格说哪一格，只有空白也算缺', () => {
  deepEqual(Object.keys(instructionProblems({ reason: '', original: ' ' }, '撤回')).sort(), ['original', 'reason']);
  deepEqual(Object.keys(instructionProblems({ reason: '客户改期', original: '' }, '撤回')), ['original']);
  deepEqual(instructionProblems({ reason: '客户改期', original: 'SYN-MAIL-01' }, '撤回'), {});
  equal(instructionProblems({ reason: '', original: 'SYN-MAIL-01' }, '取消').reason, '请填写取消原因。');
});

test('撤回草案只有委托、原因与原件三格，两端空白去掉', () => {
  deepEqual(withdrawalDraftOf('SHR-SYN-01', { reason: ' 客户改期 ', original: ' SYN-MAIL-01 ' }), {
    shipmentRequestId: 'SHR-SYN-01',
    reason: '客户改期',
    original: 'SYN-MAIL-01',
  });
});

test('取消草案指名一件包裹，带上确认那一刻定下的时刻', () => {
  const at = new Date('2026-12-01T08:00:00Z');
  deepEqual(cancellationDraftOf('SHR-SYN-01', 'DPCL-SYN-01', { reason: '客户不寄了', original: 'SYN-TICKET-02' }, at), {
    shipmentRequestId: 'SHR-SYN-01',
    parcelId: 'DPCL-SYN-01',
    reason: '客户不寄了',
    requestedAt: '2026-12-01T08:00:00.000Z',
    original: 'SYN-TICKET-02',
  });
});

test('代录建单：客户与原件缺哪一格说哪一格；草案配上这两格，请求标识取客户单号', () => {
  deepEqual(Object.keys(envelopeProblems({ customerAccountId: ' ', original: '' })).sort(), ['onBehalfCustomer', 'onBehalfOriginal']);
  deepEqual(envelopeProblems({ customerAccountId: 'SYN-ACCOUNT-01', original: 'SYN-MAIL-01' }), {});
  const draft = { customerShipmentReference: 'SYN-CUSTREF-01', parcels: [] } as unknown as ShipmentRequestDraft;
  deepEqual(onBehalfSubmissionOf(draft, { customerAccountId: ' SYN-ACCOUNT-01 ', original: ' SYN-MAIL-01 ' }), {
    customerShipmentReference: 'SYN-CUSTREF-01',
    parcels: [],
    accessRequestId: 'SYN-CUSTREF-01',
    customerAccountId: 'SYN-ACCOUNT-01',
    original: 'SYN-MAIL-01',
  });
});

test('详情上摆哪个动作：待受理撤回，已受理且还有包裹没到终局取消，其余不摆', () => {
  equal(detailOnBehalfActionOf({ state: 'SUBMITTED' }), 'withdraw');
  equal(detailOnBehalfActionOf({ state: 'ACCEPTED' }), 'cancel');
  const completion = { state: 'PARTIAL', finalized: 1, cancelled: 0, delivered: 1, total: 2 };
  equal(detailOnBehalfActionOf({ state: 'ACCEPTED', completion }), 'cancel');
  equal(detailOnBehalfActionOf({ state: 'ACCEPTED', completion: { ...completion, state: 'COMPLETE', finalized: 2 } }), null);
  for (const state of ['WITHDRAWN', 'REJECTED']) equal(detailOnBehalfActionOf({ state }), null);
});

test('详情上的取消:每件都已取消或已在收寄后申请停运就不再摆;还有一件照常在走就摆', () => {
  equal(detailOnBehalfActionOf({ state: 'ACCEPTED', declaredParcels: [{ stopRequestedAt: 'T1' }] }), null);
  equal(detailOnBehalfActionOf({ state: 'ACCEPTED', declaredParcels: [{ cancelledAt: 'T1' }, { stopRequestedAt: 'T2' }] }), null);
  equal(detailOnBehalfActionOf({ state: 'ACCEPTED', declaredParcels: [{ stopRequestedAt: 'T1' }, {}] }), 'cancel');
});
