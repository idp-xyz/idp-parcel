import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { labelFor, scopeLabels } from '../../vocabulary/status';
import type { May } from '../exceptions/exception-acts';
import { goodsNames, parcelNote } from '../exceptions/exception-words';
import { emptyRefdataNames, setCurrentRefdataNames } from '../refdata-names';
import type { RecoveryActionRecord, RecoveryDescriptionRecord } from '../visibility/recovery-api';
import { assertionStep, emptyOpeningForm, noticeStep, otherParty, recoveryAttempts } from '../visibility/recovery-handling';
import { claimAlso, claimTurn, compensationTurn, partyToWrite, recoveryAlso, recoveryTurn } from './claims-acts';
import { claimIdOf, claimNumberedHash, claimOfId, claimPlaceHash, claimPlaceOf, claimsAtHash, claimsHash, claimShows, claimTasks, recoveryKeywordHash, showOfTask, showStages, stagesOfTask } from './claims-address';
import { answerIssues, deadlineIssues, entryIssues, followUpIssues, futureIssue, openingIssues, passedHint, pastIssue, submissionIssues, wrongIn } from './claim-issues';
import { acceptJobs, agreedDeadlinesJob, closeJobs, compensationJobs, concludeJobs, entryJobs, extendJob, openingJob, recoveryAmountJob, reviewJob, screenJob, submissionJobs, withdrawJob, type EntryTrail, type Lost, type Opened } from './claims-run';
import { claimNote, compensationNote, dueOf, stageOptions, taskWords } from './claims-words';

// 本文件钉索赔与追偿页的纯逻辑：地址、轮到谁、怎么说、逐格拦什么、送出去什么与答回来怎么认。合成数据只记 `S`。

const now = Date.parse('2026-12-17T08:00:00Z');
const day = (days: number) => new Date(now + days * 86_400_000).toISOString();
const at = day(-1);
const everything: May = () => true;
const nothing: May = () => false;
const holds = (...decisions: string[]): May => (decision) => decisions.includes(decision);
const actIn = (turn: { act: string } | { waits: string } | null | object) => (turn && 'act' in turn ? turn.act : turn && 'waits' in turn ? 'waits' : null);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setCurrentRefdataNames(emptyRefdataNames);
});
/** 按次序答，答完了一直答最后一份；记下送了什么。`lost` 是没等到答复。 */
function answers(...replies: (object | 'lost' | '401' | '403')[]) {
  const sent: { path: string; body: Record<string, unknown> | undefined }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ path: String(input).replace(/^.*?(?=\/[a-z-]+(\?|$))/, ''), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const reply = replies[Math.min(sent.length, replies.length) - 1];
    if (typeof reply === 'object') return new Response(JSON.stringify(reply), { status: 200 });
    const [status, code] = { lost: [503, 'NO_ANSWER_FORMED'] as const, '401': [401, 'OPERATOR_CREDENTIAL_REJECTED'] as const, '403': [403, 'OPERATOR_DECISION_NOT_GRANTED'] as const }[reply];
    return new Response(JSON.stringify({ error: { code } }), { status });
  }) as typeof fetch;
  return sent;
}
const noPause = async () => undefined;

const action = (over: Partial<RecoveryActionRecord> = {}): RecoveryActionRecord => ({ kind: assertionStep, attempt: 1, milestone: 'SUBMITTED', occurredAt: day(-3), recordedBy: 'syn#a', recordedAt: day(-3), ...over });
const matter = (over: Partial<RecoveryDescriptionRecord> = {}): RecoveryDescriptionRecord =>
  ({ matterId: 'SYN-RM-1', revision: 3, parcel: 'DPCL-SYN-1', kind: 'LOSS', counterparty: 'SYN-CARRIER', legalEntity: 'SYN-LE', openedBy: 'syn#a', openedAt: day(-5), stage: 'TO_CLAIM', collectedMinor: '0', deadlines: [], actions: [], responses: [], ...over }) as RecoveryDescriptionRecord;
