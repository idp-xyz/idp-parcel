import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { emptyRefdataNames, setCurrentRefdataNames } from '../refdata-names';
import type { AgreedDeadlinesRecord, RecoveryActionRecord, RecoveryDeadlineRecord } from './recovery-api';
import {
  agreedNote,
  answerBlockedReason,
  assertionStep,
  collectionText,
  daysLeftText,
  deadlineBasisText,
  deadlineLines,
  deadlinesToCompute,
  dueStanding,
  emptyOpeningForm,
  firstSubmittedAt,
  followUpBlockedReason,
  noticeStep,
  openingBlockedReason,
  otherParty,
  receiptOwed,
  recoveryAttempts,
  recoveryDecisionText,
  recoveryNextStep,
  stillOwed,
  submissionBlockedReason,
} from './recovery-handling';
import { recoveryStageCodes } from './recovery-stages';

const now = new Date('2026-12-17T08:00:00Z');
const daysFromNow = (days: number) => new Date(now.getTime() + days * 86_400_000).toISOString();

const deadline = (patch: Partial<RecoveryDeadlineRecord>): RecoveryDeadlineRecord => ({
  kind: assertionStep, at: daysFromNow(10), metBy: 'DELIVERED', source: 'AGREEMENT', basis: 'SYN-AGREEMENT-1/v2', startsFrom: 'SERVICE', startedAt: daysFromNow(-20), days: 30, met: false, ...patch,
});
const action = (patch: Partial<RecoveryActionRecord>): RecoveryActionRecord => ({
  kind: assertionStep, attempt: 1, milestone: 'SUBMITTED', occurredAt: daysFromNow(-3), recordedBy: 'iss#op', recordedAt: daysFromNow(-3), ...patch,
});

function withScales(run: () => void): void {
  setCurrentRefdataNames({ ...emptyRefdataNames, currencyScales: new Map([['CNY', 2]]) });
  try {
    run();
  } finally {
    setCurrentRefdataNames(emptyRefdataNames);
  }
}

// Covers: 期限过了只说过了——不由时钟替人认定追不了。
test('期限剩几天怎么说', () => {
  equal(dueStanding(daysFromNow(10), now), 'AHEAD');
  equal(dueStanding(daysFromNow(2), now), 'SOON');
  equal(dueStanding(daysFromNow(-1), now), 'OVERDUE');
  equal(daysLeftText(daysFromNow(2.5), now), '还有 2 天');
  equal(daysLeftText(daysFromNow(0.5), now), '不到一天了');
  equal(daysLeftText(daysFromNow(-1), now), '已经过了');
});

// Covers: 延期形成新的一版，先前的留着；通知与索赔各有各的期限。
test('同一步只有最后一版有效，先前各版新的在前', () => {
  const first = deadline({ at: daysFromNow(1) });
  const second = deadline({ at: daysFromNow(5), source: 'EXTENDED', basis: '来函-1' });
  const third = deadline({ at: daysFromNow(9), source: 'EXTENDED', basis: '来函-2' });
  const notice = deadline({ kind: noticeStep });
  const lines = deadlineLines([first, second, notice, third]);
  deepEqual(lines.map((line) => line.kind), [noticeStep, assertionStep]);
  equal(lines[1].current, third);
  deepEqual(lines[1].earlier, [second, first]);
  match(deadlineBasisText(third), /对方同意延期：来函-2；送达才算/);
  match(deadlineBasisText(first), /它承运或办理的那天.*数起 30 天，送达才算/);
});

test('协议算得出、还没记下的要补；人登的与对方同意延的不拿协议的日子去顶', () => {
  const agreed: AgreedDeadlinesRecord = { state: 'COMPUTED', deadlines: [deadline({ kind: noticeStep }), deadline({})] };
  deepEqual(deadlinesToCompute({ deadlines: [] }, agreed).map((each) => each.kind), [noticeStep, assertionStep]);
  deepEqual(deadlinesToCompute({ deadlines: [deadline({}), deadline({ kind: noticeStep, at: daysFromNow(1) })] }, agreed).map((each) => each.kind), [noticeStep]);
  deepEqual(deadlinesToCompute({ deadlines: [deadline({ source: 'EXTENDED', at: daysFromNow(20) }), deadline({ kind: noticeStep, source: 'ENTERED', at: daysFromNow(1) })] }, agreed), []);
  deepEqual(deadlinesToCompute({ deadlines: [] }, undefined), []);
});

