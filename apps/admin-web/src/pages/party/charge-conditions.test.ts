import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  NOT_CHARGED,
  chargeConditionChoicesOf,
  chargeConditionOptions,
  chargeConditionPaths,
  chargeConditionsPayloadOf,
  chargeConditionsText,
  customsSharesSeveralPlans,
  emptyChargeConditionChoices,
  missesEveryCost,
} from './charge-conditions';

test('各个原因默认没声明，载荷缺席、也不认领路径', () => {
  const empty = emptyChargeConditionChoices();
  assert.equal(chargeConditionsPayloadOf(empty), undefined);
  assert.deepEqual(chargeConditionPaths(empty), []);
});

test('声明了的原因按固定顺序送：计费带数量形，不计费不带', () => {
  const choices = { ...emptyChargeConditionChoices(), BOOKING: NOT_CHARGED, ACTUAL_FULFILLMENT: 'PER_SEGMENT' };
  assert.deepEqual(chargeConditionsPayloadOf(choices), [
    { reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_SEGMENT' },
    { reason: 'BOOKING', charged: false },
  ]);
  assert.deepEqual(chargeConditionPaths(choices), [
    'supplierAgreement.chargeConditions',
    'supplierAgreement.chargeConditions[0]',
    'supplierAgreement.chargeConditions[1]',
  ]);
});

test('读回的条件还原成草稿，再组载荷与读回一致', () => {
  const read = [
    { reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_PIECE' },
    { reason: 'FAILED_ATTEMPT', charged: false },
  ];
  assert.deepEqual(chargeConditionsPayloadOf(chargeConditionChoicesOf(read)), read);
});

test('每个原因只摆领域允许的数量形', () => {
  const values = (reason: string) => chargeConditionOptions(reason).map((option) => option.value);
  assert.deepEqual(values('ACTUAL_FULFILLMENT'), ['', 'PER_SEGMENT', 'PER_PIECE', NOT_CHARGED]);
  assert.deepEqual(values('FAILED_ATTEMPT'), ['', 'PER_ATTEMPT', 'PER_PIECE', NOT_CHARGED]);
  assert.deepEqual(values('CUSTOMS_CLEARANCE'), ['', 'PER_DECLARATION', 'PER_PIECE', NOT_CHARGED]);
});

test('一行话：没写照实说后果，写了逐条说', () => {
  assert.equal(chargeConditionsText(undefined), '没写：不会自动计成本');
  assert.equal(
    chargeConditionsText([
      { reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_SEGMENT' },
      { reason: 'BOOKING', charged: false },
    ]),
    '运完一段（实际履约）：按段收费；订舱：不收费',
  );
  assert.equal(
    chargeConditionsText([{ reason: 'CUSTOMS_CLEARANCE', charged: true, quantityForm: 'PER_DECLARATION' }]),
    '报关（海关全部放行）：按报关批次收费（一票一次）',
  );
});

test('运完一段与报关都没写才提醒：报关行的协议只写报关；写明不收费是写了', () => {
  assert.equal(missesEveryCost(undefined), true);
  assert.equal(missesEveryCost([{ reason: 'BOOKING', charged: false }]), true);
  assert.equal(missesEveryCost([{ reason: 'ACTUAL_FULFILLMENT', charged: false }]), false);
  assert.equal(missesEveryCost([{ reason: 'CUSTOMS_CLEARANCE', charged: true, quantityForm: 'PER_PIECE' }]), false);
});

test('报关收费与几张价格表写在一份协议里要提醒；一张价格表、没写或写明不收费都不提醒', () => {
  const customs = { ...emptyChargeConditionChoices(), CUSTOMS_CLEARANCE: 'PER_DECLARATION' };
  assert.equal(customsSharesSeveralPlans(customs, 2), true);
  assert.equal(customsSharesSeveralPlans(customs, 1), false);
  assert.equal(customsSharesSeveralPlans(emptyChargeConditionChoices(), 2), false);
  assert.equal(customsSharesSeveralPlans({ ...emptyChargeConditionChoices(), CUSTOMS_CLEARANCE: NOT_CHARGED }, 2), false);
});
