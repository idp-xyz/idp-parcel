import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { operatorNamesOf } from '../operator-access/operator-names';
import { registrantLabel, registrationLine } from './registrant';

const operator = 'https://issuer.example.invalid#SYN-OPERATOR-01';
const names = operatorNamesOf([{ operator, name: '合成操作者甲' }]);

// Covers: 登了姓名示姓名，没登示 sub 那一截；册上没记的说「未记录」，不编成某个人。
test('a registrant reads as a name, else the subject, else unrecorded', () => {
  equal(registrantLabel(operator, names), '合成操作者甲');
  equal(registrantLabel(operator), 'SYN-OPERATOR-01');
  equal(registrantLabel(undefined, names), '未记录');
});

// Covers: 「谁在什么时候登的」一句；没记登记人的只说时间并注明。
test('the registration line names who and when', () => {
  equal(registrationLine(operator, '2026-12-03 10:21', names), '合成操作者甲 登记于 2026-12-03 10:21');
  equal(registrationLine(undefined, '2026-12-03 10:21', names), '登记于 2026-12-03 10:21（登记人未记录）');
});
