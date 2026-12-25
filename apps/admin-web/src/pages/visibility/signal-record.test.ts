import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { operatorRecordFactsOf, signalRecordChoicesOf } from './signal-record';

// 本文件钉手工登记异常可选的几种从哪来、登过的依据怎么摆（visibility-exception 手工登记异常）。合成数据只记 `S`。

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
      { signalKind: 'DELIVERY_FAILED', confidence: 'CARRIER_CONFIRMED', outcome: 'AUTO_ESTABLISH', team: '异常处理组' },
      { signalKind: 'DELIVERY_FAILED', confidence: 'HEURISTIC', outcome: 'MANUAL_REVIEW' },
    ],
  },
];

test('选项只取此刻生效那一版的各对，带着照规则会怎么分诊、交给哪个组', () => {
  const choices = signalRecordChoicesOf(catalogues, new Date('2026-12-09T00:00:00Z'));
  deepEqual(
    choices.map(({ id, label, outcome, team }) => [id, label, outcome, team]),
    [
      ['DELIVERY_FAILED|CARRIER_CONFIRMED', '派送失败 · 承运商已确认', 'AUTO_ESTABLISH', '异常处理组'],
      ['DELIVERY_FAILED|HEURISTIC', '派送失败 · 系统推测', 'MANUAL_REVIEW', undefined],
    ],
  );
  deepEqual(signalRecordChoicesOf(catalogues, new Date('2025-12-01T00:00:00Z')), []);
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
