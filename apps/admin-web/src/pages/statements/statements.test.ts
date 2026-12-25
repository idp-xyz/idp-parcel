import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { May } from '../exceptions/exception-acts';
import { statementDisputeRegistrationDecision, statementDisputeResolutionDecision } from '../operator-grants';
import { emptyRefdataNames, setCurrentRefdataNames, type RefdataNames } from '../refdata-names';
import type { CustomerChargeRecord, CustomerStatementRecord, StatementAdjustmentRecord, StatementDisputeRecord, UnbilledAccountRecord } from '../settlement/api';
import { fundsApplicationDecision } from '../settlement/funds-decisions';
import { accountTurn, statementAlso, statementPublicationDecision, statementTurn, statementVoidDecision } from './statements-acts';
import { disputedStatementsHash, leftViewHash, statementPlaceHash, statementPlaceOf, statementProgressCodes, statementsHash, statementTasks } from './statements-address';
import { chargesNow, loadStatementWhole, loadUnbilled, nextPeriod } from './statements-books';
import { disputeId, disputeJobs, issueJob, leftOut, openedAtIssue, readDispute, readPublication, readResolution, readVoid, resolutionJobs, voidJob, wordsIssue } from './statements-run';
import { accepted, amountNote, attributionText, autoCutText, byItself, byShipment, disputeName, disputePill, extrasText, laterText, lotText, moneyNote, openDisputesOf, periodText, previewOf, progressNote, progressOf, progressOptions, progressPill, rowsOf, sheetOf, splitByDay, sumOf, unbilledTotal, voidedChargesText } from './statements-words';

// 本文件钉对账单页的纯逻辑：地址、轮到谁、怎么说、出单带走什么、送出去什么与答回来怎么认。合成数据只记 `S`。

const all: May = () => true;
const none: May = () => false;
const holds = (...decisions: string[]): May => (decision) => decisions.includes(decision);
const at = '2026-12-05T00:00:00.000Z';
const scales = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2]]) } as RefdataNames;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setCurrentRefdataNames(emptyRefdataNames);
});
function answers(...replies: (object | 'lost')[]) {
  const sent: { path: string; body: Record<string, unknown> | undefined }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ path: decodeURIComponent(String(input)), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const reply = replies[Math.min(sent.length, replies.length) - 1];
    return reply === 'lost' ? new Response(JSON.stringify({ error: { code: 'NO_ANSWER_FORMED' } }), { status: 503 }) : new Response(JSON.stringify(reply), { status: 200 });
  }) as typeof fetch;
  return sent;
}
const said = (outcome: string, more: object = {}) => ({ kind: 'outcome', status: 200, body: { outcome, ...more } }) as never;

const dispute = (over: Partial<StatementDisputeRecord> = {}): StatementDisputeRecord => ({ dispute: 'DISPUTE-1', charge: 'SYN-CC-1', disputedAmount: '100', reason: 'SYN', openedAt: '2026-12-03T00:00:00Z', ...over });
const statement = (over: Partial<CustomerStatementRecord> = {}): CustomerStatementRecord =>
  ({ statementNumber: 'SYN-ST-1', account: 'SYN-ACCT', period: '2026-12-02', currency: 'CNY', totalAmount: '9600', receivedAmount: '0', lineCount: 1, adjustmentCount: 0, compensationCount: 0, disputes: [], subsequentInclusions: [], publishedAt: '2026-12-02T10:00:00Z', ...over }) as CustomerStatementRecord;
const account = (over: Partial<UnbilledAccountRecord> = {}): UnbilledAccountRecord =>
  ({ account: 'SYN-ACCT', currency: 'CNY', chargeCount: 2, chargeAmount: '3000', adjustmentCount: 0, adjustmentAmount: '0', compensationCount: 0, compensationAmount: '0', unattributedCount: 0, autoCut: 'SCHEDULED', ...over }) as UnbilledAccountRecord;
const charge = (over: Partial<CustomerChargeRecord> = {}): CustomerChargeRecord => ({ charge: 'SYN-CC-1', settlementAmount: '1000', adjustments: [], ...over }) as unknown as CustomerChargeRecord;
const loose = (settlementAmount: string, direction = 'CREDIT', billedOn?: string) => ({ adjustment: `SYN-ADJ-${settlementAmount}`, direction, settlementAmount, billedOn }) as CustomerChargeRecord['adjustments'][number];

// ── 地址 ──

