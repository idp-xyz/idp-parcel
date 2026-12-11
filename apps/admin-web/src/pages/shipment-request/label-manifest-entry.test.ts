import { formFieldLabels, notAcceptedTail } from '../../components/registration/answer-rows';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, initialGuidedValues } from '../../components/guided-form/guided-forms';
import { labelManifestDispatchOutcomeLabels, labelManifestForm, labelManifestOutcomeLabels, labelManifestTargets } from './label-manifest-entry';

function built(id: Parameters<typeof labelManifestForm>[0], values: Record<string, unknown>) {
  const definition = labelManifestForm(id);
  return buildGuidedPayload(definition, { ...initialGuidedValues(definition.fields), ...values });
}

test('清单经办两口各指自己的端点，都是逐格表单（录入结果要收文件，是另一张表单），后端的每个结果词都有说法', () => {
  deepEqual(
    labelManifestTargets.map((target) => target.endpoint),
    ['POST /label-manifests/establishments', 'POST /label-manifests/channel-dispatches'],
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

test('建立清单经登记面板示未受理：中文原因在前，那一格按表单上的名字说，英文原话只作服务端原话跟在后', () => {
  equal(labelManifestOutcomeLabels.INPUT_NOT_ACCEPTED.includes('refusal'), false);
  const labels = formFieldLabels(labelManifestTargets[0].form) ?? {};
  ok(labels.labels && labels.labels !== 'labels');
  equal(
    notAcceptedTail(
      { outcome: 'INPUT_NOT_ACCEPTED', cause: '册上没有面单交易 SYN-LT-9', field: 'labels', refusal: 'label transaction SYN-LT-9 does not exist' },
      labels,
    ),
    `原因：册上没有面单交易 SYN-LT-9；不成立的那一格：${labels.labels}；服务端说：label transaction SYN-LT-9 does not exist`,
  );
});
