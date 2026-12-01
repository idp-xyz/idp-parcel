import { equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  labelTransactionEntryEndpoints,
  labelTransactionEntryProblemNote,
  labelTransactionEntryTargets,
  labelTransactionOutcomeLabels,
} from './label-transaction-entry';

test('面单交易经办的六口各指自己的端点，提示说清依据七格、原件与授予', () => {
  equal(labelTransactionEntryEndpoints.establishment, '/label-transactions/establishments');
  equal(labelTransactionEntryEndpoints.channelResult, '/label-transactions/channel-results');
  const byId = Object.fromEntries(labelTransactionEntryTargets.map((target) => [target.id, target]));
  equal(Object.keys(byId).length, 6);
  for (const word of ['channelAccount', 'accountHolder', 'channelServicer', 'settlementCounterparty', 'contract', 'rate', 'responsibilityBasis', 'priorLink', '经办面单交易']) {
    ok(byId.establishment.snapshotHint.includes(word), word);
  }
  for (const word of ['SUCCEEDED', 'PARTIALLY_SUCCEEDED', 'FAILED', 'observedAt', 'identifier', 'reason', 'original', '必填', '录入面单渠道结果']) {
    ok(byId['channel-result'].snapshotHint.includes(word), word);
  }
  for (const word of ['CHANNEL_VOID', 'CHANNEL_REFUND', 'REPLACEMENT', 'occurredAt']) {
    ok(byId['follow-up'].snapshotHint.includes(word), word);
  }
  ok(byId['selected-establishment'].snapshotHint.includes('手工指名'));
  ok(labelTransactionOutcomeLabels.ALREADY_APPLIED.includes('没有覆盖'));
});

test('坏报文与择优停下的说明讲的是这一组口的字段与续办', () => {
  const malformed = labelTransactionEntryProblemNote('MALFORMED_REQUEST');
  for (const word of ['basis', 'original', '+08:00']) ok(malformed.includes(word), word);
  ok(labelTransactionEntryProblemNote('CHANNEL_SELECTION_STOPPED').includes('手工指名'));
  ok(labelTransactionEntryProblemNote('OPERATOR_NOT_GRANTED').includes('录入面单渠道结果'));
});
