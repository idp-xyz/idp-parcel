import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, carriedGuidedValues, initialGuidedValues, suggestionsOf } from '../../components/guided-form/guided-forms';
import type { ChannelAccountUseRecord, ChannelProductRecord, SupplierAgreementRecord } from '../party/api';
import type { PriceCardRecord } from '../pricing/api';
import {
  channelSelectionEntryProblemNote,
  channelSelectionSourcingForm,
  channelSelectionSourcingTarget,
  channelSelectionSourcingTargetWith,
  emptySourcingRegisters,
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

function authorization(authorizationId: string, channel: string, extra: Partial<ChannelAccountUseRecord> = {}): ChannelAccountUseRecord {
  return {
    tenantId: 'SYN-TENANT-01',
    authorizationId,
    revision: 1,
    account: `ACCT-${authorizationId}`,
    grantor: 'SYN-PARTY-GRANTOR',
    grantee: 'SYN-TENANT-01',
    channel,
    scope: 'SYN-SCOPE-01',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    status: 'PUBLISHED',
    publishedAt: '2026-01-01T00:00:00Z',
    registeredAt: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

function channelProduct(channelProductId: string, providerPartyId: string, revision = 1): ChannelProductRecord {
  return {
    tenantId: 'SYN-TENANT-01',
    channelProductId,
    revision,
    name: channelProductId,
    providerPartyId,
    basis: 'SYN-BASIS',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    registeredAt: '2026-01-01T00:00:00Z',
  };
}

function agreement(objectId: string, version: string, supplier: string, publishedAt: string, plans: { main?: string; more?: string[] } = {}): SupplierAgreementRecord {
  return {
    objectId,
    version,
    scope: 'SYN-SCOPE-01',
    status: 'PUBLISHED',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    publishedAt,
    contentRegistered: true,
    supplier,
    ...(plans.main ? { purchasePlan: plans.main } : {}),
    ...(plans.more ? { additionalPurchasePlans: plans.more } : {}),
  };
}

function card(planId: string, scope: string, direction: string): PriceCardRecord {
  return { planId, planVersion: 'v1', direction, purpose: 'COST', scope } as PriceCardRecord;
}

test('登记取数的建议值：范围与计价范围列在顶层；授权、协议按这一行的候选渠道收窄，价卡方案按这一行的协议收窄', () => {
  const registers = {
    ...emptySourcingRegisters,
    scopes: [{ scope: 'SYN-SCOPE-02', name: '合成范围乙' }, { scope: 'SYN-SCOPE-01', name: '合成范围甲' }],
    priceCards: [card('P1', 'SYN-PRICING-SCOPE-01', 'BUY'), card('P2', 'SYN-PRICING-SCOPE-01', 'BUY'), card('P3', 'SYN-SELL-SCOPE', 'SELL')],
    authorizations: [
      authorization('AUTH-1', 'CH-A'),
      authorization('AUTH-2', 'CH-B'),
      authorization('AUTH-3', 'CH-A', { status: 'REVOKED' }),
      authorization('AUTH-4', 'CH-A', { effectiveEndsAt: '2026-02-01T00:00:00Z' }),
      authorization('AUTH-4', 'CH-A', { revision: 2, effectiveEndsAt: '2026-03-01T00:00:00Z' }),
    ],
    channelProducts: [channelProduct('CH-A', 'SUP-OLD'), channelProduct('CH-A', 'SUP-1', 2), channelProduct('CH-B', 'SUP-2')],
    agreements: [
      agreement('AGR-1', 'v1', 'SUP-1', '2026-01-01T00:00:00Z', { main: 'PLAN-OLD' }),
      agreement('AGR-1', 'v2', 'SUP-1', '2026-06-01T00:00:00Z', { main: 'PLAN-MAIN', more: ['PLAN-EXTRA', 'PLAN-MAIN'] }),
      agreement('AGR-2', 'v1', 'SUP-2', '2026-01-01T00:00:00Z', { main: 'PLAN-B' }),
      agreement('AGR-3', 'v1', 'SUP-OLD', '2026-01-01T00:00:00Z', { main: 'PLAN-C' }),
    ],
  };
  const form = channelSelectionSourcingTargetWith(null, registers).form!;
  const top = (path: string) => form.fields.find((field) => field.path === path)!;
  const sub = (path: string) => top('candidates').rowFields!.find((field) => field.path === path)!;
  const values = (field: Parameters<typeof suggestionsOf>[0], row: Record<string, unknown>) => suggestionsOf(field, row).map((option) => option.value);

  deepEqual(suggestionsOf(top('scope'), {}), [
    { value: 'SYN-SCOPE-01', label: '合成范围甲' },
    { value: 'SYN-SCOPE-02', label: '合成范围乙' },
  ]);
  deepEqual(suggestionsOf(top('pricingScope'), {}), [{ value: 'SYN-PRICING-SCOPE-01', label: '成本卡 2 张' }]);

  deepEqual(values(sub('authorization'), { candidate: 'CH-A' }), ['AUTH-1'], '撤销的、过期的都不列');
  deepEqual(values(sub('authorization'), { candidate: '' }), [], '没选候选渠道就不列');
  deepEqual(values(sub('agreement'), { candidate: 'CH-A' }), ['AGR-1'], '按渠道产品最新一版的服务方');
  deepEqual(values(sub('agreement'), { candidate: 'CH-B' }), ['AGR-2']);
  deepEqual(values(sub('buyPlan'), { agreement: 'AGR-1', agreementVersion: '' }), ['PLAN-MAIN', 'PLAN-EXTRA'], '留空按最新一版，主方案在前、不重复');
  deepEqual(values(sub('buyPlan'), { agreement: 'AGR-1', agreementVersion: 'v1' }), ['PLAN-OLD'], '填了版本按那一版');
  deepEqual(values(sub('buyPlan'), { agreement: '', agreementVersion: '' }), []);

  const answer = buildGuidedPayload(form, { ...initialGuidedValues(form.fields), ...base, constraint: 'UNCONSTRAINED' });
  ok(answer.ok, '挂了建议值的表单载荷照旧');
  if (answer.ok) deepEqual(answer.payload, { ...base, constraint: 'UNCONSTRAINED' });
});
