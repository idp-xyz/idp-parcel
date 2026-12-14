import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { registrationNumberHintOf } from './registration-number-hint';

test('号还没填时说这一类号该长什么样；带校验位的类型多说一句', () => {
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}' }, ''), { tone: 'muted', text: '9 位数字。' });
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}', checkDigit: 'LUHN' }, '  '), { tone: 'muted', text: '9 位数字；登记时核对校验位。' });
  // 读不成话的格式照摆正则，不装懂。
  equal(registrationNumberHintOf({ formatPattern: 'GB[0-9]{9}([0-9]{3})?' }, '')?.text, '格式 GB[0-9]{9}([0-9]{3})?。');
});

test('填了号当场说对不对：格式对、格式不对、格式对而校验位不对', () => {
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}' }, '000000000'), { tone: 'good', text: '格式对上了。' });
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}', checkDigit: 'LUHN' }, '000000018'), { tone: 'good', text: '格式对上了，校验位也对。' });
  deepEqual(registrationNumberHintOf({ formatPattern: '[0-9]{9}' }, '00000000'), { tone: 'bad', text: '和这一类号的格式对不上。应为：9 位数字。' });
  equal(registrationNumberHintOf({ formatPattern: '[0-9]{9}', checkDigit: 'LUHN' }, '000000019')?.tone, 'bad');
  equal(registrationNumberHintOf({ formatPattern: '[0-9]{9}', checkDigit: 'LUHN' }, '000000019')?.text.includes('校验位不对'), true);
});

test('类型没选或目录里查不到时不给提示', () => {
  equal(registrationNumberHintOf(undefined, '000000000'), null);
  equal(registrationNumberHintOf({ formatPattern: ' ' }, '000000000'), null);
});
