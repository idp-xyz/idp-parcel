import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { commissionPrefill, commissionSubmissionForm, segmentStandingText, segmentsAwaitingCommission, type WorkbenchSegment } from './transport-commissions';

const segment = (extra: Partial<WorkbenchSegment> = {}): WorkbenchSegment => ({
  segment: 'SYN-SEG-01',
  carrier: 'SYN-CARRIER-01',
  objects: ['SYN-PARCEL-01', 'SYN-PARCEL-02'],
  closed: true,
  occurrences: 0,
  ...extra,
});

test('段的说法：没指定、卡在协议没声明、形成了几项', () => {
  assert.equal(segmentStandingText(segment()), '还没指定委托：运完也不形成供应商成本');
  assert.match(segmentStandingText(segment({ commission: 'TC-1', unformed: 'NOT_CONFIGURED' })), /没声明「实际履约」/);
  assert.equal(segmentStandingText(segment({ commission: 'TC-1', occurrences: 2 })), '已指定，形成 2 项发生项');
});

test('只看还没指定委托的段', () => {
  const rows = [segment(), segment({ segment: 'SYN-SEG-02', commission: 'TC-1' })];
  assert.deepEqual(segmentsAwaitingCommission(rows).map((row) => row.segment), ['SYN-SEG-01']);
});

test('点中一段：采用带段与承运方，提交委托带承运方与这段上的货', () => {
  const prefill = commissionPrefill(segment());
  assert.deepEqual(prefill['segment-adoption'], { segment: 'SYN-SEG-01', provider: 'SYN-CARRIER-01' });
  assert.deepEqual(prefill['commission-submission'], { provider: 'SYN-CARRIER-01', members: 'SYN-PARCEL-01\nSYN-PARCEL-02' });
});

test('协议选单上写出各版本的收费发生条件，让人选之前看得出计不计实际履约', () => {
  const form = commissionSubmissionForm(
    [
      { objectId: 'SYN-AGREEMENT-01', version: 'v1', supplier: 'SYN-CARRIER-01' },
      { objectId: 'SYN-AGREEMENT-01', version: 'v2', supplier: 'SYN-CARRIER-01', chargeConditions: [{ reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_PIECE' }] },
    ],
    () => '合成承运商',
  );
  const agreement = form.fields.find((field) => field.path === 'agreement');
  if (!agreement || !agreement.options) throw new Error('协议格不是选单');
  assert.match(agreement.options[0].label, /v1：没声明.*v2：实际履约（这一段运完）按件计/);
});