test('协议没写与还没签收是两句话；不凭协议追的一句都不说', () => {
  match(agreedNote({ state: 'NOT_STATED' }, true) ?? '', /没有写/);
  match(agreedNote({ state: 'AWAITING_DELIVERY', startsFrom: 'DELIVERY', noticeDays: 7, claimDays: 30 }, true) ?? '', /签收那天数起，7 天内先通知、30 天内提出索赔/);
  equal(agreedNote({ state: 'COMPUTED' }, true), null);
  equal(agreedNote({ state: 'NOT_STATED' }, false), null);
});

// Covers: 失败可以再提，每一次都留着；没发出去的没有下文，送到之后不会再没送到，对方确认了就到头了。
test('每一次提出各自成组，只摆接得上的下一步', () => {
  const attempts = recoveryAttempts([
    action({ milestone: 'SUBMISSION_FAILED' }),
    action({ attempt: 2 }),
    action({ kind: noticeStep }),
    action({ kind: noticeStep, milestone: 'DELIVERED' }),
    action({ attempt: 2, milestone: 'DELIVERY_FAILED' }),
    action({ attempt: 3 }),
  ]);
  deepEqual(
    attempts.map((attempt) => [attempt.kind, attempt.attempt, attempt.steps.length, attempt.followUps]),
    [
      [assertionStep, 3, 1, ['DELIVERED', 'ACKNOWLEDGED', 'DELIVERY_FAILED']],
      [noticeStep, 1, 2, ['ACKNOWLEDGED']],
      [assertionStep, 2, 2, []],
      [assertionStep, 1, 1, []],
    ],
  );
  match(followUpBlockedReason(attempts[0], daysFromNow(-4), now) ?? '', /早于上一步/);
  equal(followUpBlockedReason(attempts[0], daysFromNow(-1), now), null);
});

// Covers: 通知的期限，正式索赔送到了也算；没送到的、已经赶上的不再催着记。
test('发出去了、期限要送达才算的，提醒回来记一笔', () => {
  const sent = recoveryAttempts([action({})]);
  match(receiptOwed(deadline({}), sent) ?? '', /还没记下送到/);
  match(receiptOwed(deadline({ kind: noticeStep, metBy: 'ACKNOWLEDGED' }), sent) ?? '', /对方确认收到/);
  equal(receiptOwed(deadline({ metBy: 'SENT' }), sent), null);
  equal(receiptOwed(deadline({ met: true }), sent), null);
  equal(receiptOwed(deadline({}), recoveryAttempts([action({ kind: noticeStep })])), null);
  equal(receiptOwed(deadline({}), recoveryAttempts([action({}), action({ milestone: 'DELIVERY_FAILED' })])), null);
});

test('记一次提出要写怎么发、发了什么、什么时候', () => {
  const form = { sent: true, channel: '邮件', content: '索赔函', reference: '', occurredAt: daysFromNow(-1) };
  equal(submissionBlockedReason(form, now), null);
  match(submissionBlockedReason({ ...form, channel: ' ' }, now) ?? '', /怎么发/);
  match(submissionBlockedReason({ ...form, content: '' }, now) ?? '', /发了什么/);
  match(submissionBlockedReason({ ...form, occurredAt: daysFromNow(1) }, now) ?? '', /晚于现在/);
});

// Covers: 响应不是金额——全部认可取应追偿金额，部分认可要在零与它之间；已经收回的不能被一次答复抹掉。
test('记答复之前先拦住说不通的', () => {
  withScales(() => {
    const matter = { amount: { sequence: 1, currency: 'CNY', totalMinor: '10000', decidedAt: daysFromNow(-5) }, collectedMinor: '0', actions: [action({}), action({ attempt: 2, occurredAt: daysFromNow(-5) })] };
    const form = { answer: 'PARTIALLY_ACCEPTED', acceptedMinor: 4000n, reference: '来函-1', respondedAt: daysFromNow(-1), replyBy: '' };
    equal(firstSubmittedAt(matter.actions), daysFromNow(-5));
    equal(answerBlockedReason(form, matter, now), null);
    match(answerBlockedReason({ ...form, acceptedMinor: 10000n }, matter, now) ?? '', /全部认可的选/);
    match(answerBlockedReason({ ...form, acceptedMinor: null }, matter, now) ?? '', /认可多少/);
    match(answerBlockedReason(form, { ...matter, amount: undefined }, now) ?? '', /还没有核定/);
    match(answerBlockedReason({ ...form, answer: 'REJECTED' }, { ...matter, collectedMinor: '1' }, now) ?? '', /撤掉多核的/);
    match(answerBlockedReason({ ...form, reference: '' }, matter, now) ?? '', /原件/);
    match(answerBlockedReason({ ...form, respondedAt: daysFromNow(-6) }, matter, now) ?? '', /早于上一步/);
    equal(answerBlockedReason({ ...form, answer: 'UNDER_REVIEW', acceptedMinor: null }, { ...matter, amount: undefined }, now), null);
  });
});

