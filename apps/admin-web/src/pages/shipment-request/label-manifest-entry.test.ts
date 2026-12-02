import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, initialGuidedValues } from '../../components/guided-form/guided-forms';
import { labelManifestDispatchOutcomeLabels, labelManifestForm, labelManifestOutcomeLabels, labelManifestTargets } from './label-manifest-entry';

function built(id: Parameters<typeof labelManifestForm>[0], values: Record<string, unknown>) {
  const definition = labelManifestForm(id);
  return buildGuidedPayload(definition, { ...initialGuidedValues(definition.fields), ...values });
}

test('清单三口各指自己的端点，都是逐格表单，后端的每个结果词都有说法', () => {
  deepEqual(
    labelManifestTargets.map((target) => target.endpoint),
    ['POST /label-manifests/establishments', 'POST /label-manifests/channel-dispatches', 'POST /label-manifests/channel-results'],
  );
  for (const target of labelManifestTargets) ok(target.form, target.id);
  for (const outcome of ['APPLIED', 'ALREADY_APPLIED', 'INPUT_NOT_ACCEPTED', 'MANIFEST_NOT_FOUND', 'STATE_NOT_ADMITTED', 'WRITE_CONFLICT']) {
    ok(labelManifestOutcomeLabels[outcome], outcome);
  }
  for (const outcome of ['RESULT_RECORDED', 'RESULT_UNCERTAIN', 'CHANNEL_NOT_CONFIGURED', 'MANIFEST_NOT_OFFERED_BY_CHANNEL', 'STEP_REFUSED']) {
    ok(labelManifestDispatchOutcomeLabels[outcome], outcome);
  }
  ok(labelManifestDispatchOutcomeLabels.RESULT_UNCERTAIN.includes('不要重发'));
});

test('建立清单逐张指名面单，发件地址收进 origin，州可以不填', () => {
  const answer = built('establishment', {
    manifest: 'SYN-MF-1',
    channelAccount: 'SYN-ACCT',
    labels: [
      { transaction: 'SYN-LT-1', parcel: 'SYN-PARCEL-1' },
      { transaction: 'SYN-LT-2', parcel: 'SYN-PARCEL-2' },
    ],
    handoverDate: '2026-12-03',
    entryPostalCode: '90745',
    'origin.street': '1 Hub Rd',
    'origin.city': 'Carson',
    'origin.postalCode': '90745',
  });
  ok(answer.ok);
  if (answer.ok) {
    deepEqual(answer.payload.origin, { street: '1 Hub Rd', city: 'Carson', postalCode: '90745' });
    equal((answer.payload.labels as unknown[]).length, 2);
  }
  equal(built('establishment', { manifest: 'SYN-MF-1', channelAccount: 'SYN-ACCT', labels: [], handoverDate: '2026-12-03', entryPostalCode: '90745' }).ok, false);
  const seeded = initialGuidedValues(labelManifestForm('establishment').fields).manifest;
  ok(typeof seeded === 'string' && seeded.startsWith('MF-'));
});

test('录入清单结果：受理的要清单号，未受理的要原因，原件必填', () => {
  const base = { manifest: 'SYN-MF-1', observedAt: '2026-12-03T09:00:00+08:00', original: 'SYN-PORTAL-1' };
  const accepted = built('result', { ...base, accepted: true, channelReference: 'SYN-SCAN-1' });
  ok(accepted.ok);
  if (accepted.ok) deepEqual(accepted.payload, { ...base, accepted: true, channelReference: 'SYN-SCAN-1' });
  const noReference = built('result', { ...base, accepted: true });
  equal(noReference.ok, false);
  if (!noReference.ok) ok(noReference.formError?.includes('清单号'));
  const refused = built('result', { ...base, accepted: false, reason: 'SYN-LABEL-VOIDED' });
  ok(refused.ok);
  if (refused.ok) equal(refused.payload.accepted, false);
  equal(built('result', { ...base, accepted: false }).ok, false);
  equal(built('result', { ...base, original: '', accepted: true, channelReference: 'SYN-SCAN-1' }).ok, false);
});
