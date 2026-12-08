import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { buildGuidedPayload } from '../../components/guided-form/guided-forms';
import { manualReceptionForm } from './manual-reception-entry';

const received = {
  sourceId: 'MANUAL-RCV-1',
  node: 'SYN-NODE-SHA-HUB',
  handlingUnit: 'HU-1',
  mark: 'SYN-BARCODE-1',
  deliveredBy: 'SYN-DRIVER-01',
  claim: 'RECEIVED',
  evidenceRef: 'SYN-SIGN-1',
  occurredAt: '2026-12-08T10:00:00+08:00',
  originalDocument: 'SYN-COUNTER-SLIP-1',
};

// Covers: 接收的一笔组装成收寄口的载荷；没出示依据时整格不带，不送半个对象。
test('接收的一笔组装成载荷，没有依据就不带依据', () => {
  const built = buildGuidedPayload(manualReceptionForm, received);
  equal(built.ok, true);
  if (!built.ok) return;
  deepEqual(built.payload, received);
});

// Covers: 依据两格成对，带了就成一个对象。
test('出示的依据成对进载荷', () => {
  const built = buildGuidedPayload(manualReceptionForm, {
    ...received,
    'deliveryScopeBasis.kind': 'DELIVERY_PRE_ADVICE',
    'deliveryScopeBasis.id': 'PREADV-1',
  });
  equal(built.ok, true);
  if (!built.ok) return;
  deepEqual(built.payload.deliveryScopeBasis, { kind: 'DELIVERY_PRE_ADVICE', id: 'PREADV-1' });
});

// Covers: 三种接收观察各要的格与受理门同一组；缺原件、依据半格都在表单上拦下。
test('搭配不对、缺原件、依据半格都拦下', () => {
  const refusedWithEvidence = { ...received, claim: 'REFUSED', refusalReason: 'SYN-DAMAGED' };
  const scanWithoutMark = { ...received, claim: 'SCAN_ONLY', mark: '', evidenceRef: '' };
  const receivedWithoutEvidence = { ...received, evidenceRef: '' };
  const halfBasis = { ...received, 'deliveryScopeBasis.kind': 'DELIVERY_PRE_ADVICE' };
  const withoutOriginal = { ...received, originalDocument: '' };
  for (const values of [refusedWithEvidence, scanWithoutMark, receivedWithoutEvidence, halfBasis, withoutOriginal]) {
    equal(buildGuidedPayload(manualReceptionForm, values).ok, false, JSON.stringify(values));
  }
  const refused = buildGuidedPayload(manualReceptionForm, { ...received, claim: 'REFUSED', evidenceRef: '', refusalReason: 'SYN-DAMAGED' });
  equal(refused.ok, true);
});