test('看哪里写进地址再读回是同一处；检索词留着，点开的那一张不留', () => {
  for (const only of ['', 'live', ...statementProgressCodes]) deepEqual(statementPlaceOf(statementsHash({ only })), { show: 'statements', task: '', only });
  for (const task of statementTasks) deepEqual(statementPlaceOf(statementsHash({ task })), { show: 'statements', task, only: '' });
  deepEqual(statementPlaceOf(statementsHash({ show: 'unbilled' })), { show: 'unbilled', task: '', only: '' });
  equal(statementPlaceHash('#/reconciliation?q=SYN&open=X&task=unpaid', { show: 'unbilled', task: '', only: '' }), '#/reconciliation?q=SYN&show=unbilled');
  equal(statementsHash({ open: 'SYN-ST-1' }), '#/reconciliation?open=SYN-ST-1');
});
test('早先存下的「只看有争议的」落到那一队；认不得的当没点名，一种看法的词落不到另一种上', () => {
  deepEqual(statementPlaceOf('#/reconciliation?only=disputed'), { show: 'statements', task: 'dispute', only: '' });
  deepEqual(statementPlaceOf(disputedStatementsHash), { show: 'statements', task: 'dispute', only: '' });
  deepEqual(statementPlaceOf('#/reconciliation?show=nope&task=nope&only=nope'), { show: 'statements', task: '', only: '' });
  deepEqual(statementPlaceOf('#/reconciliation?show=unbilled&only=SETTLED'), { show: 'unbilled', task: '', only: '' });
});

// ── 轮到谁 ──

test('有争议的先处理争议，没结清的去核销，别的没有要办的；没有授予的说等谁', () => {
  const act = (progress: string, may: May) => {
    const turn = statementTurn(statement({ progress }), may);
    return turn && ('act' in turn ? turn.act : 'waits');
  };
  deepEqual(['DISPUTED', 'OUTSTANDING', 'SETTLED', 'VOIDED'].map((each) => act(each, all)), ['resolve', 'collect', null, null]);
  deepEqual(['DISPUTED', 'OUTSTANDING'].map((each) => act(each, none)), ['waits', 'waits']);
  equal(act('DISPUTED', holds(statementDisputeResolutionDecision)), 'resolve');
  equal(act('OUTSTANDING', holds(fundsApplicationDecision)), 'collect');
});
test('还能办的：作废了的不能再作废、再核销，争议照样登得了；轮到的那一步不重复', () => {
  const acts = (row: CustomerStatementRecord, may: May, main?: 'collect') => statementAlso(row, may, main).map(({ act }) => act);
  deepEqual(acts(statement(), all), ['void', 'dispute', 'collect', 'paper']);
  deepEqual(acts(statement(), all, 'collect'), ['void', 'dispute', 'paper']);
  deepEqual(acts(statement({ settled: true }), all), ['void', 'dispute', 'paper']);
  deepEqual(acts(statement({ voidedAt: at }), all), ['dispute', 'paper']);
  deepEqual(acts(statement({ lineCount: 0 }), all), ['void', 'collect', 'paper']);
  deepEqual(acts(statement(), none), ['paper']);
  deepEqual(acts(statement(), holds(statementVoidDecision, statementDisputeRegistrationDecision)), ['void', 'dispute', 'paper']);
});
test('没出账的一户：截单时点没登就先登时点，登了的出单', () => {
  const turn = (autoCut: UnbilledAccountRecord['autoCut'], may: May, registers: boolean) => {
    const next = accountTurn({ autoCut }, { may, registers });
    return next && ('act' in next ? next.act : next.waits);
  };
  equal(turn('NO_CYCLE', holds(statementPublicationDecision), false), 'issue');
  equal(turn('NO_MOMENT', all, true), 'moment');
  match(String(turn('NO_MOMENT', all, false)), /等/);
  match(String(turn('SCHEDULED', none, true)), /等/);
});

// ── 怎么说 ──