const claim = { batch: 'SYN-B', item: 'SYN-I' };
/** 索赔现在怎样：册上那一行，连同办理记录里的几笔。 */
const seen = (over: object = {}, ...records: object[]) => ({ outcome: 'CLAIM_DESCRIBED', claim: { batch: claim.batch, itemId: claim.item, ...over }, records });

// ── 地址 ──

test('看哪里写进地址再读回是同一处；检索词留着，点开的那一条不留', () => {
  for (const show of claimShows) for (const only of ['', ...showStages[show]]) deepEqual(claimPlaceOf(claimsHash({ show, only })), { show, task: '', only });
  for (const task of claimTasks) for (const only of ['', ...(stagesOfTask(task).length > 1 ? stagesOfTask(task) : [])]) deepEqual(claimPlaceOf(claimsHash({ task, only })), { show: showOfTask(task), task, only });
  equal(claimPlaceHash('#/claims-recovery?q=SYN&open=X&stage=CONCLUDED', { show: 'recoveries', task: '', only: '' }), '#/claims-recovery?q=SYN&show=recoveries');
  deepEqual(claimPlaceOf('#/claims-recovery?show=nope&task=nope&only=nope'), { show: 'claims', task: '', only: '' });
  deepEqual(claimPlaceOf('#/claims-recovery?task=conclude&only=AWAITING_SCREEN'), { show: 'claims', task: 'conclude', only: '' });
});
test('落在某一步上：等人办的进它那一队，别的在全部里只看这一步', () => {
  deepEqual(claimPlaceOf(claimsAtHash('claims', 'SUPPLEMENT_OVERDUE')), { show: 'claims', task: 'screen', only: 'SUPPLEMENT_OVERDUE' });
  deepEqual(claimPlaceOf(claimsAtHash('claims', 'AWAITING_CONCLUSION')), { show: 'claims', task: 'conclude', only: '' });
  deepEqual(claimPlaceOf(claimsAtHash('claims', 'CONCLUDED')), { show: 'claims', task: '', only: 'CONCLUDED' });
  deepEqual(claimPlaceOf(claimsAtHash('recoveries', 'REFUSED')), { show: 'recoveries', task: 'recover', only: 'REFUSED' });
});
test('早先收藏的三种写法都落到对应的地方', () => {
  deepEqual(claimPlaceOf('#/claims-recovery?stage=AWAITING_CONCLUSION'), { show: 'claims', task: 'conclude', only: '' });
  deepEqual(claimPlaceOf('#/claims-recovery?stage=AWAITING_US'), { show: 'claims', task: '', only: '' });
  deepEqual(claimPlaceOf('#/claims-recovery?compensation=TO_PAY'), { show: 'compensations', task: 'pay', only: '' });
  deepEqual(claimPlaceOf('#/claims-recovery?recovery=AWAITING_US'), { show: 'recoveries', task: 'recover', only: '' });
  deepEqual(claimPlaceOf('#/claims-recovery?recovery=ALL&q=RM-1'), { show: 'recoveries', task: '', only: '' });
  equal(claimNumberedHash('SYN-CLM-1'), '#/claims-recovery?q=SYN-CLM-1');
  equal(recoveryKeywordHash('RM-1'), '#/claims-recovery?show=recoveries&q=RM-1');
});
test('同号的项落在两个批次里不是同一项；认不出的标识答空', () => {
  ok(claimIdOf('B1', 'I') !== claimIdOf('B2', 'I'));
  deepEqual(claimOfId(claimIdOf('B', 'I')), { batch: 'B', item: 'I' });
  for (const wrong of ['', 'SYN', '[1,2]', '{}']) equal(claimOfId(wrong), null);
});
test('三册的每一步都有中文词，每一步至多归一队', () => {
  const scopes = { claims: 'claim-stage', compensations: 'compensation-progress', recoveries: 'recovery-stage' };
  for (const show of claimShows) {
    deepEqual(Object.keys(scopeLabels(scopes[show])).sort(), [...showStages[show]].sort());
    for (const { label } of stageOptions(show, showStages[show])) ok(!/[A-Z]/.test(label), label);
    for (const stage of showStages[show]) ok(claimTasks.filter((task) => showOfTask(task) === show && stagesOfTask(task).includes(stage)).length <= 1, stage);
  }
  for (const task of claimTasks) ok(taskWords[task].text);
});

