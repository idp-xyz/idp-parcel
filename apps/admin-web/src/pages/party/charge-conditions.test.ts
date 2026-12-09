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

test('一行话：没声明照实说后果，声明了逐条说', () => {
  assert.equal(chargeConditionsText(undefined), '没声明：段运完也不形成供应商成本');
  assert.equal(
    chargeConditionsText([
      { reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_SEGMENT' },
      { reason: 'BOOKING', charged: false },
    ]),
    '实际履约（这一段运完）按段计；订舱不计费',
  );
});
