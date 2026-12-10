import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  commissionPrefill,
  commissionSubmissionForm,
  commissionTargets,
  currentAgreementVersion,
  occurrenceInvalidationForm,
  revisionPayload,
  segmentStandingText,
  segmentsAwaitingCommission,
  workbenchOmissionNote,
  type WorkbenchCommission,
  type WorkbenchOccurrence,
  type WorkbenchSegment,
} from './transport-commissions';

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

const head = (extra: Partial<WorkbenchOccurrence> = {}): WorkbenchOccurrence => ({
  occurrence: 'SYN-TCO-01',
  version: 'V1',
  agreement: 'SYN-AGREEMENT-01/v1',
  journey: 'JRN/SYN-PARCEL-01',
  objects: ['SYN-PARCEL-01'],
  invalidated: false,
  ...extra,
});

const commission: WorkbenchCommission = {
  commission: 'TC-1',
  provider: 'SYN-CARRIER-01',
  agreementObject: 'SYN-AGREEMENT-01',
  agreementVersion: 'v1',
  members: ['SYN-PARCEL-01'],
  submittedAt: '2026-01-01T00:00:00Z',
  cancelled: false,
};

test('段的说法数仍有效的发生项，失效的单说待再登', () => {
  assert.equal(segmentStandingText(segment({ commission: 'TC-1', occurrences: 2, heads: [head(), head({ occurrence: 'SYN-TCO-02', invalidated: true })] })), '已指定，形成 1 项发生项；1 项已失效、待再登');
  assert.equal(segmentStandingText(segment({ commission: 'TC-1', occurrences: 1, heads: [head({ version: 'V2', invalidated: true })] })), '已指定，1 项已失效、待再登');
});

test('委托此刻凭的版本：换过版取后继，没换过取提交时那一版', () => {
  assert.equal(currentAgreementVersion(commission), 'v1');
  assert.equal(currentAgreementVersion({ ...commission, revision: 2, revisedVersion: 'v3' }), 'v3');
});

test('点中一段：换版带委托与协议，失效带仍有效的链头，再登带失效那一版的成员与行程', () => {
  const invalidated = head({ occurrence: 'SYN-TCO-02', version: 'V2', invalidated: true, objects: ['SYN-PARCEL-02'], journey: 'JRN/SYN-PARCEL-02' });
  const prefill = commissionPrefill(segment({ commission: 'TC-1', heads: [head(), invalidated] }), [commission], [{ objectId: 'SYN-AGREEMENT-01', version: 'v2' }]);
  assert.deepEqual(prefill['agreement-revision'], { commission: 'TC-1', successor: 'SYN-AGREEMENT-01@v2' });
  assert.deepEqual(prefill['occurrence-invalidation'], { occurrence: 'SYN-TCO-01', version: 'V1' });
  assert.deepEqual(prefill['occurrence-registration'], { segment: 'SYN-SEG-01', objects: 'SYN-PARCEL-02', journey: 'JRN/SYN-PARCEL-02' });
});

test('失效选单只列仍有效的链头', () => {
  const form = occurrenceInvalidationForm([segment({ commission: 'TC-1', heads: [head(), head({ occurrence: 'SYN-TCO-02', invalidated: true })] })]);
  assert.deepEqual(form.fields[0].options?.map((option) => option.value), ['SYN-TCO-01']);
});

test('再登补上实际履约这个原因，服务方与协议不带、取段采用的委托', async () => {
  const sent: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ outcome: 'REGISTERED' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const target = commissionTargets([], [], [], () => undefined).find((candidate) => candidate.id === 'occurrence-registration');
    await target?.submit({ segment: 'SYN-SEG-01', objects: ['SYN-PARCEL-01'], journey: 'JRN/SYN-PARCEL-01' });
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(sent, [{ reason: 'ACTUAL_FULFILLMENT', segment: 'SYN-SEG-01', objects: ['SYN-PARCEL-01'], journey: 'JRN/SYN-PARCEL-01' }]);
});

test('换版的协议与版本合成一格选，提交时拆回两个键；手填两格时原样交', () => {
  assert.deepEqual(revisionPayload({ commission: 'TC-1', successor: 'SYN-AGREEMENT-01@v2', basis: 'SYN-DEC-1' }), {
    commission: 'TC-1',
    basis: 'SYN-DEC-1',
    successorAgreementObject: 'SYN-AGREEMENT-01',
    successorAgreementVersion: 'v2',
  });
  const typed = { commission: 'TC-1', successorAgreementObject: 'SYN-AGREEMENT-01', successorAgreementVersion: 'v2' };
  assert.deepEqual(revisionPayload(typed), typed);
});

test('列不全时照实说没列出的：没指定的段排不下要说还有几段，只截掉已指定的段与旧委托也要说', () => {
  const body = (extra: object) => ({
    outcome: 'COMMISSION_WORKBENCH_LISTED' as const,
    segments: [segment(), segment({ segment: 'SYN-SEG-02', commission: 'TC-1' })],
    commissions: [],
    segmentTotal: 2,
    awaitingTotal: 1,
    commissionTotal: 0,
    ...extra,
  });
  assert.equal(workbenchOmissionNote(body({})), null);
  assert.match(workbenchOmissionNote(body({ segmentTotal: 600, awaitingTotal: 40 })) ?? '', /还没指定委托的段共 40 段，这里只列出 1 段/);
  assert.match(workbenchOmissionNote(body({ segmentTotal: 600 })) ?? '', /段共 600 段，这里列出 2 段；没列出的都已指定委托/);
  assert.match(workbenchOmissionNote(body({ commissionTotal: 900 })) ?? '', /委托共 900 份，这里列出最近提交的 0 份/);
});