test('走到哪了：照读口的说；读口没给的照单上的几样认', () => {
  equal(progressOf(statement({ progress: 'SETTLED', disputes: [dispute()] })), 'SETTLED');
  equal(progressOf(statement({ disputes: [dispute()] })), 'DISPUTED');
  equal(progressOf(statement({ disputes: [dispute({ resolution: 'REJECTED' })] })), 'OUTSTANDING');
  equal(progressOf(statement({ voidedAt: at, disputes: [dispute({ resolution: 'PENDING_REVIEW' })] })), 'DISPUTED');
  equal(progressOf(statement({ voidedAt: at })), 'VOIDED');
  equal(progressOf(statement({ settled: true })), 'SETTLED');
  equal(progressPill(statement({ progress: 'DISPUTED' })).tone, 'warn');
  equal(new Set(progressOptions.map(({ label }) => label)).size, statementProgressCodes.length + 1);
  deepEqual(openDisputesOf(statement({ disputes: [dispute(), dispute({ dispute: 'B', resolution: 'PENDING_REVIEW' }), dispute({ dispute: 'C', resolution: 'ACCEPTED' })] })).map((each) => each.dispute), ['DISPUTE-1', 'B']);
});
test('钱差多少：没收、收了一部分、收多了；合计是负的说退给客户', () => {
  setCurrentRefdataNames(scales);
  const note = (totalAmount: string, receivedAmount: string) => moneyNote({ totalAmount, receivedAmount, currency: 'CNY' });
  equal(note('9600', '0'), '还没收到钱');
  equal(note('9600', '4000'), '收了 40.00 CNY，还差 56.00 CNY');
  equal(note('9600', '10000'), '收了 100.00 CNY，多收了 4.00 CNY');
  equal(note('9600', '9600'), '');
  equal(note('-9600', '0'), '要退给客户 96.00 CNY');
  equal(note('-9600', '-4000'), '退了 40.00 CNY，还差 56.00 CNY');
  equal(note('0', '0'), '');
  equal(progressNote(statement({ progress: 'DISPUTED', voidedAt: at, disputes: [dispute()] })), '1 项没处理完，单子已经作废');
  equal(progressNote(statement({ progress: 'VOIDED', voidBasis: '重量录错' })), '重量录错');
});
test('账期说成截到哪一天；手工填过别的写法的照原样', () => {
  equal(periodText('CYCLE/2026-12-02'), '截到 2026-12-02');
  equal(periodText('2026-12-02'), '截到 2026-12-02');
  equal(periodText('2026-12-02/2'), '截到 2026-12-02');
  equal(periodText('2026-11'), '账期 2026-11');
  deepEqual([byItself('CYCLE/2026-12-02'), byItself('2026-12-02')], [true, false]);
  equal(amountNote({ adjustmentCount: 2, compensationCount: 1 }), '带调整 2 笔，抵了赔付 1 笔');
  equal(amountNote({ adjustmentCount: 0, compensationCount: 0 }), '');
});
test('单上各行：调整按方向带正负，赔付是减；同一票的挨在一起', () => {
  const rows = rowsOf(
    {
      lines: [
        { charge: 'B', amount: '1000', parcels: ['P2'], attributionDate: '2026-12-01' },
        { charge: 'A', amount: '2000', parcels: ['P1', 'P3'], attributionDate: '2026-12-02' },
        { charge: 'C', amount: '500' },
      ],
      adjustments: [{ adjustment: 'ADJ', charge: 'A', kind: 'COMMERCIAL_CONCESSION', direction: 'CREDIT', amount: '300', formedAt: at, originalStatement: 'SYN-ST-0' } as StatementAdjustmentRecord],
      compensations: [{ compensation: 'COMP', claim: 'SYN-CLM-1', parcel: 'P1', amount: '700' }] as never,
    },
    (each) => each.slice(0, 10),
  );
  equal(sumOf([...rows.charges, ...rows.adjustments, ...rows.compensations]), 2500n);
  equal(rows.adjustments[0].original, 'SYN-ST-0');
  equal(rows.compensations[0].claim, 'SYN-CLM-1');
  deepEqual(byShipment(rows.charges, (parcel) => parcel).map(({ key }) => key), ['A', 'B', 'C']);
  equal(lotText(['P1', 'P3'], (parcel) => parcel), 'P1 等 2 件');
  equal(lotText([], (parcel) => parcel), '不按件收');
});
test('出单以后的调整：被带走的不多说，登过归到哪一期的说清不会自己带上', () => {
  equal(laterText({ carriedOn: 'SYN-ST-2' }), '');
  match(laterText({}), /下一张对账单带走/);
  match(laterText({ subsequentPeriod: '2027-01' }), /2027-01.*不会/);
});
test('争议：有号说号，没号说内部标识；认了的要另登调整', () => {
  equal(disputeName(dispute({ documentNumber: 'SYN-DSP-1' })), 'SYN-DSP-1');
  equal(disputeName(dispute()), 'DISPUTE-1');
  equal(disputePill(dispute()).tone, 'warn');
  equal(disputePill(dispute({ resolution: 'REJECTED' })).tone, 'muted');
  deepEqual(['ACCEPTED', 'PARTIALLY_ACCEPTED', 'REJECTED', 'PENDING_REVIEW', undefined].map((resolution) => accepted({ resolution })), [true, true, false, false, false]);
});