// ── 轮到谁 ──

test('索赔每一步给得出下一枚键；没有授予的说等谁，不给键', () => {
  const turn = (stage: string, may: May = everything) => actIn(claimTurn({ stage }, may));
  deepEqual(showStages.claims.map((stage) => turn(stage)), ['screen', 'material', 'screen', 'conclude', 'compensate', null, null, null]);
  for (const task of ['screen', 'conclude', 'compensate'] as const) for (const stage of stagesOfTask(task)) equal(turn(stage, nothing), 'waits', stage);
  // 补充期限过了要人裁：只会核资格的办不了这一步。
  equal(turn('SUPPLEMENT_OVERDUE', holds('CLAIM_ELIGIBILITY_SCREENING')), 'waits');
  equal(turn('AWAITING_SCREEN', holds('CLAIM_ELIGIBILITY_RULING')), 'screen');
});
test('复核期过了不再摆复核；审过资格的撤不了；头一枚键不重复出现', () => {
  const acts = (stage: string, over: object = {}, main?: 'screen' | 'material' | 'compensate') => claimAlso({ stage, ...over }, everything, now, main).map(({ act }) => act);
  // 等补料期间合同、名单或规则改过的，不必等材料齐。
  deepEqual(acts('AWAITING_SUPPLEMENT', {}, 'material'), ['recover', 'withdraw', 'screen', 'extend']);
  deepEqual(acts('AWAITING_COMPENSATION', { reviewBy: day(1) }, 'compensate'), ['recover', 'review']);
  deepEqual(acts('CONCLUDED', { reviewBy: day(-1), compensation: { amountMinor: '1', currency: 'CNY' } }), ['recover', 'compensate']);
  deepEqual(acts('INELIGIBLE'), ['recover']);
});
test('赔付与追偿等钱的，去收付款核销办；看得见、办不了的说等财务', () => {
  equal(actIn(compensationTurn({ progress: 'PARTLY_PAID' }, holds('FUNDS_APPLICATION'))), 'collect');
  equal(actIn(compensationTurn({ progress: 'AWAITING_PAYMENT' }, nothing)), 'waits');
  equal(compensationTurn({ progress: 'ON_STATEMENT' }, everything), null);
  equal(actIn(recoveryTurn({ stage: 'AWAITING_PAYMENT' }, holds('FUNDS_MAPPING'))), 'collect');
});
test('追偿：通知的期限还没赶上的先通知，发出去过的回来记送到没有', () => {
  const due = { kind: noticeStep, at: day(2) };
  const turn = (over: object, may: May = everything) => actIn(recoveryTurn({ stage: 'AMOUNT_PENDING', ...over }, may, now));
  equal(turn({ nextDeadline: due }), 'notice');
  equal(turn({ nextDeadline: due, actions: [action({ kind: noticeStep })] }), 'follow');
  equal(turn({ nextDeadline: { ...due, at: day(-1) } }), 'value');
  equal(turn({ nextDeadline: { ...due, kind: assertionStep } }), 'value');
  equal(turn({ nextDeadline: due }, holds('RECOVERY_AMOUNT')), 'value');
  equal(turn({}, nothing), 'waits');
});
test('追偿详情上另摆的几枚：提过正式索赔就不再摆通知，对方认可了没收齐的结束不了', () => {
  const acts = (over: Partial<RecoveryDescriptionRecord>, main?: 'claim' | 'collect') => recoveryAlso(matter(over), everything, main).map(({ act }) => act);
  ok(acts({}, 'claim').includes('notice'));
  ok(!acts({ actions: [action()] }).includes('notice'));
  ok(!acts({ stage: 'AWAITING_PAYMENT', acceptedMinor: '100', actions: [action()] }).includes('close'));
  deepEqual(acts({ stage: 'ENDED', closure: { reason: '不追了', closedBy: 'syn#a', closedAt: at } } as Partial<RecoveryDescriptionRecord>), []);
});

// ── 怎么说 ──

