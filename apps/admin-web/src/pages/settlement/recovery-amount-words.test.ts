import { equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { emptyRefdataNames, setCurrentRefdataNames } from '../refdata-names';
import type { CompensationComputationRecord } from './claim-compensation-api';
import { freightSteps, referenceSteps } from './claim-compensation-words';
import type { RecoveryAmountDecisionRecord, RecoveryAmountStandingRecord } from './recovery-amount-api';
import {
  latestAmount,
  recoveryAmountAnswerText,
  recoveryAmountHoldText,
  recoveryAmountText,
  recoveryBlockTexts,
  recoveryLossRefusalText,
  supplierVoice,
} from './recovery-amount-words';

const computation: CompensationComputationRecord = {
  currency: 'CNY',
  terms: null,
  loss: null,
  weight: null,
  goods: null,
  rates: [],
  freight: [{ charge: 'SYN-OCC-1', feeItem: 'SYN-FEE-FREIGHT', currency: 'CNY', netMinor: '3200', confirmed: true }],
  goodsMinor: null,
  freightMinor: null,
  blocks: ['NO_TERMS'],
};
const decision: RecoveryAmountDecisionRecord = {
  sequence: 1, basis: 'SYN-AGREEMENT-1/v2', currency: 'CNY', goodsMinor: '5000', freightMinor: '3200', totalMinor: '8200', decidedBy: 'iss#op', decidedAt: '2026-12-17T08:00:00Z', computation,
};
const matter = { matter: 'REC-1', parcel: 'SYN-PARCEL-1', kind: 'LOSS', counterparty: 'SYN-CARRIER', agreement: 'SYN-AGREEMENT-1/v2', legalEntity: 'SYN-LE' };
const standing: RecoveryAmountStandingRecord = { matter, currency: 'CNY', computation, decisions: [decision] };

setCurrentRefdataNames({ ...emptyRefdataNames, currencyScales: new Map([['CNY', 2]]) });

// Covers: 同一张计算单说给供应商那头听——照的是协议，退的是它收我们的费用，不是客户付的运费。
test('向供应商要钱时说的是它收的费用', () => {
  equal(referenceSteps({ computation }, supplierVoice)[0].label, '它收的费用');
  const refunds = { ...computation, terms: { ruleVersion: 'SYN-AGREEMENT-1/v2', basis: 'NONE', ratioBasisPoints: 0, currency: 'CNY', freightRefundBasisPoints: 10000 }, freight: [], freightMinor: '0' };
  match(freightSteps(refunds as CompensationComputationRecord, supplierVoice)[0].note ?? '', /没有查到它/);
});

test('协议没写赔多少与不凭协议追是两句话；算不出来的每一处都说得出怎么往下办', () => {
  match(recoveryBlockTexts(standing)[0], /协议没有写/);
  match(recoveryBlockTexts({ ...standing, matter: { ...matter, agreement: undefined } })[0], /不凭供应商协议/);
  for (const block of ['LOSS_MISSING', 'RATE_MISSING', 'WEIGHT_MISSING', 'FREIGHT_SHARED']) {
    const [text] = recoveryBlockTexts({ ...standing, computation: { ...computation, blocks: [block] } });
    ok(!text.includes(block), `${block} 没有译成话`);
    ok(!text.includes('客户下单时适用'), `${block} 说的还是赔客户的规则`);
  }
  equal(recoveryBlockTexts({ ...standing, computation: undefined }).length, 0);
});

test('核定了多少、几次里以最后一次为准', () => {
  match(recoveryAmountText(decision), /^追货值 50\.00.*，追运费 32\.00/);
  match(recoveryAmountText({ ...decision, freightMinor: '0' }), /^追货值 50\.00[^，]*$/);
  equal(latestAmount([{ ...decision, sequence: 2 }, decision])?.sequence, 2);
  equal(latestAmount([]), undefined);
});

test('核定的答复与核定不了的缘故都说成话', () => {
  match(recoveryAmountAnswerText({ outcome: 'RECOVERY_AMOUNT_DECIDED', standing }), /应追偿金额已核定：82\.00/);
  match(recoveryAmountAnswerText({ outcome: 'RECOVERY_AMOUNT_STALE' }), /别人核定过/);
  match(recoveryAmountAnswerText({ outcome: 'RECOVERY_AMOUNT_HELD', standing: { ...standing, hold: 'CURRENCY_REQUIRED' } }), /哪种币/);
  for (const hold of ['MATTER_CLOSED', 'ALREADY_ACCEPTED']) ok(!recoveryAmountHoldText(hold).includes(hold));
  for (const refusal of ['CURRENCY_UNKNOWN', 'LOSS_CURRENCY_UNKNOWN', 'LOSS_OVER_DECLARED_VALUE', 'LOSS_NOT_USED', 'REASON_REQUIRED', 'NOTHING_TO_RECOVER', 'UNCHANGED', 'INVALID_AMOUNT']) {
    ok(!recoveryAmountAnswerText({ outcome: 'NOT_ACCEPTED', refusal }).includes(refusal), refusal);
  }
  for (const refusal of ['CURRENCY_UNKNOWN', 'OVER_DECLARED', 'NOT_USED']) ok(!recoveryLossRefusalText(refusal).includes(refusal), refusal);
});