// ── 没出账的 ──

test('没出账的合计＝费用＋调整净额－赔付；另外要带的各说方向', () => {
  setCurrentRefdataNames(scales);
  const row = account({ adjustmentCount: 1, adjustmentAmount: '-400', compensationCount: 1, compensationAmount: '900' });
  equal(unbilledTotal(row), 1700n);
  equal(extrasText(row), '调整 1 笔 -4.00 CNY，赔付 1 笔 -9.00 CNY');
  equal(extrasText(account({ compensationCount: 1, compensationAmount: '-900' })), '赔付 1 笔 +9.00 CNY');
  equal(extrasText(account()), '');
  equal(attributionText(account({ earliestAttribution: '2026-12-01', latestAttribution: '2026-12-01' })), '归在 2026-12-01');
  equal(attributionText(account({ earliestAttribution: '2026-12-01', latestAttribution: '2026-12-04', unattributedCount: 1 })), '归在 2026-12-01 到 2026-12-04，1 笔还没定归哪天');
});
test('下一张几时出：排着的说截到哪天，过了点还没出的点出来，出不了的说缺什么', () => {
  const now = Date.parse(at);
  deepEqual(autoCutText({ autoCut: 'SCHEDULED', nextClosing: '2026-12-06', nextCutAt: '2026-12-06T10:00:00Z' }, now), { first: '', second: '截到 2026-12-06' });
  equal(autoCutText({ autoCut: 'SCHEDULED', nextClosing: '2026-12-04', nextCutAt: '2026-12-04T10:00:00Z' }, now).late, true);
  for (const autoCut of ['NO_CYCLE', 'NO_ARRANGEMENT', 'NO_MOMENT'] as const) ok(autoCutText({ autoCut }, now).second.includes('没登'), autoCut);
});
test('预告：没勾的费用上的调整不跟着走，别的调整与赔付都带走；归在后面的分开', () => {
  const rows = [charge({ attributionDate: '2026-12-01', adjustments: [loose('100'), loose('50', 'DEBIT', 'SYN-ST-0')] }), charge({ charge: 'SYN-CC-2', settlementAmount: '2000', attributionDate: '2026-12-04', adjustments: [loose('30', 'DEBIT')] }), charge({ charge: 'SYN-CC-3', settlementAmount: '700' })];
  const held = account({ chargeCount: 3, chargeAmount: '3700', adjustmentCount: 3, adjustmentAmount: '-270', compensationCount: 1, compensationAmount: '500' });
  const { within, later } = splitByDay(rows, '2026-12-02');
  deepEqual([within.map((each) => each.charge), later.map((each) => each.charge)], [['SYN-CC-1', 'SYN-CC-3'], ['SYN-CC-2']]);
  deepEqual(previewOf(held, rows, new Set(within.map((each) => each.charge))), { charges: 1700n, adjustments: -300n, adjustmentCount: 2, compensations: -500n, total: 900n });
  equal(previewOf(held, rows, new Set(rows.map((each) => each.charge))).total, unbilledTotal(held));
});

// ── 出单 ──

