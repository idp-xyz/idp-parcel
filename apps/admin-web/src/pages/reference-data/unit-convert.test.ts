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
  deepEqual(convertQuantity('500000', kg, lb), { text: '1,102,311.31', exact: false });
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
