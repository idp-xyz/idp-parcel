import { test } from 'node:test';
import { equal, match } from 'node:assert/strict';
import { quotationReadingLabels, quotationReadings, quotationReplyBlockedNote, quotationStandingOf, quotationValidityText } from './quotation-reading';

const asOf = '2026-12-21T09:00:00Z';
const base = { validFrom: '2026-12-01T00:00:00Z', validUntil: '2027-01-01T00:00:00Z' };
const reply = {
  quotationId: 'QTS-1',
  decision: 'REJECTED',
  repliedAt: '2026-12-05T02:00:00Z',
  evidenceIndex: 'SYN-EVIDENCE-01',
  recordedBy: 'op',
  recordedAt: '2026-12-05T03:00:00Z',
};

test('待答复说还剩几天，快到期时换成提醒色', () => {
  const calm = quotationStandingOf({ ...base, reading: 'PENDING' }, asOf);
  equal(calm.label, '待答复');
  equal(calm.tone, 'info');
  equal(calm.note, '还有 10 天过期');
  const near = quotationStandingOf({ ...base, validUntil: '2026-12-23T00:00:00Z', reading: 'PENDING' }, asOf);
  equal(near.tone, 'warn');
  equal(near.note, '还有 1 天过期');
  equal(quotationStandingOf({ ...base, validUntil: '2026-12-21T20:00:00Z', reading: 'PENDING' }, asOf).note, '不到 1 天就过期');
});

test('拒绝要把原因摆出来，没写原因也直说', () => {
  equal(quotationStandingOf({ ...base, reading: 'REJECTED', reply: { ...reply, rejectionReason: '偏远附加费偏高' } }, asOf).note, '偏远附加费偏高');
  equal(quotationStandingOf({ ...base, reading: 'REJECTED', reply }, asOf).note, '没写原因');
});

test('已接受之后价格才撤下的，状态不变，另说一句', () => {
  const standing = quotationStandingOf({ ...base, reading: 'ACCEPTED', reply: { ...reply, decision: 'ACCEPTED' }, referencedDraftWithdrawn: true }, asOf);
  equal(standing.tone, 'good');
  equal(standing.note, '2026-12-05 02:00 答复，价格后来撤下了');
});

test('已作废的把原因摆出来', () => {
  const standing = quotationStandingOf(
    { ...base, reading: 'VOIDED', void: { reason: '有效期填错', voidedBy: 'op', voidedAt: '2026-12-21T08:00:00Z' } },
    asOf,
  );
  equal(standing.label, '已作废');
  equal(standing.tone, 'muted');
  equal(standing.note, '有效期填错');
});

test('有效期止在零点的说前一天，止在别的钟点的说到那一刻', () => {
  equal(quotationValidityText(base.validFrom, base.validUntil), '2026-12-01 至 2026-12-31');
  equal(quotationValidityText(base.validFrom, '2026-12-31T10:30:00Z'), '2026-12-01 至 2026-12-31 10:30');
});

test('过期的仍能补录答复；没到有效期与价格已撤下的说清为什么不能', () => {
  equal(quotationReplyBlockedNote({ ...base, reading: 'EXPIRED' }), null);
  equal(quotationReplyBlockedNote({ ...base, reading: 'PENDING' }), null);
  match(quotationReplyBlockedNote({ ...base, reading: 'NOT_YET_VALID' }) ?? '', /2026-12-01/);
  match(quotationReplyBlockedNote({ ...base, reading: 'REFERENCED_PRICE_WITHDRAWN' }) ?? '', /换一版重新发出/);
});

test('每一格状态都有词', () => {
  for (const reading of quotationReadings) equal(typeof quotationReadingLabels[reading], 'string');
});
