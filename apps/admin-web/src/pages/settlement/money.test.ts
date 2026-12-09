import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { formatMinorAmount, formatMoney, isPositiveMinorAmount } from './money';

// 本文件钉金额的屏上写法：币种目录读回之前与没有这个币种时，最小币单位的整数串只加千分位；读回之后按小数位写成主单位。

test('币种目录没读回时，最小币单位整数串只加千分位、带币种', () => {
  equal(formatMoney('1536', 'CNY'), '1,536 CNY');
  equal(formatMoney('1234567', 'USD'), '1,234,567 USD');
  equal(formatMoney('384', 'CNY'), '384 CNY');
  equal(formatMoney('-120000', 'CNY'), '-120,000 CNY');
});

test('币种空时只出数；金额缺席出空串；非整数串原样回显', () => {
  equal(formatMoney('1000', ''), '1,000');
  equal(formatMoney(undefined, 'CNY'), '');
  equal(formatMoney('384.00', 'CNY'), '384.00 CNY');
});

test('已扣金额是否为正：0 与全零串不算，非整数串不算', () => {
  equal(isPositiveMinorAmount('500'), true);
  equal(isPositiveMinorAmount('0'), false);
  equal(isPositiveMinorAmount('000'), false);
  equal(isPositiveMinorAmount(undefined), false);
  equal(isPositiveMinorAmount('5.00'), false);
});

test('币种目录读回之后按主单位写：91.00 元不写成 9,100', () => {
  const names = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2], ['JPY', 0], ['KWD', 3]]) };
  equal(formatMoney('9100', 'CNY', 'CNY', names), '91.00 CNY');
  equal(formatMoney('12345678', 'CNY', 'CNY', names), '123,456.78 CNY');
  equal(formatMoney('5', 'CNY', 'CNY', names), '0.05 CNY');
  equal(formatMoney('-120000', 'CNY', 'CNY', names), '-1,200.00 CNY');
  equal(formatMoney('9100', 'JPY', 'JPY', names), '9,100 JPY');
  equal(formatMoney('1500', 'KWD', 'KWD', names), '1.500 KWD');
});

test('只出数的格按指明的币种换算，不带币种码；目录里没有的币种退回最小单位', () => {
  const names = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2]]) };
  equal(formatMoney('9100', '', 'CNY', names), '91.00');
  equal(formatMoney('9100', 'XTS', 'XTS', names), '9,100 XTS');
  equal(formatMinorAmount('9100', 'CNY'), '9,100 CNY');
});
