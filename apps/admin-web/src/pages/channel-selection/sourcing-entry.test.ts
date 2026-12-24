import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, initialGuidedValues } from '../../components/guided-form/guided-forms';
import { channelSelectionSourcingTarget } from './sourcing-entry';

const form = channelSelectionSourcingTarget.form!;

const candidate = {
  candidate: 'SYN-CHANNEL-LABEL-GROUND-01',
  authorization: 'SYN-CAUTH-LABEL-GROUND-01',
  agreement: 'SYN-SUPPLIER-TRUNK-CN-SG-01',
  agreementVersion: 'v3',
  buyPlan: 'SYN-PLAN-CN-SG-COST-01',
  buyPlanVersion: 'v1',
};

function built(values: Record<string, unknown>) {
  return buildGuidedPayload(form, { ...initialGuidedValues(form.fields), ...values });
}

const base = { scope: 'SYN-SCOPE-01', pricingScope: 'SYN-PRICING-SCOPE-01', candidates: [candidate] };

test('定渠道：无约束时不带许用渠道，候选各格原样进载荷', () => {
  const answer = built({ ...base, constraint: 'UNCONSTRAINED' });
  ok(answer.ok);
  if (answer.ok) deepEqual(answer.payload, { ...base, constraint: 'UNCONSTRAINED' });
  equal(channelSelectionSourcingTarget.endpoint, 'POST /channel-selection-sourcing-registrations');
});

test('定渠道：约束与许用渠道要对得上，候选不能重复，候选缺一格拦下', () => {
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

test('定渠道：两格版本留空即随协议换版、随价卡调价，载荷里不带这两格', () => {
  const following = built({ ...base, constraint: 'UNCONSTRAINED', candidates: [{ ...candidate, agreementVersion: '', buyPlanVersion: '' }] });
  ok(following.ok);
  if (following.ok) {
    const [row] = following.payload.candidates as Record<string, unknown>[];
    equal(row.agreement, candidate.agreement);
    equal(row.agreementVersion ?? '', '');
    equal(row.buyPlanVersion ?? '', '');
  }
  const rows = form.fields.find((field) => field.path === 'candidates')?.rowFields ?? [];
  for (const path of ['agreementVersion', 'buyPlanVersion']) {
    const field = rows.find((row) => row.path === path);
    equal(field?.required, false);
    ok(field?.hint?.includes('留空即随'));
  }
});

test('一家都不登也立得住：这个业务范围此后没有渠道参加比价', () => {
  const answer = built({ ...base, constraint: 'UNCONSTRAINED', candidates: [] });
  ok(answer.ok);
  if (answer.ok) equal('candidates' in answer.payload, false);
});
