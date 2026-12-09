import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import {
  operatorRecordFactsOf,
  signalRecordBlockedReason,
  signalRecordChoicesOf,
  signalRecordDraftOf,
  signalRecordOutcomeText,
} from './signal-record';

// 本文件钉手工登记异常的纯逻辑（visibility-exception 手工登记异常）。合成数据只记 `S`。

const catalogues = [
  {
    version: 'SYN-TRIAGE-V1',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveTo: '2026-06-01T00:00:00Z',
    approvedBy: 'SYN-LEAD',
    entries: [{ signalKind: 'ETA_GAP', confidence: 'MONITOR_DERIVED', outcome: 'NO_CASE' }],
  },
  {
    version: 'SYN-TRIAGE-V2',
    effectiveFrom: '2026-06-01T00:00:00Z',
    approvedBy: 'SYN-LEAD',
    entries: [
      { signalKind: 'DELIVERY_FAILED', confidence: 'CARRIER_CONFIRMED', outcome: 'AUTO_ESTABLISH' },
      { signalKind: 'DELIVERY_FAILED', confidence: 'HEURISTIC', outcome: 'MANUAL_REVIEW' },
    ],
  },
];

test('选项只取此刻生效那一版的各对，标签写明按规则会怎么分诊', () => {
  const choices = signalRecordChoicesOf(catalogues, new Date('2026-12-09T00:00:00Z'));
  deepEqual(
    choices.map((choice) => choice.id),
    ['DELIVERY_FAILED|CARRIER_CONFIRMED', 'DELIVERY_FAILED|HEURISTIC'],
  );
  match(choices[0].label, /派送失败 · 承运商已确认（按规则：自动立案）/);
  deepEqual(signalRecordChoicesOf(catalogues, new Date('2025-12-01T00:00:00Z')), []);
});

test('缺哪格说哪格；载荷去掉首尾空白', () => {
  const choice = signalRecordChoicesOf(catalogues, new Date('2026-12-09T00:00:00Z'))[0];
  equal(signalRecordBlockedReason({ parcel: '', original: '', account: '' }), '先填包裹号。');
  equal(signalRecordBlockedReason({ parcel: 'P', original: '', account: '' }), '先选异常类型。');
  match(signalRecordBlockedReason({ parcel: 'P', choice, original: ' ', account: '' }) ?? '', /原件/);
  equal(signalRecordBlockedReason({ parcel: 'P', choice, original: 'SYN-N-1', account: ' ' }), '先写明经过。');
  equal(signalRecordBlockedReason({ parcel: 'P', choice, original: 'SYN-N-1', account: '不在家' }), undefined);
  deepEqual(signalRecordDraftOf('DPCL-P', { parcel: 'P', choice, original: ' SYN-N-1 ', account: ' 不在家 ' }), {
    parcel: 'DPCL-P',
    signalKind: 'DELIVERY_FAILED',
    confidence: 'CARRIER_CONFIRMED',
    original: 'SYN-N-1',
    account: '不在家',
  });
});

test('答复：立了案说案件号与去处；同一份原件再登说只记一次；认不出包裹说什么也没记', () => {
  match(
    signalRecordOutcomeText({ outcome: 'SIGNAL_RECORDED', triage: 'AUTO_ESTABLISH', caseId: 'C-1', caseNumber: 'EC-1' }),
    /自动立案：案件号 EC-1。到「异常案件」接单/,
  );
  match(signalRecordOutcomeText({ outcome: 'SIGNAL_RECORDED', triage: 'MANUAL_REVIEW' }), /分诊结论：进入人工复核/);
  match(signalRecordOutcomeText({ outcome: 'HIT_RECORDED', hits: 2 }), /只记一次发生（共 2 次）/);
  match(signalRecordOutcomeText({ outcome: 'PARCEL_NOT_TRACKED' }), /什么也没有记/);
});

test('人工登记的依据摆成登记人、原件、经过三格，登记人示姓名；别的来源不摆', () => {
  const names = new Map([['https://issuer#alice', '合成甲']]);
  deepEqual(
    operatorRecordFactsOf(
      [
        { source: 'PARCEL_SHIPMENT', fact: 'SYN-F-1', version: 'v1' },
        { source: 'OPERATOR_RECORD', fact: 'SYN-TICKET-1', version: 'https://issuer#alice', judgement: '客户来电' },
      ],
      names,
    ),
    [
      { label: '登记人', value: '合成甲' },
      { label: '所凭原件', value: 'SYN-TICKET-1' },
      { label: '经过', value: '客户来电' },
    ],
  );
});