test('走到哪了旁边补的那一句：复核期过了不再说客户可申请', () => {
  match(claimNote({ stage: 'AWAITING_SCREEN', supplementDeadline: day(1) }, now), /要重核/);
  match(claimNote({ stage: 'CONCLUDED', conclusion: 'NOT_ESTABLISHED', reviewBy: day(1) }, now), /前申请复核$/);
  equal(claimNote({ stage: 'CONCLUDED', conclusion: 'NOT_ESTABLISHED', reviewBy: day(-1) }, now), labelFor('NOT_ESTABLISHED'));
  equal(compensationNote({ progress: 'ON_STATEMENT', statement: 'SYN-ST-1', paidMinor: '0', currency: 'CNY' }), 'SYN-ST-1');
});
test('期限过了只说过了，按远近给颜色；没有期限的是空', () => {
  deepEqual([dueOf({ kind: assertionStep, at: day(-1) }, new Date(now))?.pill, dueOf({ kind: assertionStep, at: day(1.5) }, new Date(now))?.pill.tone, dueOf({ kind: noticeStep, at: day(9) }, new Date(now))?.pill.tone], [{ label: '已经过了', tone: 'bad' }, 'warn', 'muted']);
  match(dueOf({ kind: noticeStep, at: day(9) }, new Date(now))?.note ?? '', /前通知对方$/);
  equal(dueOf(undefined, new Date(now)), null);
});

// ── 逐格拦 ──

test('时间：过去的不能晚于现在、不能早于上一步；将来的要晚于现在、晚于原来那一天', () => {
  equal(pastIssue('', now), undefined);
  equal(pastIssue('', now, { blank: '填时间' }), '填时间');
  equal(pastIssue(day(1), now), '不能晚于现在');
  match(pastIssue(day(-4), now, { floor: { at: day(-3), text: '上一步' } }) ?? '', /^不能早于上一步/);
  equal(futureIssue(day(-1), now), '要晚于现在');
  match(futureIssue(day(1), now, { floor: day(2) }) ?? '', /^要晚于原来的/);
  equal(futureIssue(day(3), now, { floor: day(2) }), undefined);
});
test('登记索赔、记一次提出、记送到没有：没填的逐格说', () => {
  const entry = { contract: 'SYN-C', kind: 'LOSS', applicant: '合成申请人', submittedAt: at, original: 'SYN-T' };
  ok(!wrongIn(entryIssues(entry, now)));
  deepEqual(Object.entries(entryIssues({ contract: '', kind: '', applicant: ' ', submittedAt: '', original: '' }, now)).filter(([, text]) => !text), []);
  const sent = { sent: 'yes' as const, channel: '邮件', content: '索赔函', reference: '', occurredAt: '' };
  ok(!wrongIn(submissionIssues(sent, now)));
  ok(submissionIssues({ ...sent, content: ' ' }, now).content);
  const [attempt] = recoveryAttempts([action()]);
  match(followUpIssues({ milestone: 'DELIVERED', occurredAt: day(-4) }, attempt, now).occurredAt ?? '', /上一步/);
  ok(!wrongIn(followUpIssues({ milestone: 'DELIVERED', occurredAt: '' }, attempt, now)));
});
// Covers: 答复不是金额——全部认可取应追偿金额，部分认可要在零与它之间；已经收回的不能被一次答复抹掉。
test('记答复先拦住说不通的', () => {
  setCurrentRefdataNames({ ...emptyRefdataNames, currencyScales: new Map([['CNY', 2]]) });
  const amount = { sequence: 1, currency: 'CNY', totalMinor: '10000', decidedAt: day(-5) };
  const base = { amount, collectedMinor: '0', actions: [action({ occurredAt: day(-5) }), action({ attempt: 2 })] };
  const draft = { answer: 'PARTIALLY_ACCEPTED', acceptedMinor: 4000n as bigint | null, reference: 'SYN-来函', respondedAt: at, replyBy: '' };
  ok(!wrongIn(answerIssues(draft, base, now)));
  match(answerIssues({ ...draft, acceptedMinor: 10000n }, base, now).accepted ?? '', /全部认可/);
  match(answerIssues({ ...draft, acceptedMinor: null }, base, now).accepted ?? '', /认可多少/);
  match(answerIssues(draft, { ...base, amount: undefined }, now).answer ?? '', /还没有核定/);
  match(answerIssues({ ...draft, answer: 'REJECTED' }, { ...base, collectedMinor: '1' }, now).answer ?? '', /撤掉多核的/);
  match(answerIssues({ ...draft, respondedAt: day(-6) }, base, now).respondedAt ?? '', /头一次发出去/);
  ok(!wrongIn(answerIssues({ ...draft, answer: 'UNDER_REVIEW', acceptedMinor: null }, { ...base, amount: undefined }, now)));
});
test('立项要说清向谁追；不照协议的还要说凭什么、钱归谁；期限填了就要写凭据', () => {
  const form = { ...emptyOpeningForm, kind: 'LOSS', candidate: 'SYN-CARRIER' };
  ok(!wrongIn(openingIssues(form, false)));
  const other = { ...form, candidate: otherParty, counterparty: 'SYN-INSURER', grounds: '保单-1', legalEntity: 'SYN-LE' };
  ok(!wrongIn(openingIssues(other, true)));
  ok(openingIssues({ ...other, grounds: ' ' }, true).grounds);
  ok(openingIssues({ ...other, legalEntity: '' }, true).legalEntity);
  ok(openingIssues({ ...other, claimBy: day(5) }, true).deadlineBasis);
  match(openingIssues({ ...other, noticeBy: day(6), claimBy: day(5), deadlineBasis: '条款 7' }, true).noticeBy ?? '', /晚于提出索赔/);
  match(deadlineIssues({ at: day(1), basis: '来函' }, day(2)).at ?? '', /原来的/);
  // 对方的期限可以事后补记：已经过了的照样登得进，只说一声。
  ok(!wrongIn(deadlineIssues({ at: day(-1), basis: '来函' }, day(-4))));
  ok(!wrongIn(openingIssues({ ...other, noticeBy: day(-2), deadlineBasis: '条款 7' }, true)));
  deepEqual([passedHint(day(-1), now) !== undefined, passedHint(day(1), now), passedHint('', now)], [true, undefined, undefined]);
});

