import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { registrationNumberHintOf } from './registration-number-hint';

test('号还没填时说这一类号该长什么样；带校验位的类型多说一句', () => {
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}' }, ''), { tone: 'muted', text: '9 位数字。' });
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}', checkDigit: 'LUHN' }, '  '), { tone: 'muted', text: '9 位数字，系统将核对校验位。' });
  // 无法转成自然语言的格式不向操作员展示正则表达式。
  equal(registrationNumberHintOf({ formatPattern: 'GB[0-9]{9}([0-9]{3})?' }, '')?.text, '请按登记文件填写。');
});

test('填了号当场说对不对：格式对、格式不对、格式对而校验位有误', () => {
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}' }, '000000000'), { tone: 'good', text: '格式正确' });
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}', checkDigit: 'LUHN' }, '000000018'), { tone: 'good', text: '校验通过' });
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}' }, '00000000'), { tone: 'bad', text: '格式有误，要求为 9 位数字。' });
  equal(registrationNumberHintOf({ formatPattern: '[0-9]{9}', checkDigit: 'LUHN' }, '000000019')?.tone, 'bad');
  equal(registrationNumberHintOf({ formatPattern: '[0-9]{9}', checkDigit: 'LUHN' }, '000000019')?.text.includes('校验位有误'), true);
});

test('类型没选或目录里查不到时不给提示', () => {
  equal(registrationNumberHintOf(undefined, '000000000'), null);
  equal(registrationNumberHintOf({ formatPattern: ' ' }, '000000000'), null);
});

test('没有可用的校验位算法时仅提示格式正确', () => {
  equal(registrationNumberHintOf({ formatPattern: '[0-9]{3}', checkDigit: 'SYN_UNKNOWN' }, '123')?.text, '格式正确');
});
