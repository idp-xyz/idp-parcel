import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { accountNumberHintOf, swiftCodeHintOf } from './bank-account-hints';

// 两个 IBAN 都是各国银行公开文档里的示例号，不是任何真实账户。
test('账号像 IBAN 才核校验位：对得上说对，抄错一位提醒，不像 IBAN 不说话', () => {
  deepEqual(accountNumberHintOf('GB82 WEST 1234 5698 7654 32'), { tone: 'good', text: '是 IBAN，校验位对得上。' });
  equal(accountNumberHintOf('de89370400440532013000')?.tone, 'good');
  equal(accountNumberHintOf('GB82 WEST 1234 5698 7654 33')?.tone, 'warn');
  equal(accountNumberHintOf('6222 0000 0000 0000 000'), null);
  equal(accountNumberHintOf('SYN-ACCT-0001'), null);
  equal(accountNumberHintOf(''), null);
});

test('SWIFT / BIC 只看形状：8 位或 11 位不说话，别的提醒，空着不说话', () => {
  equal(swiftCodeHintOf('SYNBCNBJ'), null);
  equal(swiftCodeHintOf(' synbcnbj0a1 '), null);
  equal(swiftCodeHintOf(''), null);
  equal(swiftCodeHintOf('SYNBCNB')?.tone, 'warn');
  equal(swiftCodeHintOf('SYN1CNBJ')?.tone, 'warn');
});
