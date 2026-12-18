import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { UnitRecord } from './api';
import { convertQuantity, quantityProblem } from './unit-convert';

function unit(code: string, category: string, baseUnit: string, factorToBase: string): UnitRecord {
  return { code, nameZh: code, nameEn: code, symbol: code, commonCode: code, category, baseUnit, factorToBase };
}

const kg = unit('KG', 'WEIGHT', 'KG', '1');
const lb = unit('LB', 'WEIGHT', 'KG', '0.45359237');
const oz = unit('OZ', 'WEIGHT', 'KG', '0.028349523125');
const mg = unit('MG', 'WEIGHT', 'KG', '0.000001');
const cm = unit('CM', 'LENGTH', 'CM', '1');
const inch = unit('IN', 'LENGTH', 'CM', '2.54');

// Covers: 换算不经浮点——除得尽的一位不差。70 磅经浮点会算成 31.751465899999997 千克。
test('除得尽的换算写全、标精确', () => {
  deepEqual(convertQuantity('70', lb, kg), { text: '31.7514659', exact: true });
  deepEqual(convertQuantity('1', oz, kg), { text: '0.028349523125', exact: true });
  deepEqual(convertQuantity('16', oz, lb), { text: '1', exact: true });
  deepEqual(convertQuantity('12.5', inch, cm), { text: '31.75', exact: true });
  deepEqual(convertQuantity('1,000', kg, mg), { text: '1,000,000,000', exact: true });
  deepEqual(convertQuantity('0', lb, kg), { text: '0', exact: true });
});

// Covers: 除不尽的取六位有效数字并标近似；不足 1 的从第一个非零位数起。
test('除不尽的换算取近似并如实标出', () => {
  deepEqual(convertQuantity('1', kg, lb), { text: '2.20462', exact: false });
  deepEqual(convertQuantity('30', kg, lb), { text: '66.1387', exact: false });
  deepEqual(convertQuantity('500000', kg, lb), { text: '1,102,310', exact: false });
  deepEqual(convertQuantity('1', mg, lb), { text: '0.00000220462', exact: false });
  deepEqual(convertQuantity('1', cm, inch), { text: '0.393701', exact: false });
});

test('不同类别、读不成数的都没有换算', () => {
  equal(convertQuantity('1', kg, cm), null);
  equal(convertQuantity('', kg, lb), null);
  equal(convertQuantity('-1', kg, lb), null);
  equal(convertQuantity('1e3', kg, lb), null);
  equal(quantityProblem(''), null);
  equal(quantityProblem('70'), null);
  equal(quantityProblem('七十') !== null, true);
});

test('不擅自去掉小数逗号或不规则分隔符，非法输入不给换算结果', () => {
  for (const text of ['1,2', '12,34', '1,,2', '1.2,5', '1234,567', '1,', ',1', '12,345,67', '12.3.4', '9'.repeat(49)]) {
    equal(!!quantityProblem(text), true, text);
    equal(convertQuantity(text, lb, kg), null, text);
  }
  equal(quantityProblem('  1,000.25  '), null);
  deepEqual(convertQuantity('1,000.25', kg, mg), { text: '1,000,250,000', exact: true });
  equal(quantityProblem('  '), null);
  equal(convertQuantity('  ', kg, lb), null);
});

test('极小有限小数不截断，非零的近似值不会误报零，进位可跨整数位', () => {
  const tiny = '0.' + '0'.repeat(43) + '1';
  deepEqual(convertQuantity(tiny, mg, kg), { text: '0.' + '0'.repeat(49) + '1', exact: true });
  deepEqual(convertQuantity(tiny, kg, lb), { text: '0.' + '0'.repeat(43) + '220462', exact: false });
  deepEqual(convertQuantity('2999999', kg, unit('K3', 'WEIGHT', 'KG', '3')), { text: '1,000,000', exact: false });
});
