import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, initialGuidedValues } from '../../components/guided-form/guided-forms';
import { labelTransactionEntryForm } from './label-transaction-forms';

function built(id: Parameters<typeof labelTransactionEntryForm>[0], values: Record<string, unknown>) {
  const definition = labelTransactionEntryForm(id);
  return buildGuidedPayload(definition, { ...initialGuidedValues(definition.fields), ...values });
}

test('手工建立把依据七格收进 basis，原交易与关系要成对', () => {
  const basis = {
    'basis.channelAccount': 'SYN-ACCT',
    'basis.accountHolder': 'SYN-HOLDER',
    'basis.channelServicer': 'SYN-PROVIDER',
    'basis.settlementCounterparty': 'SYN-COUNTERPARTY',
    'basis.contract': 'SYN-CONTRACT',
    'basis.rate': 'SYN-RATE/v1',
    'basis.responsibilityBasis': 'SYN-RESOLUTION',
  };
  const answer = built('establishment', { transaction: 'SYN-LT-1', parcels: 'SYN-PARCEL-1\nSYN-PARCEL-2', ...basis });
  ok(answer.ok);
  if (answer.ok) {
    deepEqual(answer.payload.parcels, ['SYN-PARCEL-1', 'SYN-PARCEL-2']);
    deepEqual(Object.keys(answer.payload.basis as object).sort(), [
      'accountHolder',
      'channelAccount',
      'channelServicer',
      'contract',
      'rate',
      'responsibilityBasis',
      'settlementCounterparty',
    ]);
    equal('original' in answer.payload, false);
    equal('priorLink' in answer.payload, false);
  }
  equal(built('establishment', { transaction: 'SYN-LT-1', parcels: 'SYN-PARCEL-1', ...basis, 'basis.rate': '' }).ok, false);
  const halfLinked = built('establishment', { transaction: 'SYN-LT-1', parcels: 'SYN-PARCEL-1', ...basis, priorTransaction: 'SYN-LT-0' });
  equal(halfLinked.ok, false);
  if (!halfLinked.ok) ok(halfLinked.formError?.includes('一起填'));
  equal(built('establishment', { transaction: 'SYN-LT-1', parcels: 'SYN-PARCEL-1', ...basis, priorTransaction: 'SYN-LT-0', priorLink: 'RETRY' }).ok, true);
});

test('新建的三口自带一个交易标识，裁决并列的候选与依据必填', () => {
  for (const id of ['establishment', 'selected-establishment', 'tie-ruling'] as const) {
    const seeded = initialGuidedValues(labelTransactionEntryForm(id).fields).transaction;
    ok(typeof seeded === 'string' && seeded.startsWith('LT-'), id);
  }
  const ruling = { transaction: 'SYN-LT-2', parcels: 'SYN-PARCEL-1', scope: 'SYN-SCOPE-01', mapping: 'SYN-MAP-01' };
  equal(built('tie-ruling', ruling).ok, false);
  equal(built('tie-ruling', { ...ruling, candidate: 'SYN-CHANNEL-A' }).ok, false);
  const answer = built('tie-ruling', { ...ruling, candidate: 'SYN-CHANNEL-A', basis: 'SYN-RULING-BASIS-1' });
  ok(answer.ok);
  if (answer.ok) deepEqual(answer.payload, { ...ruling, parcels: ['SYN-PARCEL-1'], candidate: 'SYN-CHANNEL-A', basis: 'SYN-RULING-BASIS-1' });
});

test('录入渠道结果逐件一行：受理的要面单号，未受理的要原因，原件必填', () => {
  const base = { transaction: 'SYN-LT-1', outcome: 'PARTIALLY_SUCCEEDED', observedAt: '2026-12-02T16:00:00+08:00', original: 'SYN-RECEIPT-1' };
  const accepted = { parcel: 'SYN-PARCEL-1', accepted: true, identifier: 'SYN-TRACK-1', reason: '' };
  const refused = { parcel: 'SYN-PARCEL-2', accepted: false, identifier: '', reason: 'SYN-ADDRESS-UNDELIVERABLE' };
  const answer = built('channel-result', { ...base, parcels: [accepted, refused] });
  ok(answer.ok);
  if (answer.ok) {
    deepEqual(answer.payload.parcels, [
      { parcel: 'SYN-PARCEL-1', accepted: true, identifier: 'SYN-TRACK-1' },
      { parcel: 'SYN-PARCEL-2', accepted: false, reason: 'SYN-ADDRESS-UNDELIVERABLE' },
    ]);
  }
  const noIdentifier = built('channel-result', { ...base, parcels: [{ ...accepted, identifier: '' }] });
  equal(noIdentifier.ok, false);
  if (!noIdentifier.ok) ok(noIdentifier.formError?.includes('渠道面单号'));
  const noReason = built('channel-result', { ...base, parcels: [{ ...refused, reason: '' }] });
  equal(noReason.ok, false);
  if (!noReason.ok) ok(noReason.formError?.includes('原因'));
  equal(built('channel-result', { ...base, original: '', parcels: [accepted] }).ok, false);
  equal(built('channel-result', { ...base, observedAt: '2026-12-02T16:00', parcels: [accepted] }).ok, false);
  equal(built('channel-result', { ...base, parcels: [] }).ok, false);
});

test('后续动作不填包裹即整笔；只指名交易的几口只有一格', () => {
  const answer = built('follow-up', { transaction: 'SYN-LT-1', kind: 'CHANNEL_VOID', reason: 'SYN-REASON', occurredAt: '2026-12-02T08:00:00Z' });
  ok(answer.ok);
  if (answer.ok) equal('parcels' in answer.payload, false);
  for (const id of ['submission', 'uncertainty', 'channel-dispatch', 'channel-settlement'] as const) {
    deepEqual(labelTransactionEntryForm(id).fields.map((field) => field.path), ['transaction']);
  }
  const voided = built('channel-void', { transaction: 'SYN-LT-1', parcel: 'SYN-PARCEL-1', reason: 'SYN-REASON' });
  ok(voided.ok);
});

test('登记渠道端点把渠道要的固定取值收进 settings，等待时长是整数，没填的可选格不带', () => {
  const answer = built('channel-endpoint', {
    channelAccount: 'SYN-ACCT',
    kind: 'USPS',
    endpoint: 'https://apis.syn.example',
    credentialVar: 'IDP_PARCEL_LABEL_SYN_TENANT_01__USPS',
    timeoutMs: '8000',
    'settings.mailClass': 'USPS_GROUND_ADVANTAGE',
    'settings.rateIndicator': 'SP',
    'settings.processingCategory': 'MACHINABLE',
    'settings.CRID': 'SYN-CRID',
    'settings.MID': 'SYN-MID',
    'settings.accountType': 'EPS',
    'settings.accountNumber': 'SYN-EPS-1',
  });
  ok(answer.ok);
  if (answer.ok) {
    equal(answer.payload.timeoutMs, 8000);
    deepEqual(answer.payload.settings, {
      mailClass: 'USPS_GROUND_ADVANTAGE',
      rateIndicator: 'SP',
      processingCategory: 'MACHINABLE',
      CRID: 'SYN-CRID',
      MID: 'SYN-MID',
      accountType: 'EPS',
      accountNumber: 'SYN-EPS-1',
    });
  }
  equal(built('channel-endpoint', { channelAccount: 'SYN-ACCT', kind: 'USPS', endpoint: 'https://apis.syn.example', credentialVar: 'X', timeoutMs: '8000' }).ok, false);
});