test('出单：账期照截到的那天，版本接着数，截单时间就是送出去那一刻；没等到答复再送一次是同一份', async () => {
  const sent = answers({ outcome: 'STATEMENTS_LISTED', statements: [statement({ voidedAt: at }), statement({ statementNumber: 'SYN-ST-9', period: 'CYCLE/2026-12-02' })], page: {} }, { outcome: 'UNBILLED_ACCOUNTS_LISTED', accounts: [account()], page: {} }, 'lost', { outcome: 'EXISTING_STATEMENT', statement: 'SYN-ST-2' });
  const versions = new Map<string, string>();
  const issue = () => issueJob({ account: 'SYN-ACCT', currency: 'CNY', day: '2026-12-02', charges: ['SYN-CC-1'], chargesMinor: 1000n }, versions);
  equal((await issue().run(at)).done, false);
  const again = await issue().run(at);
  equal(sent.length, 4);
  deepEqual(sent[2].body, { account: 'SYN-ACCT', currency: 'CNY', charges: ['SYN-CC-1'], lastAttributionDate: '2026-12-02', declaredTotal: '1000', carryUnbilledAdjustments: true, period: '2026-12-02/2', version: 'v1', cutOffAt: at });
  deepEqual(sent[3].body, sent[2].body);
  deepEqual([again.done, again.opens], [true, 'SYN-ST-2']);
});
test('看过以后又登了调整或赔付：先不出；赶在出的那一刻才多的，出好了说出合计不一样', async () => {
  const listed = { outcome: 'STATEMENTS_LISTED', statements: [], page: {} };
  const now = (over: Partial<UnbilledAccountRecord> = {}) => ({ outcome: 'UNBILLED_ACCOUNTS_LISTED', accounts: [account(over)], page: {} });
  const issue = () => issueJob({ account: 'SYN-ACCT', currency: 'CNY', day: '2026-12-02', charges: ['SYN-CC-1'], chargesMinor: 1000n, seen: { account: account(), total: 1000n } }, new Map()).run(at);
  const held = answers(listed, now({ adjustmentCount: 1, adjustmentAmount: '-100' }));
  const stopped = await issue();
  deepEqual([stopped.done, stopped.over, held.length], [false, undefined, 2]);
  match(stopped.text, /又登了调整或赔付/);
  answers(listed, now(), { outcome: 'STATEMENT_PUBLISHED', statement: 'SYN-ST-2', total: '1000' });
  const same = await issue();
  deepEqual([same.done, /不一样/.test(same.text)], [true, false]);
  answers(listed, now(), { outcome: 'STATEMENT_PUBLISHED', statement: 'SYN-ST-2', total: '900' });
  const other = await issue();
  deepEqual([other.done, other.opens, /单上合计 .*9.*和刚才看的不一样/.test(other.text)], [true, 'SYN-ST-2', true]);
});
test('作废了的单上的费用如今在哪：没读到不猜，又上了单的点出是哪张', async () => {
  equal(voidedChargesText(2, { loose: 2, on: [] }), '单上的费用已经回到没出账。');
  equal(voidedChargesText(2, { loose: 0, on: ['SYN-ST-2'] }), '单上的费用已经重新出在 SYN-ST-2 上。');
  equal(voidedChargesText(3, { loose: 1, on: ['SYN-ST-2'] }), '单上的费用有 1 笔还没出账，别的已经在 SYN-ST-2 上。');
  equal(/没出账|重新出在/.test(voidedChargesText(2, null)), false);
  equal(/费用/.test(voidedChargesText(0, null)), false);
  const sent = answers({ outcome: 'CHARGES_LISTED', charges: [charge(), charge({ charge: 'SYN-CC-2', billedOn: 'SYN-ST-2' })], page: {} });
  const found = await chargesNow(Array.from({ length: 101 }, (_, at) => `SYN-CC-${at}`));
  equal(sent.length, 2);
  deepEqual(found.kind === 'outcome' && found.body, { loose: 2, on: ['SYN-ST-2'] });
});
test('换到别的队就不再算在用保存的视图，检索词留着', () => {
  equal(leftViewHash('#/reconciliation?q=SYN&view=v1&only=SETTLED', { show: 'statements', task: 'dispute', only: '' }), '#/reconciliation?q=SYN&task=dispute');
  equal(statementPlaceHash('#/reconciliation?q=SYN&view=v1', { show: 'unbilled', task: '', only: '' }), '#/reconciliation?q=SYN&view=v1&show=unbilled');
});
test('出单答回来的：出好了接着打开；没带上的按缘故合起来说；出不了的说怎么办', () => {
  const issued = readPublication(said('STATEMENT_PUBLISHED', { statement: 'SYN-ST-2', exclusions: [{ charge: 'A', cause: 'ALREADY_BILLED', billedOn: 'SYN-ST-1' }] }));
  equal(issued.opens, 'SYN-ST-2');
  match(issued.text ?? '', /没有带上的：1 笔已经在 SYN-ST-1 上/);
  equal(leftOut([{ charge: 'A', cause: 'ATTRIBUTED_AFTER_PERIOD' }, { charge: 'B', cause: 'ATTRIBUTED_AFTER_PERIOD' }, { charge: 'C', cause: 'CHARGE_ATTRIBUTION_UNCONFIGURED', missing: ['CHARGE_ATTRIBUTION_FORM'] }]), '2 笔归在截止那天以后；1 笔定不出归在哪天：「费用项目」里没定归在哪天');
  for (const outcome of ['PUBLICATION_INTENT_CONFLICT', 'STATEMENT_IMBALANCE', 'CHARGE_NOT_CONFIRMED', 'NO_CHARGE_IN_PERIOD', 'STATEMENT_CUT_UNCONFIGURED', 'SETTLEMENT_MOMENT_UNCONFIGURED', 'SETTLEMENT_MOMENT_NOT_ACCEPTED', 'NUMBERING_RULE_COLLISION', 'DOCUMENT_NUMBER_TOO_LONG', 'SOURCE_NOT_ACCEPTED']) {
    const reading = readPublication(said(outcome, { documentType: 'CUSTOMER_STATEMENT' }));
    deepEqual([reading.done, reading.opens, !!reading.text && !reading.text.includes(outcome)], [false, undefined, true], outcome);
  }
});
test('账期：同一天出过的不重名，作废了的也算；到点自动出的与别的日子不算', async () => {
  const named = async (...periods: string[]) => {
    answers({ outcome: 'STATEMENTS_LISTED', statements: periods.map((period) => statement({ period, voidedAt: at })), page: {} });
    const answer = await nextPeriod('SYN-ACCT', '2026-12-02');
    return answer.kind === 'outcome' && answer.body;
  };
  equal(await named('CYCLE/2026-12-02', '2026-12-03'), '2026-12-02');
  equal(await named('2026-12-02', '2026-12-02/2'), '2026-12-02/3');
});
test('出不了单：定不出归在哪天的说先不勾它，别的说重新打开', () => {
  const reasonOf = (cause: string) => readPublication(said('STATEMENT_IMBALANCE', { exclusions: [{ charge: 'A', cause, missing: ['CHARGE_ATTRIBUTION_FORM'] }] })).text ?? '';
  match(reasonOf('CHARGE_ATTRIBUTION_UNCONFIGURED'), /1 笔定不出归在哪天.*没定归在哪天。先不勾写着「还没定归哪天」的/);
  match(reasonOf('ATTRIBUTED_AFTER_PERIOD'), /1 笔归在截止那天以后。关掉重新打开/);
});

