import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { describeResumeAnswer, resumeAdvice, resumeRequestOf } from './evaluation-resume';
import type { SettlementParameterRow } from './parameters';

const sell: SettlementParameterRow = { register: 'billing-stall', fields: { source: 'SELL_REQUEST', subject: 'SYN-PARCEL-01', cause: 'PRICING_INPUT_UNAVAILABLE' } };
const buy: SettlementParameterRow = { register: 'billing-stall', fields: { source: 'BUY_INITIATION', subject: 'SYN-OCC-01', occurrenceVersion: 'V2', cause: 'PRICE_CARD_NOT_CONFIGURED' } };

test('客户费用点名运单，供应商成本点名一版发生项；续办引用去首尾空白', () => {
  deepEqual(resumeRequestOf(sell, ' SYN-RESUME-1 '), { kind: 'ready', request: { direction: 'SELL', parcel: 'SYN-PARCEL-01', resumeReference: 'SYN-RESUME-1' } });
  deepEqual(resumeRequestOf(buy, 'SYN-RESUME-1'), {
    kind: 'ready',
    request: { direction: 'BUY', occurrence: 'SYN-OCC-01', occurrenceVersion: 'V2', resumeReference: 'SYN-RESUME-1' },
  });
});

test('没填续办引用、发生项那一行缺版本，都不发请求', () => {
  equal(resumeRequestOf(sell, '  ').kind, 'incomplete');
  const noVersion = resumeRequestOf({ ...buy, fields: { ...buy.fields, occurrenceVersion: '' } }, 'SYN-RESUME-1');
  equal(noVersion.kind, 'incomplete');
});

test('补登会自己续办的停因、结算政策与其余三种各说各的', () => {
  match(resumeAdvice('FEE_ITEM_MAPPING_INCOMPLETE'), /自己续办/);
  match(resumeAdvice('SETTLEMENT_POLICY_NOT_ADOPTED'), /解不开/);
  match(resumeAdvice('PRICING_INPUT_UNAVAILABLE'), /不在结算参数里/);
});

test('续办答案逐件说清：续办了几件、哪件又停下停在哪', () => {
  const note = describeResumeAnswer({
    outcome: 'OPERATOR_RESUME_DONE',
    items: [
      { kind: 'SELL_REQUEST', cause: 'PRICING_INPUT_UNAVAILABLE', result: 'RESUMED', request: 'SYN-REQ-2' },
      { kind: 'SELL_INITIATION', cause: 'SELL_BILLING_MOMENT_NOT_ADOPTED', result: 'STILL_STALLED', stillStalledOn: 'SELL_BILLING_MOMENT_NOT_ADOPTED' },
    ],
  });
  equal(note.headline, '续办了 2 件');
  match(note.details[0], /已续办/);
  match(note.details[1], /仍停在/);
  equal(describeResumeAnswer({ outcome: 'OPERATOR_RESUME_DONE', items: [] }).tone, 'answered');
  equal(describeResumeAnswer({ outcome: 'OPERATOR_RESUME_NOT_ACCEPTED', items: [] }).tone, 'refused');
});
