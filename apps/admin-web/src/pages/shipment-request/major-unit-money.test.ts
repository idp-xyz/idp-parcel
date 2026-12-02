import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { decimalMoney, majorUnitMoney } from './major-unit-money';

test('主单位的费用行按目录小数位补齐尾零；补不了的照原样', () => {
  equal(decimalMoney('91', 'CNY', 2), '91.00 CNY');
  equal(decimalMoney('91.5', 'CNY', 2), '91.50 CNY');
  equal(decimalMoney('1234.5', 'CNY', 2), '1,234.50 CNY');
  equal(decimalMoney('-91', 'CNY', 2), '-91.00 CNY');
  equal(decimalMoney('9100', 'JPY', 0), '9,100 JPY');
  // 只补不舍：小数位比目录多就不动它。
  equal(decimalMoney('91.125', 'CNY', 2), '91.125 CNY');
  equal(decimalMoney('91', 'CNY', undefined), '91 CNY');
  equal(decimalMoney('N/A', 'CNY', 2), 'N/A CNY');
});

test('按目录小数位把最小币单位写成主单位', () => {
  equal(majorUnitMoney('9100', 'CNY', 2), '91.00 CNY');
  equal(majorUnitMoney('5', 'CNY', 2), '0.05 CNY');
  equal(majorUnitMoney('100', 'CNY', 2), '1.00 CNY');
  equal(majorUnitMoney('123400', 'CNY', 2), '1,234.00 CNY');
  equal(majorUnitMoney('-9100', 'CNY', 2), '-91.00 CNY');
  equal(majorUnitMoney('9100', 'JPY', 0), '9,100 JPY');
  equal(majorUnitMoney('1234', 'KWD', 3), '1.234 KWD');
});

test('小数位缺席或金额不是整数串时不换算', () => {
  equal(majorUnitMoney('9100', 'CNY', undefined), '9,100 CNY');
  equal(majorUnitMoney('91.00', 'CNY', 2), '91.00 CNY');
  equal(majorUnitMoney(undefined, 'CNY', 2), '');
});
