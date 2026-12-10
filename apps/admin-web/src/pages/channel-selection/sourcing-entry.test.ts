import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, carriedGuidedValues, initialGuidedValues } from '../../components/guided-form/guided-forms';
import {
  channelSelectionEntryProblemNote,
  channelSelectionSourcingForm,
  channelSelectionSourcingTarget,
  channelSelectionSourcingTargetWith,
  tieRulingPrefill,
  tieRulingTarget,
} from './sourcing-entry';

const candidate = {
  candidate: 'SYN-CHANNEL-LABEL-GROUND-01',
  authorization: 'SYN-CAUTH-LABEL-GROUND-01',
  agreement: 'SYN-SUPPLIER-TRUNK-CN-SG-01',
  agreementVersion: 'v3',
  buyPlan: 'SYN-PLAN-CN-SG-COST-01',
  buyPlanVersion: 'v1',
};

function built(values: Record<string, unknown>) {
  return buildGuidedPayload(channelSelectionSourcingForm, { ...initialGuidedValues(channelSelectionSourcingForm.fields), ...values });
}

const base = { scope: 'SYN-SCOPE-01', pricingScope: 'SYN-PRICING-SCOPE-01', candidates: [candidate] };

test('登记取数：无约束时不带许用渠道，候选各格原样进载荷', () => {
  const answer = built({ ...base, constraint: 'UNCONSTRAINED' });
  ok(answer.ok);
  if (answer.ok) deepEqual(answer.payload, { ...base, constraint: 'UNCONSTRAINED' });
  equal(channelSelectionSourcingTarget.endpoint, 'POST /channel-selection-sourcing-registrations');
});

test('登记取数：渠道产品册读得到时候选渠道从册里选，载荷照旧；读不到退回手填', () => {
  const options = [{ value: candidate.candidate, label: '合成地面 · SYN-CHANNEL-LABEL-GROUND-01' }];
  const picked = channelSelectionSourcingTargetWith(options).form!;
  const row = picked.fields.find((field) => field.path === 'candidates')?.rowFields?.find((field) => field.path === 'candidate');
  equal(row?.kind, 'select');
  deepEqual(row?.options, options);
  const answer = buildGuidedPayload(picked, { ...initialGuidedValues(picked.fields), ...base, constraint: 'UNCONSTRAINED' });
  ok(answer.ok);
  if (answer.ok) deepEqual(answer.payload, { ...base, constraint: 'UNCONSTRAINED' });
  equal(channelSelectionSourcingTargetWith(null), channelSelectionSourcingTarget);
});

test('登记取数：约束与许用渠道要对得上，候选不能重复，候选缺一格拦下', () => {
  const constrained = built({ ...base, constraint: 'CONSTRAINED', allowedChannels: 'SYN-CHANNEL-LABEL-GROUND-01\nSYN-CHANNEL-LABEL-PRIORITY-01' });
  ok(constrained.ok);
  if (constrained.ok) deepEqual(constrained.payload.allowedChannels, ['SYN-CHANNEL-LABEL-GROUND-01', 'SYN-CHANNEL-LABEL-PRIORITY-01']);

  const noAllowed = built({ ...base, constraint: 'CONSTRAINED' });
  equal(noAllowed.ok, false);
  if (!noAllowed.ok) ok(noAllowed.formError?.includes('至少点名一个'));

  const strayAllowed = built({ ...base, constraint: 'UNCONSTRAINED', allowedChannels: 'SYN-CHANNEL-LABEL-GROUND-01' });
  equal(strayAllowed.ok, false);

  const twice = built({ ...base, constraint: 'UNCONSTRAINED', candidates: [candidate, candidate] });
  equal(twice.ok, false);
  if (!twice.ok) ok(twice.formError?.includes('登了两行'));

  const partial = built({ ...base, constraint: 'UNCONSTRAINED', candidates: [{ ...candidate, buyPlan: '' }] });
  equal(partial.ok, false);
  if (!partial.ok) ok(partial.errors['candidates[0].buyPlan']);

  equal(built({ ...base, constraint: '' }).ok, false);
});

test('登记取数：两格版本留空即随协议换版、随价卡调价，载荷里不带这两格', () => {
  const following = built({ ...base, constraint: 'UNCONSTRAINED', candidates: [{ ...candidate, agreementVersion: '', buyPlanVersion: '' }] });
  ok(following.ok);
  if (following.ok) {
    const [row] = following.payload.candidates as Record<string, unknown>[];
    equal(row.agreement, candidate.agreement);
    equal(row.agreementVersion ?? '', '');
    equal(row.buyPlanVersion ?? '', '');
  }
  const rows = channelSelectionSourcingForm.fields.find((field) => field.path === 'candidates')?.rowFields ?? [];
  for (const path of ['agreementVersion', 'buyPlanVersion']) {
    const field = rows.find((row) => row.path === path);
    equal(field?.required, false);
    ok(field?.hint?.includes('留空即随'));
  }
});

test('一个候选都不登也立得住：这个范围此后无人参选', () => {
  const answer = built({ ...base, constraint: 'UNCONSTRAINED', candidates: [] });
  ok(answer.ok);
  if (answer.ok) equal('candidates' in answer.payload, false);
});

test('裁决并列用的是面单页那一口，从并列决定带范围、映射、点名的渠道与比的那件包裹', () => {
  equal(tieRulingTarget.endpoint, 'POST /label-transactions/tie-rulings');
  ok(tieRulingTarget.form);
  const prefill = tieRulingPrefill({ scope: 'SYN-SCOPE-01', mapping: 'SYN-MAP-CN-SG-LABEL-01' }, 'SYN-CHANNEL-LABEL-PRIORITY-01');
  deepEqual(carriedGuidedValues(tieRulingTarget.form?.fields ?? [], prefill), prefill);
  const withParcel = tieRulingPrefill({ scope: 'SYN-SCOPE-01', mapping: 'SYN-MAP-CN-SG-LABEL-01', parcel: 'DPCL-1' }, 'SYN-CHANNEL-LABEL-PRIORITY-01');
  deepEqual(carriedGuidedValues(tieRulingTarget.form?.fields ?? [], withParcel), { ...prefill, parcels: 'DPCL-1' });
  const filled = buildGuidedPayload(tieRulingTarget.form!, {
    ...initialGuidedValues(tieRulingTarget.form!.fields, withParcel),
    basis: 'SYN-RULING-BASIS',
  });
  ok(filled.ok);
  if (filled.ok) deepEqual(filled.payload.parcels, ['DPCL-1']);
});

test('错误码说明分得开格式不对、未授予与择优停下', () => {
  ok(channelSelectionEntryProblemNote('MALFORMED_REQUEST').includes('候选'));
  ok(channelSelectionEntryProblemNote('OPERATOR_NOT_GRANTED').includes('裁决渠道并列'));
  ok(channelSelectionEntryProblemNote('SHIPMENT_REQUEST_NOT_VISIBLE').includes('数据可见范围'));
  ok(channelSelectionEntryProblemNote('CHANNEL_SELECTION_STOPPED').includes('择优停下'));
  ok(channelSelectionEntryProblemNote('SOMETHING_ELSE').includes('SOMETHING_ELSE'));
  ok(channelSelectionEntryProblemNote('CHANNEL_BASIS_TRANSLATION_STOPPED', 'AGREEMENT_NOT_EFFECTIVE').includes('随协议换版'));
  ok(channelSelectionEntryProblemNote('CHANNEL_BASIS_TRANSLATION_STOPPED').includes('没有建立交易'));
});