// ── 作废与争议 ──

test('作废：依据去掉前后空白；早就作废过的当办好了', async () => {
  const sent = answers({ outcome: 'STATEMENT_VOIDED' });
  equal((await voidJob('SYN-ST-1', ' 重量录错 ').run(at)).done, true);
  deepEqual(sent[0].body, { statement: 'SYN-ST-1', basis: '重量录错' });
  equal(readVoid(said('ALREADY_VOIDED')).done, true);
  equal(readVoid(said('SOURCE_NOT_ACCEPTED', { cause: '册上没有这张单' })).text, '没有受理：册上没有这张单。');
});
test('登记争议：一笔一项，各带自己的标识；答回来说争议号', async () => {
  equal(disputeId(new Date('2026-12-05T09:05:07.123Z'), 'a1-b2c3d4e5'), 'DISPUTE-20261205-090507-A1B2C3D4');
  const sent = answers({ outcome: 'DISPUTE_OPENED', documentNumber: 'SYN-DSP-1' });
  const [first] = disputeJobs([{ dispute: 'D1', statement: 'SYN-ST-1', charge: 'A', disputedAmount: '100', reason: '说重了', openedAt: at, name: '甲' }]);
  match((await first.run(at)).text ?? '', /SYN-DSP-1/);
  deepEqual(sent[0].body, { dispute: 'D1', statement: 'SYN-ST-1', charge: 'A', disputedAmount: '100', reason: '说重了', openedAt: at });
  equal(readDispute(said('EXISTING_DISPUTE')).done, true);
  for (const outcome of ['DISPUTE_CONFLICT', 'STATEMENT_VOIDED_TAKES_NO_DISPUTE', 'SOURCE_NOT_ACCEPTED']) equal(readDispute(said(outcome)).done, false, outcome);
});
test('客户几时提的：不早于发出、不晚于现在；作废以后提的不登在这张上', () => {
  const now = Date.parse(at);
  const issue = (value: string, voidedAt?: string) => openedAtIssue(value, { publishedAt: '2026-12-02T10:00:00Z', voidedAt }, now);
  equal(issue('2026-12-03T00:00:00Z'), undefined);
  match(issue('2026-12-02T09:59:00Z') ?? '', /早于/);
  match(issue('2026-12-05T00:02:00Z') ?? '', /晚于现在/);
  match(issue('2026-12-04T00:00:00Z', '2026-12-03T00:00:00Z') ?? '', /作废/);
  equal(issue('2026-12-02T12:00:00Z', '2026-12-03T00:00:00Z'), undefined);
  ok(issue('') && issue('写坏的'));
  equal(wordsIssue(' ', '写一句'), '写一句');
  equal(wordsIssue('长'.repeat(1000), ''), undefined);
  ok(wordsIssue('长'.repeat(1001), ''));
});
test('处理争议：几项同一个结论与依据；别人先处理成同一结论的当办好了，不同的说不能改', async () => {
  const sent = answers({ outcome: 'DISPUTE_RESOLVED', resolution: 'ACCEPTED' });
  const jobs = resolutionJobs([{ dispute: 'D1', name: '甲' }, { dispute: 'D2', name: '乙' }], 'ACCEPTED', ' 复秤少 0.5 千克 ');
  for (const job of jobs) equal((await job.run(at)).done, true);
  deepEqual(sent.map(({ body }) => body), ['D1', 'D2'].map((each) => ({ dispute: each, resolution: 'ACCEPTED', basis: '复秤少 0.5 千克', resolvedAt: '2026-12-05T00:00:00Z' })));
  equal(readResolution(said('DISPUTE_ALREADY_RESOLVED', { resolution: 'ACCEPTED' }), 'ACCEPTED').done, true);
  deepEqual([readResolution(said('DISPUTE_ALREADY_RESOLVED', { resolution: 'REJECTED' }), 'ACCEPTED')].map(({ done, over }) => [done, over]), [[false, true]]);
});

