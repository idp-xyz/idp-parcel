import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import type { UnitRecord } from './api';
import { unitTargets, chooseTarget, unitPairs } from './unit-options';
import { convertQuantity } from './unit-convert';
import { filterUnits } from './rows';

function unit(
  code: string,
  category: string,
  baseUnit: string,
  factorToBase: string,
  symbol: string,
  nameZh: string,
  commonCode = code,
): UnitRecord {
  return { code, category, baseUnit, factorToBase, symbol, nameZh, nameEn: code, commonCode };
}
const entries = [
  unit('KG', 'WEIGHT', 'KG', '1', 'kg', '千克', 'KGM'),
  unit('G', 'WEIGHT', 'KG', '0.001', 'g', '克', 'GRM'),
  unit('LB', 'WEIGHT', 'KG', '0.45359237', 'lb', '磅', 'LBR'),
  unit('CM', 'LENGTH', 'CM', '1', 'cm', '厘米', 'CMT'),
  unit('M', 'LENGTH', 'CM', '100', 'm', '米', 'MTR'),
  unit('IN', 'LENGTH', 'CM', '2.54', 'in', '英寸', 'INH'),
  unit('M3', 'VOLUME', 'M3', '1', 'm³', '立方米', 'MTQ'),
  unit('CBM', 'VOLUME', 'M3', '1', 'm³', '立方米（CBM 写法）', 'MTQ'),
  unit('CM3', 'VOLUME', 'M3', '0.000001', 'cm³', '立方厘米', 'CMQ'),
  unit('ML', 'VOLUME', 'M3', '0.000001', 'mL', '毫升', 'MLT'),
  unit('IN3', 'VOLUME', 'M3', '0.000016387064', 'in³', '立方英寸', 'INQ'),
  unit('PCS', 'COUNT', 'PCS', '1', 'pcs', '件', 'H87'),
  unit('PIECE', 'COUNT', 'PCS', '1', 'pcs', '件（PIECE 写法）', 'H87'),
  unit('DZ', 'COUNT', 'PCS', '12', 'doz', '打', 'DZN'),
];
const codes = (rows: UnitRecord[]) => rows.map((x) => x.code);

test('短代码先精确命中；符号和国际代码可对应多种系统写法', () => {
  const search = (q: string) => codes(filterUnits(entries, { search: q, category: 'ALL' }));
  for (const code of ['G', 'M', 'IN', 'CM', 'M3', 'PCS']) deepEqual(search(code.toLowerCase()), [code]);
  for (const q of ['m³', 'mtq']) deepEqual(search(q), ['M3', 'CBM']);
  deepEqual(search('H87'), ['PCS', 'PIECE']);
  deepEqual(search('  公斤 '), ['KG']);
  deepEqual(search('LBS'), ['LB']);
  deepEqual(search('公分'), ['CM']);
  deepEqual(search('立方'), ['M3', 'CBM']);
  deepEqual(search('方'), ['M3', 'CBM']);
  deepEqual(codes(filterUnits(entries, { search: 'in', category: 'ALL', more: true })), ['IN', 'IN3']);
  deepEqual(codes(filterUnits(entries, { search: 'G', category: 'LENGTH' })), []);
  deepEqual(codes(filterUnits(entries, { search: 'M', category: 'VOLUME' })), []);
  deepEqual(codes(filterUnits(entries, { search: 'm3', category: 'ALL', more: true })), ['M3', 'CBM', 'CM3']);
});

test('保留原始代码，只合并目标别名，同值的立方厘米与毫升仍然互换', () => {
  const row = (code: string) => entries.find((x) => x.code === code)!;
  const targets = (code: string) => codes(unitTargets(row(code), entries));
  deepEqual(targets('DZ'), ['PCS']);
  deepEqual(targets('PIECE'), ['DZ']);
  deepEqual(targets('CBM'), ['CM3', 'ML', 'IN3']);
  deepEqual(targets('CM3'), ['M3', 'ML', 'IN3']);
  deepEqual(targets('ML'), ['M3', 'CM3', 'IN3']);
  deepEqual(convertQuantity('1', row('CM3'), row('ML')), { text: '1', exact: true });
  deepEqual(convertQuantity('1', row('ML'), row('CM3')), { text: '1', exact: true });
  deepEqual(convertQuantity('1', row('KG'), { ...row('LB'), baseUnit: 'G' }), null);
  deepEqual(convertQuantity('1', { ...row('KG'), factorToBase: '0' }, row('LB')), null);
});

test('换算对只取目录中可用的同类单位，来源切换后重选有效目标', () => {
  const row = (code: string) => entries.find((x) => x.code === code)!;
  deepEqual(chooseTarget(row('KG'), entries)?.code, 'LB');
  deepEqual(chooseTarget(row('CM3'), entries)?.code, 'ML');
  deepEqual(chooseTarget(row('KG'), entries, 'G')?.code, 'G');
  deepEqual(chooseTarget(row('KG'), entries, 'CM')?.code, 'LB');
  deepEqual(chooseTarget(row('KG'), [row('KG')]), undefined);
  deepEqual(
    unitPairs(entries).map(([a, b]) => a.code + '-' + b.code),
    ['KG-LB', 'KG-G', 'CM-IN', 'CM3-ML', 'DZ-PCS'],
  );
});