test('收了多少、还差多少；认可的没收齐时不能结束', () => {
  withScales(() => {
    const amount = { currency: 'CNY', totalMinor: '10000' };
    equal(collectionText({ amount, collectedMinor: '0' }), null);
    match(collectionText({ amount, acceptedMinor: '8000', collectedMinor: '3000' }) ?? '', /已收回 30\.00.*还差 50\.00/);
    match(collectionText({ amount, acceptedMinor: '8000', collectedMinor: '8000' }) ?? '', /收齐了/);
    ok(stillOwed({ acceptedMinor: '8000', collectedMinor: '3000' }));
    ok(!stillOwed({ acceptedMinor: '8000', collectedMinor: '8000' }));
    ok(!stillOwed({ collectedMinor: '0' }));
  });
});

test('轮得到人的每一步都说得出下一步，办完的两步没有', () => {
  const quiet = recoveryStageCodes.filter((stage) => recoveryNextStep({ stage, collectedMinor: '0' }) === '—');
  deepEqual(quiet, ['RECOVERED', 'ENDED']);
});

test('立项要说清向谁追；不凭协议的还要说凭什么、钱归谁；期限填了就要写凭据', () => {
  const form = { ...emptyOpeningForm, kind: 'LOSS', candidate: 'SYN-CARRIER' };
  equal(openingBlockedReason(form, false), null);
  match(openingBlockedReason({ ...form, kind: '' }, false) ?? '', /哪种损失/);
  match(openingBlockedReason({ ...form, candidate: '' }, false) ?? '', /向谁追/);
  const other = { ...form, candidate: otherParty, counterparty: 'SYN-INSURER', grounds: '保单-1', legalEntity: 'SYN-LE' };
  equal(openingBlockedReason(other, true), null);
  match(openingBlockedReason({ ...other, grounds: ' ' }, true) ?? '', /凭什么/);
  match(openingBlockedReason({ ...other, legalEntity: '' }, true) ?? '', /公司主体/);
  match(openingBlockedReason({ ...other, claimBy: daysFromNow(5) }, true) ?? '', /期限凭什么/);
  match(openingBlockedReason({ ...other, noticeBy: daysFromNow(6), claimBy: daysFromNow(5), deadlineBasis: '条款 7' }, true) ?? '', /晚于提出索赔/);
});

test('各口的答复说成话，后端的拒绝词都有话说', () => {
  equal(recoveryDecisionText({ outcome: 'RECOVERY_RECORDED' }, '记下了。'), '记下了。');
  match(recoveryDecisionText({ outcome: 'RECOVERY_CHANGED' }, ''), /别人办过/);
  for (const refusal of [
    'PARCEL_NOT_FOUND', 'CLAIM_NOT_OF_PARCEL', 'SUPPLIER_DID_NOT_SERVE', 'INCOMPLETE', 'ALREADY_CLOSED', 'AGREEMENT_STATES_NO_LIMIT', 'AWAITING_DELIVERY', 'DEADLINE_NOT_LATER',
    'NO_DEADLINE_TO_EXTEND', 'ATTEMPT_STEP_NOT_OPEN', 'NOT_SUBMITTED_YET', 'AMOUNT_NOT_DECIDED', 'PARTIAL_AMOUNT_OUT_OF_RANGE', 'BELOW_COLLECTED', 'ACCEPTED_AMOUNT_OUTSTANDING',
  ]) {
    const said = recoveryDecisionText({ outcome: 'NOT_ACCEPTED', refusal }, '');
    ok(!/[A-Z]{2}/.test(said), `${refusal} 没有译成话：${said}`);
  }
});
