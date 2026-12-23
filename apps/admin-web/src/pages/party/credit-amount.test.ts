import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { creditCurrencies, creditLimitText, creditRatioText, majorTextOf, minorTextOf, percentInputOf, pointsTextOf } from './credit-amount';

const scale = (code: string) => (code === 'JPY' ? 0 : 2);

test('金额按元填、按最小单位存；日元没有小数；空着不等于 0', () => {
  deepEqual(minorTextOf('50000', 'CNY', scale), { minor: '5000000' });
  deepEqual(minorTextOf('50000', 'JPY', scale), { minor: '50000' });
  deepEqual(minorTextOf(' ', 'CNY', scale), { minor: '' });
  equal(minorTextOf('0', 'CNY', scale).minor, '0');
  const bad = minorTextOf('1.234', 'CNY', scale);
  equal(bad.minor, '');
  ok(bad.issue);
});

test('存着的数额还原成填的样子：0 要显出来，不能像没填', () => {
  equal(majorTextOf('5000000', 'CNY', scale), '50000.00');
  equal(majorTextOf('0', 'CNY', scale), '0');
  equal(majorTextOf('', 'CNY', scale), '');
});

test('比例按百分数填、按万分数存', () => {
  deepEqual(pointsTextOf('80'), { points: '8000' });
  equal(percentInputOf('8000'), '80');
  equal(percentInputOf(''), '');
  ok(pointsTextOf('百分之八十').issue);
});

test('这家公司账期用着的币种排在前面，预付的和别家的不算', () => {
  const row = (currency: string, method = 'TERMS', legalEntity = 'SYN-LE') => ({ currency, method, legalEntity });
  deepEqual(creditCurrencies([row('USD'), row('CNY'), row('CNY'), row('EUR', 'PREPAID'), row('GBP', 'TERMS', 'SYN-LE-2')], 'SYN-LE'), ['CNY', 'USD']);
});

test('念额度：0 是不给信用；册上不记币种，没有小数的币种另说一遍；比例没写按什么算要说出来', () => {
  equal(creditLimitText(0), '0，不给信用');
  equal(creditLimitText(123456), '1,234.56（日元等没有小数的币种是 123,456）');
  equal(creditRatioText(1250, 'POSTED_BALANCE'), '入账余额的 12.5%');
  equal(creditRatioText(1500), '15%，没写按什么算');
});
