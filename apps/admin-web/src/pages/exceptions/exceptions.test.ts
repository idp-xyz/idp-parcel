import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { ApiResult } from '../catalogue-api';
import type { ExceptionCaseRecord, SignalEpisodeRecord } from '../visibility/case-api';
import { actOf, caseAlso, caseTurn, noticeTurn, signalAlso, signalTurn, type May } from './exception-acts';
import { establishJobs, job, put, recordJob, signalRef, tellIssues, type Lost, type Post, type Recorded } from './exception-run';
import { caseNote, casePill, customersNamed, linkageText, noticeNote, signalNote, signalPill, urgentStage } from './exception-words';
import { exceptionPlaceOf, exceptionsHash, migrateExceptionsHash } from './exceptions-address';

// 本文件钉异常页的纯逻辑：地址、怎么说、轮到谁、送出去什么。合成数据只记 `S`。

const at = '2026-12-09T02:00:00Z';
const signal = (over: Partial<SignalEpisodeRecord> = {}): SignalEpisodeRecord => ({ episodeId: 'SYN-EP-1', parcel: 'DPCL-SYN-1', kind: 'DELIVERY_FAILED', causalCondition: 'SYN-C', factBasis: [], rule: 'SYN-R', confidence: 'CARRIER_CONFIRMED', hits: 1, startedAt: at, lastHitAt: at, step: 'REVIEW', notice: { stage: 'NOT_JUDGED' }, ...over });
const exceptionCase = (over: Partial<ExceptionCaseRecord> = {}): ExceptionCaseRecord => ({ caseId: 'SYN-CASE-1', documentNumber: 'EC-1', rootParcel: 'DPCL-SYN-1', impactScope: 'S', responsibleTeam: '异常处理组', phase: 'AWAITING_RESPONSE', establishedAt: at, ...over });
const holds = (...decisions: string[]): May => (decision) => decisions.includes(decision);
const everything: May = () => true;
const who = (operator: string | undefined) => (operator === 'syn#a' ? '合成甲' : (operator ?? ''));
/** 按次序答，记下送了什么。 */
function answers(...replies: (object | 'lost')[]) {
  const sent: { path: string; body: unknown }[] = [];
  const post = (async (path: string, body: unknown): Promise<ApiResult<unknown>> => {
    sent.push({ path, body });
    const reply = replies[Math.min(sent.length, replies.length) - 1];
    return reply === 'lost' ? { kind: 'noAnswer', status: 503, code: 'NO_ANSWER_FORMED' } : { kind: 'outcome', status: 200, body: reply };
  }) as Post;
  return { sent, post };
}

// ── 地址 ──

test('一队落在自己那种看法上；不认得的当作看全部案件', () => {
  equal(exceptionsHash({ task: 'review' }), '#/exception-cases?task=review');
  deepEqual(exceptionPlaceOf('#/exception-cases?task=review'), { show: 'signals', task: 'review' });
  deepEqual(exceptionPlaceOf('#/exception-cases?task=notify'), { show: 'notices', task: 'notify' });
  deepEqual(exceptionPlaceOf('#/exception-cases?show=notices'), { show: 'notices', task: '' });
  deepEqual(exceptionPlaceOf('#/exception-cases?show=nope&task=nope'), { show: 'cases', task: '' });
});
test('并进来的两处旧地址转到新的地方，别的页原样', () => {
  equal(migrateExceptionsHash('#/exception-triage'), '#/exception-cases?task=review');
  equal(migrateExceptionsHash('#/exception-triage?q=SYN-1'), '#/exception-cases?show=signals&q=SYN-1');
  equal(migrateExceptionsHash('#/claims-recovery?tab=notices&q=SYN-2'), '#/exception-cases?show=notices&q=SYN-2');
  for (const same of ['#/claims-recovery?recovery=ALL', '#/exception-cases?q=EC-1', '#/', '']) equal(migrateExceptionsHash(same), same);
});

// ── 怎么说 ──

