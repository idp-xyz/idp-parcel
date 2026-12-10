import { equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { channelBasisStopText, channelBasisStopTexts } from './channel-basis-stop';
import { labelTransactionEntryProblemNote } from './label-transaction-entry';

test('具名的停下说去哪里改，表外的码原样示出，没有停因码说笼统的那一句', () => {
  ok(channelBasisStopText('AGREEMENT_NOT_EFFECTIVE').includes('随协议换版'));
  ok(channelBasisStopText('AGREEMENT_VERSIONS_OVERLAP').includes('收尾其中一版'));
  ok(channelBasisStopText('SOMETHING_NEW').includes('SOMETHING_NEW'));
  ok(channelBasisStopText().includes('读不回'));
  for (const [reason, text] of Object.entries(channelBasisStopTexts)) {
    equal(channelBasisStopText(reason).endsWith(text), true, reason);
  }
});

test('面单页的错误码说明把停因码接上', () => {
  ok(labelTransactionEntryProblemNote('CHANNEL_BASIS_TRANSLATION_STOPPED', 'ACCOUNT_USE_NOT_CONFIGURED').includes('登记取数'));
  ok(labelTransactionEntryProblemNote('CHANNEL_BASIS_TRANSLATION_STOPPED').includes('没有建立交易'));
});
