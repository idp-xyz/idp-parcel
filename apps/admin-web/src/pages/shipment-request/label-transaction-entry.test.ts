import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  establishmentAnswer,
  labelDispatchOutcomeLabels,
  labelSettlementOutcomeLabels,
  labelTransactionEntryEndpoints,
  labelTransactionEntryProblemNote,
  labelTransactionEntryTargets,
  labelTransactionOutcomeLabels,
  labelManualEntryLines,
  selectedLabelTransactionOutcomeLabels,
  labelVoidOutcomeLabels,
} from './label-transaction-entry';

test('面单交易经办各口各指自己的端点，提示说清依据七格、原件与授予', () => {
  equal(labelTransactionEntryEndpoints.establishment, '/label-transactions/establishments');
  equal(labelTransactionEntryEndpoints.channelResult, '/label-transactions/channel-results');
  const byId = Object.fromEntries(labelTransactionEntryTargets.map((target) => [target.id, target]));
  equal(Object.keys(byId).length, 11);
  equal(new Set(labelTransactionEntryTargets.map((target) => target.endpoint)).size, 11);
  equal(byId['tie-ruling'].endpoint, 'POST /label-transactions/tie-rulings');
  for (const target of labelTransactionEntryTargets) ok(target.form, `${target.id} 没有逐格表单`);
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

test('连接器那几口指自己的端点，提示说清只发一次、凭据只填变量名与渠道要的固定取值', () => {
  const byId = Object.fromEntries(labelTransactionEntryTargets.map((target) => [target.id, target]));
  equal(byId['channel-dispatch'].endpoint, 'POST /label-transactions/channel-dispatches');
  equal(byId['channel-settlement'].endpoint, 'POST /label-transactions/channel-settlements');
  equal(byId['channel-void'].endpoint, 'POST /label-transactions/channel-voids');
  equal(byId['channel-endpoint'].endpoint, 'POST /label-channel-endpoint-registrations');
  for (const word of ['只发一次', '渠道端点', '经办面单交易']) ok(byId['channel-dispatch'].snapshotHint.includes(word), word);
  for (const word of ['parcel', 'reason', '一次一件']) ok(byId['channel-void'].snapshotHint.includes(word), word);
  for (const word of ['channelAccount', 'kind', 'USPS', 'https', 'IDP_PARCEL_LABEL_<本公司租户标识>__<名字>', 'IDP_PARCEL_LABEL_SYN_TENANT_01__USPS', 'timeoutMs', 'mailClass', 'CRID', 'MID', 'accountNumber', '登记渠道端点']) {
    ok(byId['channel-endpoint'].snapshotHint.includes(word), word);
  }
  // 后端三只编排的每个结果词都有说法：少一个，操作员看到的就是一个裸码。
  for (const outcome of ['RESULT_RECORDED', 'RESULT_UNCERTAIN', 'CHANNEL_NOT_CONFIGURED', 'CONTENT_INCOMPLETE', 'STEP_REFUSED', 'PARCEL_ALREADY_LABELLED']) {
    ok(labelDispatchOutcomeLabels[outcome], outcome);
  }
  for (const outcome of ['RESULT_RECORDED', 'STILL_UNCERTAIN', 'QUERY_NOT_OFFERED_BY_CHANNEL', 'CHANNEL_NOT_CONFIGURED', 'STEP_REFUSED']) {
    ok(labelSettlementOutcomeLabels[outcome], outcome);
  }
  for (const outcome of ['VOID_RECORDED', 'VOID_REFUSED', 'VOID_UNCERTAIN', 'VOID_NOT_OFFERED_BY_CHANNEL', 'CHANNEL_NOT_CONFIGURED', 'NO_ACCEPTED_LABEL', 'VOID_ALREADY_RECORDED', 'STEP_REFUSED', 'VOIDED_AT_CHANNEL_NOT_RECORDED']) {
    ok(labelVoidOutcomeLabels[outcome], outcome);
  }
  ok(labelDispatchOutcomeLabels.RESULT_UNCERTAIN.includes('不要重发'));
  ok(labelDispatchOutcomeLabels.CONTENT_INCOMPLETE.includes('按运单分开建交易'));
});

test('坏报文、择优停下与渠道调用没完成的说明讲的是这一组口的字段与续办', () => {
  const malformed = labelTransactionEntryProblemNote('MALFORMED_REQUEST');
  for (const word of ['basis', 'original', '+08:00', 'IDP_PARCEL_LABEL_']) ok(malformed.includes(word), word);
  ok(labelTransactionEntryProblemNote('CHANNEL_SELECTION_STOPPED').includes('手工指名'));
  ok(labelTransactionEntryProblemNote('CHANNEL_SELECTION_STOPPED').includes('渠道择优取数'));
  ok(labelTransactionEntryProblemNote('OPERATOR_NOT_GRANTED').includes('裁决渠道并列'));
  ok(labelTransactionEntryProblemNote('OPERATOR_NOT_GRANTED').includes('录入面单渠道结果'));
  ok(labelTransactionEntryProblemNote('SHIPMENT_REQUEST_NOT_VISIBLE').includes('数据可见范围'));
  ok(labelTransactionEntryProblemNote('LABEL_CHANNEL_CALL_FAILED').includes('不要再发'));
});

test('录入留痕逐步说是谁、凭哪份原件；手工建立没有原件就不说原件，没有留痕答空', () => {
  deepEqual(
    labelManualEntryLines([
      { step: 'ESTABLISHMENT', enteredBy: 'OPERATOR/https://issuer.example.invalid#syn-operator-01' },
      { step: 'CHANNEL_RESULT', enteredBy: 'OPERATOR/SYN-OPERATOR-02', original: 'SYN-RECEIPT-1' },
    ]),
    ['建立 · syn-operator-01', '渠道结果 · SYN-OPERATOR-02，原件：SYN-RECEIPT-1'],
  );
  deepEqual(labelManualEntryLines(undefined), []);
  deepEqual(labelManualEntryLines([]), []);
});

test('择优外层落定而建立一步被拒时按建立那一格答，并点名不开放的包裹', () => {
  const refused = establishmentAnswer({
    outcome: 'ESTABLISHED',
    selectedCandidate: 'SYN-CH-1',
    establishment: { outcome: 'PARCEL_CONTINUED_ATTEMPT_CLOSED', closedParcels: ['SYN-PARCEL-2'] },
  } as never);
  equal(refused.outcome, 'PARCEL_CONTINUED_ATTEMPT_CLOSED');
  equal(refused.cause, '不开放的包裹：SYN-PARCEL-2');
  ok(selectedLabelTransactionOutcomeLabels[refused.outcome].includes('已取消'));
  ok(selectedLabelTransactionOutcomeLabels[refused.outcome].includes('没有建立交易'));

  const applied = establishmentAnswer({ outcome: 'ESTABLISHED', establishment: { outcome: 'APPLIED' } } as never);
  equal(applied.outcome, 'ESTABLISHED');
  equal(applied.cause, undefined);

  const manual = establishmentAnswer({ outcome: 'PARCEL_CONTINUED_ATTEMPT_CLOSED', closedParcels: ['SYN-PARCEL-1', 'SYN-PARCEL-3'] } as never);
  equal(manual.cause, '不开放的包裹：SYN-PARCEL-1、SYN-PARCEL-3');
});

test('出面单一个渠道都没选出：答复逐个渠道写出局因由与续办，并给出那条择优决定的去处；并列只给去处', () => {
  const none = establishmentAnswer({
    outcome: 'NO_QUALIFIED_CANDIDATE',
    selectionDecision: {
      decisionId: 'CSDN-9',
      conclusion: 'NONE_QUALIFIED',
      candidates: [
        { candidate: 'SYN-CHANNEL-A', outcome: 'EXCLUDED', exclusion: 'PENDING_EVIDENCE' },
        { candidate: 'SYN-CHANNEL-B', outcome: 'EXCLUDED', exclusion: 'CONFLICT' },
      ],
    },
  } as never);
  equal(none.pageLines?.length, 2);
  ok(none.pageLines?.[0].startsWith('SYN-CHANNEL-A：') && none.pageLines?.[0].includes('采购价卡'), none.pageLines?.[0]);
  ok(none.pageLines?.[1].includes('后继截止'), none.pageLines?.[1]);
  equal(none.pageLinks?.[0].href, '#/channel-selection-decisions?q=CSDN-9');
  ok(!selectedLabelTransactionOutcomeLabels.NO_QUALIFIED_CANDIDATE.includes('放宽约束'));

  const tied = establishmentAnswer({ outcome: 'SELECTION_TIED', selectionDecision: { decisionId: 'CSDN-8', candidates: [] } } as never);
  equal(tied.pageLines, undefined);
  equal(tied.pageLinks?.[0].href, '#/channel-selection-decisions?q=CSDN-8');

  // 旧服务端不带决定摘要时照旧只有那一句。
  const bare = establishmentAnswer({ outcome: 'NO_QUALIFIED_CANDIDATE' } as never);
  equal(bare.pageLines, undefined);
  equal(bare.pageLinks, undefined);
});