test('信号停在哪一步说得出缘故；旧后端没说的照实说没说', () => {
  equal(signalNote(signal()), '规则里没有这一种，要人定');
  equal(signalNote(signal({ triage: { outcome: 'MANUAL_REVIEW', rule: 'R', triagedAt: at } })), '规则说要人看过再定');
  equal(signalNote(signal({ step: 'ON_CASE', case: { caseId: 'C', documentNumber: 'EC-1', phase: 'IN_PROGRESS', linkage: 'ATTACHED', linkedAt: at } })), 'EC-1，处理中');
  equal(signalPill(signal({ step: undefined })).label, '还没说');
});
test('案件上几条信号的通知摆最急的一步；过了期限的说出来', () => {
  equal(urgentStage(['SENT', 'TO_SEND', 'NOT_JUDGED']), 'TO_SEND');
  equal(urgentStage([]), undefined);
  const due = { stage: 'TO_SEND' as const, deadline: '2026-12-09T04:00:00Z' };
  match(noticeNote(due, Date.parse('2026-12-09T03:00:00Z')), /前告诉到$/);
  match(noticeNote(due, Date.parse('2026-12-09T05:00:00Z')), /^已经过了/);
  equal(noticeNote({ stage: 'SENT', manualRecord: { notifiedBy: 'syn#a', method: '电话', original: 'SYN-T', recordedAt: at } }, 0), '电话告诉的');
});
test('案件：并走的说并到哪，在办的说谁在办，信号怎么来的说得出人和缘故', () => {
  equal(casePill(exceptionCase({ phase: 'CLOSED', mergedInto: 'X' })).label, '并走了');
  equal(caseNote(exceptionCase({ phase: 'CLOSED', mergedInto: 'X', mergedIntoNumber: 'EC-9' }), who), '并进了 EC-9');
  equal(caseNote(exceptionCase({ phase: 'IN_PROGRESS', firstResponseBy: 'syn#a' }), who), '合成甲在办');
  equal(linkageText({ linkage: 'AUTO_ESTABLISHED' }, who), '照规则自动立的');
  equal(linkageText({ linkage: 'ESTABLISHED', linkedBy: 'syn#a', grounds: '客户催' }, who), '合成甲立的：客户催');
});

// ── 轮到谁 ──

test('要复核的给办得了的头一种；一种都办不了的说等谁', () => {
  equal(actOf(signalTurn(signal(), everything)), 'establish');
  equal(actOf(signalTurn(signal({ step: 'ATTACH' }), everything)), 'attach');
  equal(actOf(signalTurn(signal(), holds('EXCEPTION_CASE_MERGE'))), 'attach');
  equal(actOf(signalTurn(signal(), holds('SIGNAL_EPISODE_END'))), 'end');
  const turn = signalTurn(signal(), holds());
  equal(turn && 'waits' in turn, true);
  equal(signalTurn(signal({ step: 'WATCH' }), everything), null);
});
test('归了案件的不再立不再并；结束过的不再结束；规则说不用立的照样立得了', () => {
  const acts = (row: SignalEpisodeRecord) => signalAlso(row, everything).map(({ act }) => act);
  deepEqual(acts(signal({ step: 'WATCH' })), ['establish', 'attach', 'end', 'notify']);
  deepEqual(acts(signal({ step: 'OVER', endedAt: at, notice: { stage: 'WITHHELD' } })), ['establish', 'attach']);
  deepEqual(acts(signal({ step: 'ON_CASE', notice: { stage: 'SENT' }, case: { caseId: 'C', phase: 'CLOSED', linkage: 'ATTACHED', linkedAt: at } })), ['end']);
});
test('告诉客户的三步各要各的授予，发出去以后没有下一步', () => {
  const step = (stage: 'NOT_JUDGED' | 'AWAITING_AUTHORIZATION' | 'TO_SEND' | 'SENT', ...held: string[]) => actOf(noticeTurn(signal({ notice: { stage } }), holds(...held)));
  equal(step('NOT_JUDGED', 'CUSTOMER_DISCLOSURE_DECISION'), 'notify');
  equal(step('AWAITING_AUTHORIZATION', 'CUSTOMER_DISCLOSURE_DECISION'), undefined);
  equal(step('TO_SEND', 'CUSTOMER_EXCEPTION_NOTIFICATION'), 'notify');
  equal(noticeTurn(signal({ notice: { stage: 'SENT' } }), everything), null);
});
test('案件：待接单先接单也关得了，关了的只剩追偿', () => {
  equal(actOf(caseTurn(exceptionCase(), everything)), 'takeUp');
  deepEqual(caseAlso(exceptionCase(), everything).map(({ act }) => act), ['close', 'merge', 'recover']);
  equal(actOf(caseTurn(exceptionCase({ phase: 'IN_PROGRESS' }), everything)), 'close');
  deepEqual(caseAlso(exceptionCase({ phase: 'CLOSED' }), everything).map(({ act }) => act), ['recover']);
});

