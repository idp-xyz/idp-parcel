import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, initialGuidedValues } from '../../components/guided-form/guided-forms';
import {
  secondsInWords,
  trackingSourceEndpointForm,
  trackingSourceEndpointOutcomeLabels,
  trackingSourceEndpointProblemNote,
  trackingSourceEndpointTarget,
} from './tracking-source-endpoints';

const filled = {
  source: 'SYN-TRACKING-SOURCE-01',
  kind: 'USPS',
  endpoint: 'https://tracking.example.invalid',
  credentialVar: 'IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS',
  timeoutMs: '10000',
  assigner: 'SYN-ASSIGNER-01',
  pullIntervalSeconds: '3600',
  pullWindowSeconds: '2592000',
  maxSubjectsPerBeat: '50',
};

function built(values: Record<string, unknown>) {
  return buildGuidedPayload(trackingSourceEndpointForm, { ...initialGuidedValues(trackingSourceEndpointForm.fields), ...values });
}

test('登记轨迹源端点：九格都必填，几格数字按整数进载荷', () => {
  const answer = built(filled);
  ok(answer.ok);
  if (answer.ok) {
    deepEqual(answer.payload, { ...filled, timeoutMs: 10000, pullIntervalSeconds: 3600, pullWindowSeconds: 2592000, maxSubjectsPerBeat: 50 });
  }
  for (const path of Object.keys(filled)) {
    const missing = built({ ...filled, [path]: '' });
    equal(missing.ok, false, path);
    if (!missing.ok) ok(missing.errors[path], path);
  }
  equal(built({ ...filled, timeoutMs: '0' }).ok, false);
  equal(trackingSourceEndpointTarget.endpoint, 'POST /transport-fulfillment-tracking-source-endpoint-registrations');
});

test('问多久为止短于隔多久再问，表单拦下', () => {
  const answer = built({ ...filled, pullIntervalSeconds: '7200', pullWindowSeconds: '3600' });
  equal(answer.ok, false);
  if (!answer.ok) ok(answer.formError?.includes('只会被问一次'));
});

test('后端的结果词与错误码都有说法，秒数说成人读的话', () => {
  ok(trackingSourceEndpointOutcomeLabels.ENDPOINT_REGISTERED);
  ok(trackingSourceEndpointOutcomeLabels.INPUT_NOT_ACCEPTED.includes('refusal'));
  ok(trackingSourceEndpointProblemNote('OPERATOR_NOT_GRANTED').includes('登记册配置'));
  equal(secondsInWords(2592000), '30 天');
  equal(secondsInWords(3600), '1 小时');
  equal(secondsInWords(900), '15 分钟');
  equal(secondsInWords(45), '45 秒');
});