// ── 取数与表格 ──

test('一张单与它的各行有一样没读到就整份当没读到；册上没有的交回空', async () => {
  const lines = { outcome: 'STATEMENT_LINES_LISTED', currency: 'CNY', lines: [] };
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).includes('lines') ? lines : { outcome: 'STATEMENTS_LISTED', statements: [statement()], page: {} }), { status: 200 })) as typeof fetch;
  const whole = await loadStatementWhole('SYN-ST-1');
  equal(whole.kind === 'outcome' && whole.body?.statement.statementNumber, 'SYN-ST-1');
  const missing = await loadStatementWhole('SYN-ST-7');
  equal(missing.kind === 'outcome' && missing.body, null);
  globalThis.fetch = (async (input: RequestInfo | URL) => (String(input).includes('lines') ? new Response('{}', { status: 503 }) : new Response(JSON.stringify({ outcome: 'STATEMENTS_LISTED', statements: [statement()], page: {} }), { status: 200 }))) as typeof fetch;
  equal((await loadStatementWhole('SYN-ST-1')).kind === 'outcome', false);
});
test('一户没出账的：翻完各页；册上没有这一户的交回空', async () => {
  const sent = answers({ outcome: 'UNBILLED_ACCOUNTS_LISTED', accounts: [account()], page: {} }, { outcome: 'X', charges: [charge()], page: { next: 'c1' } }, { outcome: 'X', charges: [charge({ charge: 'SYN-CC-2' })], page: {} });
  const found = await loadUnbilled('SYN-ACCT');
  deepEqual(found.kind === 'outcome' && found.body && [found.body.charges.length, found.body.more], [2, false]);
  ok(sent[2].path.includes('after=c1'));
  answers({ outcome: 'UNBILLED_ACCOUNTS_LISTED', accounts: [account({ account: 'SYN-ACCT-2' })], page: {} });
  const missing = await loadUnbilled('SYN-ACCT');
  equal(missing.kind === 'outcome' && missing.body, null);
});
test('逐笔表格：认得中文，带逗号引号的包起来，像公式的不让表格软件算', () => {
  const text = sheetOf(['单号', '费用'], [{ texts: ['SYN-ST-1', '=1+1'], amount: '-1.00' }, { texts: ['SYN-ST-1', '运费,含"燃油"'], amount: '9.00' }]);
  ok(text.startsWith('\uFEFF单号,费用\r\n'));
  ok(text.includes("SYN-ST-1,'=1+1,-1.00\r\n"));
  ok(text.includes('SYN-ST-1,"运费,含""燃油""",9.00\r\n'));
});