// ── 送出去 ──

test('别人先办了的不当成自己办成；上一次没等到答复的，再按撞上的那一份就是自己的', async () => {
  const body = { caseId: 'SYN-CASE-1' };
  const other = answers({ outcome: 'ALREADY_IN_PROGRESS' });
  const theirs = await put('takeUp', body, '接了', new Set(), other.post);
  deepEqual([theirs.done, theirs.over, theirs.text], [false, true, '已经有人在办了，没有再接一次。']);
  const lost: Lost = new Set();
  const mine = answers('lost', { outcome: 'ALREADY_IN_PROGRESS' });
  equal((await put('takeUp', body, '接了', lost, mine.post)).done, false);
  const again = await put('takeUp', body, '接了', lost, mine.post);
  equal(again.done, true);
  match(again.text, /算不算你接的，看案件上/);
});
test('没等到答复再按：关闭看怎么处理完的，并走看并到哪件，立案看缘故；对不上的是别人那一次', async () => {
  const cases = [
    { kind: 'close', body: { caseId: 'C', conclusion: '找到了' }, mine: { outcome: 'ALREADY_CLOSED', conclusion: '找到了' }, theirs: { outcome: 'ALREADY_CLOSED', conclusion: '赔了' }, said: /以那一次为准：赔了。/ },
    { kind: 'merge', body: { caseId: 'C', mainCaseId: 'M' }, mine: { outcome: 'ALREADY_CLOSED', mergedInto: 'M', conclusion: 'MERGED' }, theirs: { outcome: 'ALREADY_CLOSED', mergedInto: 'N', conclusion: 'MERGED' }, said: /并到别的案件上了/ },
    { kind: 'establish', body: { ...signalRef(signal()), grounds: '客户催' }, mine: { outcome: 'SIGNAL_ALREADY_ON_CASE', caseId: 'C', grounds: '客户催' }, theirs: { outcome: 'SIGNAL_ALREADY_ON_CASE', documentNumber: 'EC-8' }, said: /已经归在案件 EC-8 上了/ },
  ] as const;
  for (const { kind, body, mine, theirs, said } of cases) {
    const lost: Lost = new Set();
    const { post } = answers('lost', theirs, mine);
    await put(kind, body, '办了', lost, post);
    const other = await put(kind, body, '办了', lost, post);
    deepEqual([other.done, other.over], [false, true]);
    match(other.text, said);
    deepEqual((({ done, text }) => [done, text])(await put(kind, body, '办了', lost, post)), [true, '办了']);
  }
});
test('别家客户的案件并不进，说清另立再归并', async () => {
  const { post } = answers({ outcome: 'CASE_OF_ANOTHER_CUSTOMER' });
  const said = await put('attach', { ...signalRef(signal()), caseId: 'C', grounds: '同一趟车' }, '并进去了', new Set(), post);
  equal(said.done, false);
  match(said.text, /不是同一个客户账户的货.*另立一件.*「并到别的案件」/);
});
test('没等到答复再按，信号却归到了别的案件：那是别人并的，不说成自己并上了', async () => {
  const lost: Lost = new Set();
  const { post } = answers('lost', { outcome: 'SIGNAL_ALREADY_ON_CASE', caseId: 'SYN-CASE-7', documentNumber: 'EC-7' }, { outcome: 'SIGNAL_ALREADY_ON_CASE', caseId: 'SYN-CASE-1' });
  const ask = () => put('attach', { ...signalRef(signal()), caseId: 'SYN-CASE-1', grounds: '同一回事' }, '并进去了', lost, post);
  await ask();
  const theirs = await ask();
  deepEqual([theirs.done, theirs.text], [false, '这一条已经归在案件 EC-7 上了，这次没有记。']);
  equal((await ask()).done, true);
});
test('没定下来的说缺哪一样、去哪登', async () => {
  const { post } = answers({ outcome: 'UNDECIDED', reason: 'DISCLOSURE_RULE_NOT_CONFIGURED' }, { outcome: 'UNDECIDED', reason: 'DISCLOSURE_EPISODE_STORE_UNAVAILABLE' }, { outcome: 'SOMETHING_NEW' });
  const ask = () => put('judge', signalRef(signal()), '看过了', new Set(), post);
  match((await ask()).text, /还没定这种异常要不要告诉这家客户/);
  match((await ask()).text, /再按一次/);
  match((await ask()).text, /SOMETHING_NEW/);
});
test('合成一件：头一条立上，其余并到它上面；头一条没立上，后面的不送', async () => {
  const rows = [signal(), signal({ episodeId: 'SYN-EP-2' })];
  const input = { team: ' 异常处理组 ', grounds: ' 同一趟车 ', takeUp: true, together: true };
  const good = answers({ outcome: 'CASE_ESTABLISHED', caseId: 'SYN-CASE-9', documentNumber: 'EC-9' }, { outcome: 'SIGNAL_ATTACHED', caseId: 'SYN-CASE-9' });
  const jobs = establishJobs(rows, input, ({ episodeId }) => episodeId, new Set(), {}, good.post);
  const said = [];
  for (const each of jobs) said.push((await each.run(at)).text);
  deepEqual(said, ['立了案 EC-9，你接着办', '并进去了']);
  deepEqual(good.sent, [
    { path: '/exception-case-establishments', body: { parcel: 'DPCL-SYN-1', signalKind: 'DELIVERY_FAILED', episodeId: 'SYN-EP-1', responsibleTeam: '异常处理组', grounds: '同一趟车', takeUp: true } },
    { path: '/exception-signal-attachments', body: { parcel: 'DPCL-SYN-1', signalKind: 'DELIVERY_FAILED', episodeId: 'SYN-EP-2', caseId: 'SYN-CASE-9', grounds: '同一趟车' } },
  ]);
  const bad = answers({ outcome: 'CASE_NUMBERING_RULE_COLLISION' });
  const refused = establishJobs(rows, input, ({ episodeId }) => episodeId, new Set(), {}, bad.post);
  match((await refused[0].run(at)).text, /案件号撞号/);
  match((await refused[1].run(at)).text, /头一条没立上/);
  equal(bad.sent.length, 1);
});
test('合成一件：头一条先被别人归走了，由下一条来立；没等到答复的那条没有定论之前，别的不立', async () => {
  const rows = [signal(), signal({ episodeId: 'SYN-EP-2' }), signal({ episodeId: 'SYN-EP-3' })];
  const input = { team: '客服', grounds: '同一趟车', takeUp: false, together: true };
  const taken = answers({ outcome: 'SIGNAL_ALREADY_ON_CASE', documentNumber: 'EC-1' }, { outcome: 'CASE_ESTABLISHED', caseId: 'SYN-CASE-9' }, { outcome: 'SIGNAL_ATTACHED' });
  for (const each of establishJobs(rows, input, () => '', new Set(), {}, taken.post)) await each.run(at);
  deepEqual(taken.sent.map(({ path, body }) => [path, (body as { episodeId: string }).episodeId]), [
    ['/exception-case-establishments', 'SYN-EP-1'],
    ['/exception-case-establishments', 'SYN-EP-2'],
    ['/exception-signal-attachments', 'SYN-EP-3'],
  ]);
  const silent = answers('lost', { outcome: 'SIGNAL_ALREADY_ON_CASE', caseId: 'SYN-CASE-9', grounds: '同一趟车' }, { outcome: 'SIGNAL_ATTACHED' });
  const jobs = establishJobs(rows, input, () => '', new Set(), {}, silent.post);
  equal((await jobs[0].run(at)).done, false);
  match((await jobs[1].run(at)).text, /头一条没立上/);
  equal((await jobs[0].run(at)).done, true);
  equal((await jobs[1].run(at)).done, true);
  deepEqual(silent.sent.map(({ path }) => path), ['/exception-case-establishments', '/exception-case-establishments', '/exception-signal-attachments']);
});
test('写客户名认成账户，一家几个账户的都算；没写的不认', () => {
  const customers = new Map([['SYN-A', '合成贸易（上海）'], ['SYN-B', '合成贸易（深圳）'], ['SYN-C', '另一家']]);
  deepEqual(customersNamed('合成贸易', customers), ['SYN-A', 'SYN-B']);
  deepEqual(customersNamed('syn t', new Map([['SYN-T', 'SYN Trading'], ['SYN-U', '合成贸易']])), ['SYN-T']);
  deepEqual(customersNamed('', customers), []);
});
test('各立一件：一条一件，留给组里接的说等谁', async () => {
  const { sent, post } = answers({ outcome: 'CASE_ESTABLISHED', caseId: 'C', documentNumber: 'EC-2' });
  const jobs = establishJobs([signal(), signal({ episodeId: 'SYN-EP-2' })], { team: '客服', grounds: '催', takeUp: false, together: false }, () => '', new Set(), {}, post);
  equal((await jobs[1].run(at)).text, '立了案 EC-2，等 客服 的人接');
  deepEqual(sent.map(({ path }) => path), ['/exception-case-establishments']);
});
test('一张通知上几件：登过的不再登，没登上的说是哪件', async () => {
  const recorded: Recorded = new Map();
  const input = { signalKind: 'DELIVERY_FAILED', confidence: 'CARRIER_CONFIRMED', original: 'SYN-N-1', account: '不在家' };
  const { sent, post } = answers({ outcome: 'SIGNAL_RECORDED', episodeId: 'E1', triage: 'AUTO_ESTABLISH', caseId: 'C1', caseNumber: 'EC-1' }, { outcome: 'PARCEL_NOT_TRACKED' }, { outcome: 'SIGNAL_RECORDED', episodeId: 'E2', triage: 'MANUAL_REVIEW' });
  const again = () => recordJob('A\nB', input, async () => ({ parcels: ['P1', 'P2'] }), (parcel) => `单号${parcel}`, recorded, post).run(at);
  const first = await again();
  equal(first.done, false);
  match(first.text, /^单号P2：系统里还没有它的物流动态，登不了。别的登好了：1 件照规则立了案（EC-1）/);
  const second = await again();
  equal(second.done, true);
  equal(second.text, '1 件照规则立了案（EC-1），去「待接单」接；1 件要人看过再定，在「要复核」里');
  deepEqual(sent.map(({ body }) => (body as { parcel: string }).parcel), ['P1', 'P2', 'P2']);
});
test('认不出的号一件都不登', async () => {
  const { sent, post } = answers({});
  const said = await recordJob('X', { signalKind: 'K', confidence: 'C', original: 'O', account: 'A' }, async () => ({ wrong: '没找到 X' }), String, new Map(), post).run(at);
  deepEqual([said.done, said.text, sent.length], [false, '没找到 X', 0]);
});
test('同一份材料再登一次照样附到这件案件上', async () => {
  const { post } = answers({ outcome: 'EVIDENCE_EXISTING_RESULT' });
  const said = await job('evidence', { key: 'e', body: {}, done: '登好了', lost: new Set(), post }).run(at);
  equal(said.done, true);
  match(said.text, /没有多记一份.*以头一次列上的为准/);
});
test('告诉客户的留痕只收一行，长短有数', () => {
  deepEqual(tellIssues({ method: '电话', original: '通话记录 1' }), { method: undefined, original: undefined });
  deepEqual(tellIssues({ method: ' ', original: '第一行\n第二行' }), { method: '写用什么告诉的', original: '只写一行' });
  equal(tellIssues({ method: '电'.repeat(67), original: 'x' }).method, '太长了，写短一点');
});
