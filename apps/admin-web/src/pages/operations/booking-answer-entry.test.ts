import { notAcceptedTail } from '../../components/registration/answer-rows';
import { equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, guidedValuesAfterChange } from '../../components/guided-form/guided-forms';
import type { BookingRequestRecord } from './records-api';
import {
  answerableBookings,
  bookingAnswerEntryEndpoint,
  bookingAnswerEntryForm,
  bookingAnswerEntryHint,
  bookingAnswerEntryOutcomeLabels,
  bookingAnswerEntryProblemNote,
} from './booking-answer-entry';

test('录入订舱答复的提示说清五种答复、原件必填、答复方不用填', () => {
  equal(bookingAnswerEntryEndpoint, '/transport-fulfillment-booking-answer-manual-entries');
  for (const word of ['booking', 'answer', 'ACCEPTED', 'REFUSED', 'EXPIRED', 'WITHDRAWN', 'WAITLISTED', 'original', '答复方不用填']) {
    ok(bookingAnswerEntryHint.includes(word), word);
  }
  ok(bookingAnswerEntryOutcomeLabels.ANSWER_CONFLICT.includes('没有覆盖'));
});

test('坏报文的说明讲的是这一口的字段，未决有中文', () => {
  const note = bookingAnswerEntryProblemNote('MALFORMED_REQUEST');
  for (const word of ['所凭原件', '答复的时间', '+08:00']) ok(note.includes(word), word);
  ok(bookingAnswerEntryOutcomeLabels.COMMISSION_UNDECIDED);
});

test('逐格表单：接受只带接受量，其余只带依据，答复时间不能晚于现在', () => {
  const base = { booking: 'SYN-BKG-1', answer: 'BKA-1', quantity: '20', basis: 'SYN-REASON', decidedAt: '2026-12-01T08:00:00+08:00', original: 'MAIL-1' };
  const accepted = buildGuidedPayload(bookingAnswerEntryForm(), { ...base, outcome: 'ACCEPTED' });
  ok(accepted.ok);
  equal(accepted.payload.quantity, 20);
  equal('basis' in accepted.payload, false);
  const refused = buildGuidedPayload(bookingAnswerEntryForm(), { ...base, outcome: 'REFUSED' });
  ok(refused.ok);
  equal(refused.payload.basis, 'SYN-REASON');
  equal('quantity' in refused.payload, false);
  const future = buildGuidedPayload(bookingAnswerEntryForm(), { ...base, outcome: 'REFUSED', decidedAt: '2999-01-01T00:00:00+08:00' });
  ok(!future.ok && future.formError?.includes('不能晚于现在'));
});

test('挑一次订舱换一个答复标识；只列没取消、没有定局的订舱', () => {
  const next = guidedValuesAfterChange(bookingAnswerEntryForm().fields, { booking: '', answer: 'OLD' }, 'booking', 'SYN-BKG-1');
  equal(next.booking, 'SYN-BKG-1');
  ok(typeof next.answer === 'string' && next.answer.startsWith('BKA-'));
  // 候补录完接着录定局：换了答法，标识也换。
  const settled = guidedValuesAfterChange(bookingAnswerEntryForm().fields, { booking: 'SYN-BKG-1', answer: 'OLD', outcome: 'WAITLISTED' }, 'outcome', 'ACCEPTED');
  ok(typeof settled.answer === 'string' && settled.answer.startsWith('BKA-'));
  const row = (booking: string, standing: string, cancelledAt?: string) => ({ booking, standing, cancelledAt }) as BookingRequestRecord;
  const listed = answerableBookings([row('A', 'PENDING_CONFIRMATION'), row('B', 'WAITLISTED'), row('C', 'CONFIRMED'), row('D', 'PENDING_CONFIRMATION', '2026-12-01T00:00:00Z')]);
  equal(listed.map((item) => item.booking).join(), 'A,B');
});

test('订舱答复录入的原文框照提示填 JSON：未受理的那一格按录入的人填的键说', () => {
  ok(bookingAnswerEntryOutcomeLabels.INPUT_NOT_ACCEPTED);
  equal(
    notAcceptedTail({ outcome: 'INPUT_NOT_ACCEPTED', cause: '没填所凭原件', field: 'original' }),
    '原因：没填所凭原件；不成立的那一格：original',
  );
});
