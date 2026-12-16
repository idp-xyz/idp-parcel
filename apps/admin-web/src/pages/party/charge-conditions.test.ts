import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  NOT_CHARGED,
  chargeConditionChoicesOf,
  chargeConditionOptions,
  chargeConditionPaths,
  chargeConditionsPayloadOf,
  chargeConditionsText,
  emptyChargeConditionChoices,
  missesFulfillmentCharge,
} from './charge-conditions';

test('四个原因默认没声明，载荷缺席、也不认领路径', () => {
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
});

test('一行话：没写照实说后果，写了逐条说', () => {
  assert.equal(chargeConditionsText(undefined), '没写：货运完也不计成本');
  assert.equal(
    chargeConditionsText([
      { reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_SEGMENT' },
      { reason: 'BOOKING', charged: false },
    ]),
    '运完一段（实际履约）：按段收费；订舱：不收费',
  );
});

test('没写运完一段怎么收费要提醒；写明不收费是写了', () => {
  assert.equal(missesFulfillmentCharge(undefined), true);
  assert.equal(missesFulfillmentCharge([{ reason: 'BOOKING', charged: false }]), true);
  assert.equal(missesFulfillmentCharge([{ reason: 'ACTUAL_FULFILLMENT', charged: false }]), false);
});