// ── 送出去 ──

test('登记：没等到答复再按，答的是先前那一项，也算登上；登上的记下来好打开', async () => {
  const lost: Lost = new Set();
  const trail: EntryTrail = { recorded: [] };
  const draft = { entryId: 'SYN-E', parcel: 'P1', contract: 'C', kind: 'LOSS', applicant: '甲', submittedAt: at, original: 'T' };
  const sent = answers('lost', { outcome: 'CLAIM_EXISTING_RESULT', ...claim, documentNumber: 'CL-1' });
  const [job] = entryJobs([draft], () => 'SYN-1', lost, trail);
  equal((await job.run(at)).done, false);
  const again = await job.run(at);
  deepEqual([again.done, trail.recorded, sent[0].body?.entryId === sent[1].body?.entryId], [true, [claim], true]);
});
test('核资格：先裁再核，裁完系统已经核出结果的不再送；断在半路再按不重裁', async () => {
  const input = { rulings: [{ ruling: 'NOT_DUPLICATE', reason: '看过' }, { ruling: 'WITHIN_DEADLINE', reason: '合同写的' }], screens: true };
  const open = { outcome: 'RULING_RECORDED', screening: { outcome: 'UNDECIDED', reason: 'X' } };
  const settled = answers(open, { outcome: 'RULING_RECORDED', screening: { outcome: 'CLAIM_SCREENED', screen: 'ELIGIBLE' } });
  const trail = { ruled: new Set<string>() };
  equal((await screenJob(claim, input, { lost: new Set(), trail, onDeadline: () => undefined }).run(at)).done, true);
  deepEqual(settled.map(({ path }) => path), ['/claim-eligibility-rulings', '/claim-eligibility-rulings']);
  const half = answers(open, 'lost', seen(), { outcome: 'RULING_RECORDED' }, { outcome: 'CLAIM_SCREENED', screen: 'ELIGIBLE' });
  const kept = { ruled: new Set<string>() };
  const job = screenJob(claim, input, { lost: new Set(), trail: kept, onDeadline: () => undefined });
  equal((await job.run(at)).done, false);
  equal((await job.run(at)).done, true);
  deepEqual(half.filter(({ body }) => body).map(({ body }) => body?.ruling), ['NOT_DUPLICATE', 'WITHIN_DEADLINE', 'WITHIN_DEADLINE', undefined]);
});
test('核资格：核到这里才知道要给补充期限的，说判断记下了、要一个截止时间', async () => {
  let asked = 0;
  answers({ outcome: 'RULING_RECORDED', screening: { outcome: 'UNDECIDED' } }, { outcome: 'UNDECIDED', reason: 'ELIGIBILITY_SUPPLEMENT_DEADLINE_NOT_REGISTERED' });
  const said = await screenJob(claim, { rulings: [{ ruling: 'NOT_DUPLICATE', reason: '看过' }], screens: true }, { lost: new Set(), trail: { ruled: new Set() }, onDeadline: () => (asked += 1) }).run(at);
  deepEqual([said.done, asked], [false, 1]);
  match(said.text, /^你的判断记下了。.*截止时间/);
  answers({ outcome: 'RULING_RECORDED', screening: { outcome: 'UNDECIDED', reason: 'ELIGIBILITY_SUPPLEMENT_DEADLINE_NOT_REGISTERED' } });
  const ruler = await screenJob(claim, { rulings: [{ ruling: 'NOT_DUPLICATE', reason: '看过' }], screens: false }, { lost: new Set(), trail: { ruled: new Set() }, onDeadline: () => undefined }).run(at);
  ok(ruler.done && /核资格/.test(ruler.text) && !/截止时间/.test(ruler.text), ruler.text);
});
test('延期没等到答复再按：已经延到这一天的不再送；别人延的不是这一天，照服务端说的', async () => {
  const said = async (standing: string) => {
    const lost: Lost = new Set();
    answers('lost', seen({ supplementDeadline: standing }), { outcome: 'NOT_ACCEPTED', reason: 'DEADLINE_NOT_LATER' });
    const job = extendJob(claim, day(3), '客户在补', lost);
    await job.run(at);
    return (await job.run(at)).done;
  };
  deepEqual([await said(day(3)), await said(day(5))], [true, false]);
});
test('撤回、受理、认定没等到答复再按：索赔上有自己那一笔才算办好，别人办的不当成自己的', async () => {
  const row = { ref: claim, key: 'k', name: 'CL-1' };
  const input = { conclusion: 'FULLY_ESTABLISHED', basis: '签收记录' };
  const twice = async (make: (lost: Lost) => { run: (at: string) => Promise<{ done: boolean; over?: boolean }> }, ...replies: Parameters<typeof answers>) => {
    const job = make(new Set());
    answers(...replies);
    await job.run(at);
    const { done, over } = await job.run(at);
    return done ? '办好' : over ? '别人办了' : '没办成';
  };
  const withdraw = (lost: Lost) => withdrawJob(claim, 'SYN-MAIL-1', lost);
  const conclude = (lost: Lost) => concludeJobs([row], input, lost)[0];
  const accept = (lost: Lost) => acceptJobs([row], lost)[0];
  const concluded = { outcome: 'CONCLUSION_ALREADY_RECORDED' };
  equal(await twice(withdraw, 'lost', seen({}, { action: 'WITHDRAWN_ON_BEHALF', note: 'SYN-MAIL-1' })), '办好');
  equal(await twice(withdraw, 'lost', seen(), concluded), '别人办了');
  equal(await twice(conclude, 'lost', seen({}, { action: 'LIABILITY_CONCLUDED', note: '签收记录', conclusion: 'FULLY_ESTABLISHED' }), concluded), '办好');
  equal(await twice(conclude, 'lost', seen({}, { action: 'LIABILITY_CONCLUDED', note: '别的缘故', conclusion: 'NOT_ESTABLISHED' }), concluded), '别人办了');
  equal(await twice(accept, 'lost', seen({ screen: 'ELIGIBLE' })), '办好');
  equal(await twice(accept, 'lost', seen({ screen: 'INELIGIBLE' }), { outcome: 'SCREEN_ALREADY_RECORDED' }), '别人办了');
  // 没登录、没授予的知道没记上：再按就是重新送，撞上别人的不当成自己的。
  for (const refused of ['401', '403'] as const) equal(await twice(conclude, refused, concluded), '别人办了');
  // 看不到索赔现在怎样的，不能往下说。
  equal(await twice(withdraw, 'lost', 'lost'), '没办成');
});
test('复核没等到答复再按：记上了的不再送，免得多记一笔；没转给账务的走认定那一口重转', async () => {
  const input = { conclusion: 'NOT_ESTABLISHED', basis: '补来的签收照片' };
  const landed = answers('lost', seen({ conclusion: 'NOT_ESTABLISHED' }, { action: 'LIABILITY_REVIEWED', note: input.basis, conclusion: input.conclusion }));
  const job = reviewJob(claim, input, new Set());
  await job.run(at);
  equal((await job.run(at)).done, true);
  deepEqual(landed.map(({ path }) => path.replace(/\?.*/, '')), ['/claim-liability-reviews', '/claim-handling']);
  const pending = answers({ outcome: 'CLAIM_REVIEWED', handoffPending: true }, { outcome: 'CONCLUSION_ALREADY_RECORDED' });
  const other = reviewJob(claim, input, new Set());
  equal((await other.run(at)).done, false);
  equal((await other.run(at)).done, true);
  deepEqual(pending.map(({ path }) => path), ['/claim-liability-reviews', '/claim-liability-conclusions']);
});
test('责任结论没转给账务的不算办完，再按一次重新转；别人先认定了的不说成自己认定的', async () => {
  const row = { ref: claim, key: 'k', name: 'CL-1' };
  const input = { conclusion: 'NOT_ESTABLISHED', basis: '签收记录' };
  answers({ outcome: 'CLAIM_CONCLUDED', handoffPending: true }, { outcome: 'CONCLUSION_ALREADY_RECORDED' });
  const [job] = concludeJobs([row], input, new Set());
  const first = await job.run(at);
  deepEqual([first.done, /再按一次/.test(first.text)], [false, true]);
  equal((await job.run(at)).done, true);
  answers({ outcome: 'CONCLUSION_ALREADY_RECORDED' });
  const theirs = await concludeJobs([row], input, new Set())[0].run(at);
  deepEqual([theirs.done, theirs.over], [false, true]);
});
test('核定赔付：先前核定过几次照实带上；没核上的说缘故，不去等索赔那边', async () => {
  const payload = { claimBatch: 'B', claimItem: 'I', conclusionVersion: 1, priorDecisions: 2, loss: null, goodsMinor: '100', freightMinor: '0', method: 'CUSTOMER_OFFSET', reason: '' };
  const sent = answers({ outcome: 'COMPENSATION_STALE' });
  const said = await compensationJobs([{ key: 'k', name: 'CL-1', payload }], new Set(), noPause)[0].run(at);
  deepEqual([said.done, sent.length, sent[0].body?.priorDecisions], [false, 1, 2]);
});
test('核定应追偿金额以后等追偿那边知道了才算完', async () => {
  const decision = { sequence: 2, currency: 'CNY', goodsMinor: '100', freightMinor: '0', totalMinor: '100' };
  const standing = { decisions: [decision] };
  const sent = answers({ outcome: 'RECOVERY_AMOUNT_DECIDED', standing }, { matter: matter() }, { matter: matter({ amount: { sequence: 2, currency: 'CNY', totalMinor: '100', decidedAt: at } }) });
  const said = await recoveryAmountJob({ matter: 'SYN-RM-1', priorDecisions: 1, currency: 'CNY', loss: null, goodsMinor: '100', freightMinor: '0', reason: '' }, new Set(), noPause).run(at);
  deepEqual([said.done, sent.length], [true, 3]);
});
test('提出索赔：带着看到的那一版送；撞上别人办过的，册上最后一笔是自己的才算自己的', async () => {
  const input = { kind: assertionStep, sent: true, channel: ' 邮件 ', content: '索赔函', reference: '', occurredAt: '' };
  const mine = matter({ actions: [action({ occurredAt: at, channel: '邮件', content: '索赔函' })] });
  const sent = answers('lost', { outcome: 'RECOVERY_CHANGED', matter: mine });
  const [job] = submissionJobs([{ matter: matter(), name: 'SYN-1' }], input, '等对方答复', new Set());
  equal((await job.run(at)).done, false);
  equal((await job.run(at)).done, true);
  deepEqual([sent[0].body?.revision, sent[0].body?.channel, sent[0].body?.occurredAt], [3, '邮件', at]);
  answers('lost', { outcome: 'RECOVERY_CHANGED', matter: matter({ actions: [action({ content: '别人发的' })] }) });
  const [other] = submissionJobs([{ matter: matter(), name: 'SYN-1' }], input, '等对方答复', new Set());
  await other.run(at);
  match((await other.run(at)).text, /有别人办过/);
});
test('照协议记几步的期限：后一步用前一步答回来的次序；断了再按只补没记的', async () => {
  const sent = answers({ outcome: 'RECOVERY_RECORDED', matter: matter({ revision: 4 }) }, 'lost', { outcome: 'RECOVERY_RECORDED', matter: matter({ revision: 5 }) });
  const job = agreedDeadlinesJob({ matter: matter(), name: 'SYN-1' }, [noticeStep, assertionStep], '记下了');
  equal((await job.run(at)).done, false);
  equal((await job.run(at)).done, true);
  deepEqual(sent.map(({ body }) => [body?.kind, body?.revision]), [[noticeStep, 3], [assertionStep, 4], [assertionStep, 4]]);
});
test('立项：早就在追的不说成立上了，但交得出那一项；结束的缘故对得上才算自己结束的', async () => {
  const draft = { parcel: 'P', kind: 'LOSS', counterparty: 'SYN-CARRIER', agreement: 'A/v1', legalEntity: '', grounds: '', deadlines: [], claimBatch: '', claimItem: '', case: '' };
  const opened: Opened = {};
  answers({ outcome: 'RECOVERY_ALREADY_OPEN', matter: matter() });
  const said = await openingJob(draft, new Set(), opened).run(at);
  deepEqual([said.done, said.over, opened.matter?.matterId], [false, true, 'SYN-RM-1']);
  answers('lost', { outcome: 'NOT_ACCEPTED', refusal: 'ALREADY_CLOSED', matter: matter({ closure: { reason: '金额太小', closedBy: 'syn#a', closedAt: at } } as Partial<RecoveryDescriptionRecord>) });
  const [close] = closeJobs([{ matter: matter(), name: 'SYN-1' }], '金额太小', new Set());
  await close.run(at);
  equal((await close.run(at)).done, true);
});
test('几项一起提：写给项数最多的那一家，一样多照排在前面的', () => {
  const to = (...parties: string[]) => partyToWrite(parties.map((counterparty) => ({ counterparty })));
  deepEqual([to('A', 'B', 'B'), to('A', 'B'), to('A'), to()], ['B', 'A', 'A', undefined]);
});
test('同一票里的几件一起列时带上包裹号，只有一件的不带；没认出运单号的不重复写', () => {
  const numberOf = (object: string) => ({ cancelled: false, note: '', ...(object.startsWith('DPCL-SYN-') ? { documentNumber: object.endsWith('3') ? 'SYN-WB-2' : 'SYN-WB-1' } : {}) });
  const names = ['DPCL-SYN-1', 'DPCL-SYN-2', 'DPCL-SYN-3', 'DPCL-X'];
  deepEqual(names.map(goodsNames(names, numberOf)), ['SYN-WB-1 包裹 SYN-1', 'SYN-WB-1 包裹 SYN-2', 'SYN-WB-2', 'X']);
  deepEqual([parcelNote(numberOf)('DPCL-SYN-1'), parcelNote(numberOf)('DPCL-X')], ['包裹 SYN-1', '']);
});
