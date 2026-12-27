import { afterEach, beforeEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { May } from '../exceptions/exception-acts';
import { manualSupplierCostDecision, supplierBillAuditDecision, supplierBillDisputeDecision, supplierBillReceptionDecision } from '../operator-grants';
import { emptyRefdataNames, setCurrentRefdataNames, type RefdataNames } from '../refdata-names';
import type { AuditedPayableRecord, SupplierBillLineDecisionRecord, SupplierBillLineRecord, SupplierBillReceptionRecord, SupplierCostRecord } from '../settlement/api';
import { fundsApplicationDecision } from '../settlement/funds-decisions';
import { billAlso, billTurn, manualAlso, payableTurn, waitingTurn, type Hands } from './supplier-bills-acts';
import { billKey, billOfKey, billPlaceHash, billPlaceOf, billProgressCodes, billShows, billsHash, billTasks, customsFeeHash, declarationOf, leftViewHash, manualProgressCodes, waitingKey, waitingOfKey } from './supplier-bills-address';
import { auditPayloads, choicesFor, itemsToAudit, itemsToResolve, judgeOf, needsWhy, noParts, partsOf, plain, powersOn, segmentsOf, splitIssue, whyNot, type Judge, type Powers } from './supplier-bills-audit';
import { basisOf, billedBefore, contentOf, costRow, entityOf, kindOf, looseRow, matchPasted, mergePasted, offBy, offText, pastedLines, pastLinesOf, periodOf, rowFor, rowIssues, rowsFromBill, type EntryBill, type EntryRow, type Ground, type Numbered } from './supplier-bills-entry';
import { auditJob, auditSummary, entryJob, readEntry, readManual, readWithdrawal, segmentName } from './supplier-bills-run';
import { companyOptions, costChange, costNote, costWhere, lineDiff, lineName, linePill, lineTally, manualOptions, matchNote, payableNote, payablePill, progressNote, progressOf, progressOptions, versionNote, waitingNote } from './supplier-bills-words';

// 本文件钉供应商账单与应付页的纯逻辑：地址、轮到谁、怎么说、贴进来的怎么对、审的一段段怎么拆、送出去什么与答回来怎么认。合成数据只记 `S`。

const me = 'https://syn.example/dex#syn-auditor';
const all: May = () => true;
const none: May = () => false;
const holds = (...decisions: string[]): May => (decision) => decisions.includes(decision);
const billNames = { supplier: String, cost: String };
const hands = (may: May, over: Partial<Hands> = {}): Hands => ({ may, me, nameOf: (operator) => (operator === me ? '审核甲' : '别人'), registers: false, ...over });
const scales = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2], ['JPY', 0], ['USD', 2]]) } as RefdataNames;
const runAt = '2026-12-05T00:00:00.000Z';
const realFetch = globalThis.fetch;
beforeEach(() => setCurrentRefdataNames(scales));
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

const bill = (over: Partial<SupplierBillReceptionRecord> = {}): SupplierBillReceptionRecord =>
  ({ claim: 'BILL-1', claimVersion: '1', supplier: 'SYN-SUP', supplierBillNumber: 'INV-1', legalEntity: 'SYN-LE', period: '2026-12', currency: 'CNY', lineCount: 3, matchCount: 3, totalClaimedAmount: '3300', classificationCounts: { MATCHED: 3 }, payableLineCount: 0, payableAmount: '0', matchedWithoutPayableCount: 3, rejectedAmount: '0', openDisputeAmount: '0', undecidedAmount: '3300', auditAuthorityConfigured: true, auditAuthorityConfiguredNow: true, auditor: me, waitsFor: [over.auditor ?? me], receivedAt: '2026-12-01T00:00:00Z', recordedAt: '2026-12-01T00:00:00Z', ...over }) as SupplierBillReceptionRecord;
const cost = (over: Partial<SupplierCostRecord> = {}): SupplierCostRecord =>
  ({ version: 'V1', manual: false, reason: 'ACTUAL_FULFILLMENT', supplier: 'SYN-SUP', legalEntity: 'SYN-LE', feeItem: 'SYN-FEE', currency: 'CNY', amount: '1000', occurredAt: '2026-12-01T02:00:00Z', recordedAt: '2026-12-01T02:00:00Z', parcels: ['SYN-P1'], progress: 'AWAITING_BILL', bills: [], ...over }) as SupplierCostRecord;
const decision = (verdict: string, from: number, to: number, resolvesDispute?: string): SupplierBillLineDecisionRecord =>
  ({ decision: `${verdict}-${from}`, verdict, rangeFrom: String(from), rangeTo: String(to), ...(resolvesDispute ? { resolvesDispute } : {}) }) as SupplierBillLineDecisionRecord;
const line = (over: Partial<SupplierBillLineRecord> = {}): SupplierBillLineRecord =>
  ({ line: '1', feeItem: 'SYN-FEE', claimedAmount: '1000', classification: 'MATCHED', expectedVersion: 'V1', expectedAmount: '1000', matchedAmount: '1000', varianceAmount: '0', passedAmount: '0', rejectedAmount: '0', openDisputeAmount: '0', undecidedAmount: '1000', mustEscalate: false, decisions: [], payables: [], cost: { amount: '1000', passedAmount: '0', parcels: ['SYN-P1'], manual: false, withdrawn: false }, ...over }) as unknown as SupplierBillLineRecord;
const over12 = line({ claimedAmount: '1200', classification: 'PRICE_VARIANCE', varianceAmount: '200', undecidedAmount: '1200', basis: '单价不一样' });

// ── 地址 ──

test('看哪里写进地址再读回是同一处；检索词留着，点开的那一条不留', () => {
  for (const show of billShows) deepEqual(billPlaceOf(billsHash({ show })), { show, task: '', only: '' });
  for (const only of billProgressCodes) deepEqual(billPlaceOf(billsHash({ only })), { show: 'bills', task: '', only });
  for (const only of manualProgressCodes) deepEqual(billPlaceOf(billsHash({ show: 'manual', only })), { show: 'manual', task: '', only });
  for (const task of billTasks) deepEqual(billPlaceOf(billsHash({ task })), { show: task === 'unpaid' ? 'payables' : 'bills', task, only: '' });
  deepEqual(billPlaceOf(billsHash({ task: 'audit', only: 'mine' })), { show: 'bills', task: 'audit', only: 'mine' });
  equal(billPlaceHash('#/supplier-bills?q=SYN&open=X&task=audit', { show: 'waiting', task: '', only: '' }), '#/supplier-bills?q=SYN&show=waiting');
  equal(leftViewHash('#/supplier-bills?view=v1&q=SYN', { show: 'bills', task: '', only: '' }), '#/supplier-bills?q=SYN');
});
test('认不得的当没点名，一种看法的词落不到另一种上；没有「归我审」的队不认它', () => {
  deepEqual(billPlaceOf('#/supplier-bills?show=nope&task=nope&only=nope'), { show: 'bills', task: '', only: '' });
  deepEqual(billPlaceOf('#/supplier-bills?show=payables&only=AUDITED'), { show: 'payables', task: '', only: '' });
  deepEqual(billPlaceOf('#/supplier-bills?task=auditor&only=mine'), { show: 'bills', task: 'auditor', only: '' });
});
test('报关批次带过来登一笔报关费：早先那种写法照旧认，换到别的看法就不再带着', () => {
  equal(declarationOf(customsFeeHash('SYN-DU-1')), 'SYN-DU-1');
  equal(declarationOf('#/supplier-bills?tab=manual-costs&declaration=SYN-DU-1'), 'SYN-DU-1');
  deepEqual(billPlaceOf('#/supplier-bills?tab=manual-costs'), { show: 'manual', task: '', only: '' });
  equal(declarationOf('#/supplier-bills?declaration=SYN-DU-1'), '');
  equal(billPlaceHash(customsFeeHash('SYN-DU-1'), { show: 'payables', task: '', only: '' }), '#/supplier-bills?show=payables');
});
test('右栏的键拆得回来，主张标识里带斜杠也一样；只给主张的不点名版本', () => {
  deepEqual(billOfKey(billKey({ claim: 'SYN-SUP/INV/2610', claimVersion: '2' })), { claim: 'SYN-SUP/INV/2610', version: '2' });
  deepEqual(billOfKey('SYN-SUP/INV/2610'), { claim: 'SYN-SUP/INV/2610', version: '' });
  deepEqual(waitingOfKey(waitingKey({ supplier: 'SYN-SUP', currency: 'CNY' })), { supplier: 'SYN-SUP', currency: 'CNY' });
});

// ── 轮到谁 ──

const turnOf = (row: SupplierBillReceptionRecord, by: Hands) => {
  const turn = billTurn(row, by);
  return turn && ('act' in turn ? turn.act : turn.waits);
};
test('付不付由登记的审核人定：是我就给键，是别人就说等谁；没登审核人的，登得了的去登', () => {
  equal(turnOf(bill(), hands(all)), 'audit');
  equal(turnOf(bill({ auditor: 'https://syn.example/dex#other' }), hands(all)), '等 别人 审');
  ok(String(turnOf(bill(), hands(none))).startsWith('等'));
  equal(turnOf(bill({ auditor: undefined, auditAuthorityConfiguredNow: false }), hands(all, { registers: true })), 'auditor');
  equal(turnOf(bill({ auditor: undefined, auditAuthorityConfiguredNow: false }), hands(all)), '等登审核人');
  equal(turnOf(bill({ undecidedAmount: '0' }), hands(all)), null);
  equal(turnOf(bill({ replacedBy: '2' }), hands(all)), null);
});
test('再审一段争议要审核与争议裁决两样授予，还得是登记的审核人', () => {
  const disputed = bill({ undecidedAmount: '0', openDisputeAmount: '300' });
  equal(turnOf(disputed, hands(all)), 'resolve');
  equal(turnOf(disputed, hands(holds(supplierBillAuditDecision, supplierBillDisputeDecision))), 'resolve');
  ok(String(turnOf(disputed, hands(holds(supplierBillAuditDecision)))).startsWith('等'));
  equal(turnOf(bill({ undecidedAmount: '0', openDisputeAmount: '300', auditor: 'https://syn.example/dex#other' }), hands(all)), '等 别人 再审');
});
test('超过升级金额的行等再批的人：轮到我再批就给键；审核人审完自己的，说等谁再批；两位都要等的都说出来', () => {
  const chief = 'https://syn.example/dex#syn-chief';
  const names = (operator: string) => ({ [me]: '审核甲', [chief]: '经理乙' })[operator] ?? '别人';
  const label = (row: SupplierBillReceptionRecord, by: Hands) => {
    const turn = billTurn(row, by);
    return turn && ('act' in turn ? turn.label : turn.waits);
  };
  const both = bill({ escalationApprover: chief, waitsFor: [me, chief] });
  equal(label(both, hands(all)), '审核');
  equal(label(both, hands(all, { me: chief })), '再批');
  equal(label(both, hands(all, { me: 'x#y', nameOf: names })), '等 审核甲、经理乙 审');
  const rest = bill({ escalationApprover: chief, waitsFor: [chief] });
  equal(label(rest, hands(all, { nameOf: names })), '等 经理乙 再批');
  // 只剩超过的几行时，审核人付不了，不认的照样能拒；不是审核人的没有这一枚。
  deepEqual(billAlso(rest, hands(all)).map(({ act }) => act), ['more', 'again', 'audit', 'dispute']);
  deepEqual(billAlso(rest, hands(all, { me: 'x#y' })).map(({ act }) => act), ['more', 'again', 'dispute']);
  equal(label({ ...rest, undecidedAmount: '0', openDisputeAmount: '300' }, hands(all, { me: chief })), '再审争议');
  // 再批的人也能再审争议，哪怕这会儿先轮到审核人。
  deepEqual(billAlso(bill({ escalationApprover: chief, openDisputeAmount: '1' }), hands(all, { me: chief })).map(({ act }) => act), ['more', 'again', 'resolve', 'dispute']);
});
test('还能办的：有新版的只留着看；没记下账单号的登不了更正版；不是审核人也能挂争议', () => {
  const also = (row: SupplierBillReceptionRecord, by: Hands) => billAlso(row, by, 'audit').map(({ act }) => act);
  deepEqual(also(bill(), hands(all)), ['more', 'again']);
  deepEqual(also(bill({ supplierBillNumber: undefined }), hands(all)), ['more']);
  deepEqual(also(bill({ replacedBy: '2' }), hands(all)), []);
  deepEqual(billAlso(bill({ auditor: 'x#y' }), hands(holds(supplierBillDisputeDecision))).map(({ act }) => act), ['dispute']);
  deepEqual(also(bill({ openDisputeAmount: '1' }), hands(all)), ['more', 'again', 'resolve']);
  deepEqual(also(bill(), hands(none)), []);
});
test('应付没付清去核销；等账单的去登；人工成本审出应付以后撤不下', () => {
  const act = (turn: ReturnType<typeof payableTurn> | ReturnType<typeof waitingTurn>) => turn && ('act' in turn ? turn.act : 'waits');
  equal(act(payableTurn({ settled: false }, hands(holds(fundsApplicationDecision)))), 'collect');
  equal(act(payableTurn({ settled: false }, hands(none))), 'waits');
  equal(act(payableTurn({ settled: true }, hands(all))), null);
  equal(act(waitingTurn(hands(holds(supplierBillReceptionDecision)))), 'enter');
  equal(act(waitingTurn(hands(none))), 'waits');
  const may = holds(manualSupplierCostDecision);
  deepEqual(manualProgressCodes.map((progress) => manualAlso({ progress }, { may }).length), [1, 1, 0, 0]);
  equal(manualAlso({ progress: 'AWAITING_BILL' }, { may: none }).length, 0);
});

// ── 怎么说 ──

test('走到哪认得出来，读口没给的照金额认；每一格筛选都有中文', () => {
  equal(progressOf(bill({ progress: 'DISPUTED' })), 'DISPUTED');
  deepEqual([bill(), bill({ auditAuthorityConfiguredNow: false }), bill({ undecidedAmount: '0', openDisputeAmount: '3' }), bill({ undecidedAmount: '0' }), bill({ replacedBy: '2' })].map(progressOf), [...billProgressCodes]);
  for (const { value, label } of [...progressOptions, ...manualOptions]) ok(label && label !== value, value);
  equal(progressNote(bill({ undecidedAmount: '0', payableAmount: '3000', rejectedAmount: '300' })), '该付 30.00 CNY，拒绝 3.00 CNY');
  equal(progressNote(bill({ undecidedAmount: '0', payableAmount: '0', rejectedAmount: '3300' })), '一分都没有通过');
  equal(progressNote(bill({ replacedBy: '2' })), '照第 2 版');
  equal(matchNote(bill({ classificationCounts: { MATCHED: 1, PRICE_VARIANCE: 2 } })), '3 行，2 行对不上');
  equal(matchNote(bill()), '3 行');
  deepEqual([versionNote(bill()), versionNote(bill({ claimVersion: 'v1' })), versionNote(bill({ claimVersion: '2', supplementsClaim: 'X' }))], ['', '', '第 2 版，追加的']);
});
test('一行和我们算的差多少、审成了什么、所对的成本后来变了什么', () => {
  equal(lineDiff(line(), 'CNY'), '和我们算的一样');
  match(lineDiff(over12, 'CNY'), /按我们算的是 10\.00 CNY，多收 2\.00 CNY，/);
  match(lineDiff({ ...over12, varianceAmount: '-200' }, 'CNY'), /少收 2\.00 CNY/);
  deepEqual(
    [line(), line({ undecidedAmount: '0', openDisputeAmount: '1' }), line({ undecidedAmount: '0', passedAmount: '1000' }), line({ undecidedAmount: '0', passedAmount: '1', rejectedAmount: '999' }), line({ undecidedAmount: '0', rejectedAmount: '1000' })].map((each) => linePill(each).label),
    ['没审', '争议中', '通过', '通过一部分', '拒绝'],
  );
  const changed = (over: object, passedAmount = '0') => costChange(line({ passedAmount, cost: { ...line().cost!, ...over } }), 'CNY');
  equal(changed({}), '');
  match(changed({ withdrawn: true, manual: true }), /已经撤下/);
  match(changed({ withdrawn: true }), /运输作废/);
  match(changed({ replacedBy: 'V2', currentAmount: '900' }), /改算成 9\.00 CNY/);
  equal(changed({ passedAmount: '1000' }, '400'), '别的账单上已经凭这笔成本通过 6.00 CNY');
  equal(lineTally(line({ passedAmount: '700', rejectedAmount: '300' }), 'CNY'), '上一版通过 7.00 CNY，上一版拒绝 3.00 CNY');
  equal(lineTally(undefined, 'CNY'), '');
  match(lineName(line({ cost: undefined, basis: '账单写 X-9' }), String), /^账单写 X-9，/);
});
test('一笔成本落在哪里；在几张账单上的号不重复说；撤下的说为什么', () => {
  equal(costWhere({ parcels: [], declaration: undefined }, String), '不分到货上');
  equal(costWhere({ parcels: ['A', 'B'], declaration: 'SYN-DU-1' }, String), '报关批次 SYN-DU-1（2 件）');
  const on = (supplierBillNumber: string | undefined, claim: string) => ({ supplierBillNumber, claim }) as SupplierCostRecord['bills'][number];
  equal(costNote(cost({ bills: [on('INV-1', 'A'), on('INV-1', 'A'), on(undefined, 'B')] })), 'INV-1、B');
  equal(costNote(cost({ progress: 'WITHDRAWN', withdrawalReason: '登错了' })), '登错了');
  deepEqual([waitingNote({ manualCount: 0, costCount: 2 }), waitingNote({ manualCount: 2, costCount: 2 }), waitingNote({ manualCount: 1, costCount: 2 })], ['', '都是人工登的', '其中人工登的 1 笔']);
});
test('应付还差多少；付超了照实说', () => {
  const payable = (paidAmount: string, settled: boolean) => ({ paidAmount, settled, amount: '1000', currency: 'CNY' }) as AuditedPayableRecord;
  deepEqual([payable('0', false), payable('400', false), payable('1000', true)].map((each) => payablePill(each).label), ['没付', '付了一部分', '付清了']);
  deepEqual([payable('0', false), payable('400', false), payable('1000', true), payable('1200', true)].map(payableNote), ['', '还差 6.00 CNY', '', '多付了 2.00 CNY']);
});
test('选单里同名的几家带上编号，不同名的只说名称', () => {
  deepEqual(companyOptions(new Map([['A', '甲'], ['B', '甲'], ['C', '乙']]), (id) => id !== 'B').map(({ label }) => label).sort(), ['乙', '甲（A）'].sort());
});

// ── 贴进来的 ──

const read = (text: string, currency = 'CNY') => pastedLines(text, 2, currency).map(({ number, minor, unreadable }) => [number, minor, !!unreadable]);
test('照表格贴：号在前、金额在后，中间的日期与重量不当号；表头与合计不算；没有号的照写的字留着；没写金额的照我们算的', () => {
  deepEqual(read('运单号\t日期\t金额\nIDP0001\t2026-12-01\t1.25\t12.34\nIDP0002 ￥1,200.50\n\nIDP0003'), [['IDP0001', 1234n, false], ['IDP0002', 120050n, false], ['IDP0003', null, false]]);
  deepEqual(read('IDP0001,12.34'), [['IDP0001', 1234n, false]]);
  deepEqual(read('操作费 50.00\n合计\t62.34\nTOTAL: 62.34'), [['操作费', 5000n, false]]);
  deepEqual(read('IDP0001 12.345\nIDP0002 -3.00'), [['IDP0001', null, true], ['IDP0002', null, true]]);
});
test('金额后面还有币种、备注、日期，或者币种和金额连着写，都认得出金额', () => {
  const same = [['IDP20260001', 1500n, false]];
  for (const text of ['IDP20260001\t15.00\tCNY', 'IDP20260001 CNY 15.00', 'IDP20260001 15.00元', 'IDP20260001 RMB15.00 2026-12-01', 'IDP20260001 15.00 偏远附加', 'IDP20260001,15.00,CNY', 'IDP20260001, 15.00, 已核', 'IDP20260001 1.25 CNY 15.00', 'IDP20260001 2026-12-01 10:30 15.00']) deepEqual(read(text), same, text);
  deepEqual(read('IDP20260001 US$15.00', 'USD'), same);
  deepEqual(read('12345678 15.00 备注'), [['12345678', 1500n, false]]);
  deepEqual(read('9400100000000000000013 19.20'), [['9400100000000000000013', 1920n, false]]);
  deepEqual(read('操作费 50.00 CNY\n合计：65.00元\n合计 65.00 CNY'), [['操作费', 5000n, false]]);
});
test('认不准的、写的是别的币种的，算没读成，不当作没写金额', () => {
  for (const text of ['IDP20260001 1.25 15.00 备注', 'IDP20260001 US$15.00', 'IDP20260001 15.00 USD', 'IDP20260001 15.00USD', 'IDP20260001 USD 15.00', 'IDP20260001 15.00/票', 'IDP20260001 1.2kg', 'IDP20260001 (15.00)']) deepEqual(read(text), [['IDP20260001', null, true]], text);
  deepEqual(read('IDP20260001\nIDP20260002 备注\nIDP20260003 2026-12-01'), [['IDP20260001', null, false], ['IDP20260002', null, false], ['IDP20260003', null, false]]);
});
const numbered = [
  { cost: cost(), numbers: ['IDP1', 'SYN-P1'] },
  { cost: cost({ version: 'V2', amount: '300' }), numbers: ['IDP1', 'SYN-P1'] },
  { cost: cost({ version: 'V3', amount: '500' }), numbers: ['IDP2'] },
];
const pasted = (text: string, used: string[] = []) => {
  const { taken, left, several } = matchPasted(pastedLines(text, 2, 'CNY'), numbered, { settled: new Set(used) });
  return { taken: [...taken].map(([version, { minor }]) => `${version}=${minor}`), left: left.map(({ number }) => number), several: several.map(({ number }) => number) };
};
test('先认金额一样的，剩下的一个号下只有一笔就是它；合起来正好的几笔都算；说不清的交给人勾', () => {
  deepEqual(pasted('idp1 3.00\nIDP1 11.00'), { taken: ['V2=300', 'V1=1100'], left: [], several: [] });
  deepEqual(pasted('IDP1 13.00'), { taken: ['V1=1000', 'V2=300'], left: [], several: [] });
  deepEqual(pasted('IDP1 12.00'), { taken: [], left: [], several: ['IDP1'] });
  deepEqual(pasted('IDP2'), { taken: ['V3=500'], left: [], several: [] });
  deepEqual(pasted('IDP9 1.00\nIDP2 x9'), { taken: [], left: ['IDP9', 'IDP2'], several: [] });
  deepEqual(pasted('IDP2 5.00', ['V3']), { taken: [], left: ['IDP2'], several: [] });
});
const onBill = (supplierBillNumber: string, claimedAmount: string, rejectedAmount = '0') => ({ claim: `C-${supplierBillNumber}`, claimVersion: '1', supplierBillNumber, line: '1', claimedAmount, rejectedAmount }) as SupplierCostRecord['bills'][number];
const nothingPast = pastLinesOf([]);
const newBill: Ground = { before: [], past: nothingPast };
const merge = (text: string, rows: readonly EntryRow[], costs: readonly Numbered[], ground: Ground = newBill, sure = true) => {
  let serial = 0;
  return mergePasted(pastedLines(text, 2, 'CNY'), rows, costs, { currency: 'CNY', ground, sure, feeItem: 'SYN-FEE', keyOf: () => `new/${(serial += 1)}` });
};
const kinds = (rows: readonly EntryRow[]) => rows.map(({ version, number, amount, why, ref }) => [version ?? '', number ?? '', amount, why, ref ?? '']);
test('在别的账单上收过没有：整行拒掉的不算；形成过应付的算，除非就是这份账单自己的', () => {
  const own = pastLinesOf([[line()]]);
  equal(billedBefore(cost({ bills: [onBill('INV-0', '1000')], progress: 'ON_BILL' }), nothingPast), true);
  equal(billedBefore(cost({ bills: [onBill('INV-0', '1000', '1000')] }), nothingPast), false);
  equal(billedBefore(cost({ progress: 'PAYABLE' }), nothingPast), true);
  equal(billedBefore(cost({ progress: 'PAYABLE' }), own), false);
  equal(billedBefore(cost({ progress: 'PAYABLE', bills: [onBill('INV-0', '1000')] }), own), false);
  equal(billedBefore(cost({ progress: 'PAYABLE', bills: [onBill('INV-0', '1000')] }), pastLinesOf([[line()], []])), true);
  equal(billedBefore(cost({ progress: 'PAYABLE' }), pastLinesOf([[line()], []])), false);
});
test('重复收的那一笔，不算到同一票另一笔没收过的成本上；不论贴几次、点几次勾都是重复收费', () => {
  const paid = cost({ version: 'PAID', amount: '1920', progress: 'PAYABLE', bills: [onBill('INV-0', '1920')] });
  const costs = [{ cost: cost({ version: 'EXTRA', amount: '1500', manual: true }), numbers: ['IDP00001'] }, { cost: paid, numbers: ['IDP00001'] }];
  const once = merge('IDP00001 19.20', [], costs);
  deepEqual(kinds(once.rows), [['PAID', 'IDP00001', '19.20', 'DUPLICATE_BILLING', '']]);
  match(once.said, /对上 0 笔成本；1 笔在别的账单上收过/);
  deepEqual(once.eyed, ['PAID']);
  equal(rowFor(paid, 'CNY', newBill, []).why, 'DUPLICATE_BILLING');
  deepEqual(kinds(merge('IDP00001 19.20', once.rows, costs).rows), kinds(once.rows));
  deepEqual(kinds(merge('IDP00001 15.00', [], costs).rows), [['EXTRA', 'IDP00001', '15.00', '', '']]);
});
test('号或成本没查成：金额一样的先认下，别的留在框里，一行都不生成；查成了再对还认得出', () => {
  const half = merge('idp1 3.00\nIDP1 9.99\nQH-77 30.00', [], numbered, newBill, false);
  deepEqual(kinds(half.rows), [['V2', 'idp1', '3.00', '', '']]);
  deepEqual(half.stay.map(({ raw }) => raw), ['IDP1 9.99', 'QH-77 30.00']);
  match(half.said, /2 行留在框里：这次没查成/);
  deepEqual(kinds(merge('QH-77 30.00', half.rows, numbered).rows)[1], ['', 'QH-77', '30.00', '', '']);
});
test('没写金额的照我们算的填，说明是哪几行；读不准的留着', () => {
  const merged = merge('IDP2\nIDP1 1.25 3.00 备注', [], numbered);
  deepEqual(kinds(merged.rows), [['V3', 'IDP2', '5.00', '', '']]);
  match(merged.said, /1 行没写金额，照我们算的填了/);
  match(merged.said, /1 行留在框里：没认出号，或者金额读不准/);
  deepEqual(merged.stay.map(({ number }) => number), ['IDP1']);
});
test('一张账单上同一笔钱写了两行是重复收费；同一个号后来又贴、金额不一样的，留着让人改那一行', () => {
  const twice = merge('IDP2 5.00\nIDP2 5.00', [], numbered);
  deepEqual(kinds(twice.rows), [['V3', 'IDP2', '5.00', '', ''], ['V3', 'IDP2', '5.00', 'DUPLICATE_BILLING', '']]);
  match(twice.said, /1 行和这张账单上另一行收的是同一笔钱/);
  const again = merge('IDP2 4.00\nIDP2 5.00', twice.rows, numbered);
  deepEqual([again.rows.length, again.stay.map(({ raw }) => raw)], [2, ['IDP2 4.00']]);
  match(again.said, /1 行上面已经有了；1 行留在框里：这个号上面已经有一行/);
  deepEqual(kinds(merge('IDP2 5.00\nIDP2 2.00', [], numbered).rows), [['V3', 'IDP2', '5.00', '', ''], ['', 'IDP2', '2.00', '', '']]);
});

// ── 逐行 ──

test('金额一样就是对上了；不一样要说差在哪；没有对应成本的照实登', () => {
  const at = (amount: string, why: Parameters<typeof looseRow>[1] = {}) => ({ ...costRow(cost(), 'CNY'), amount, ...why });
  equal(costRow(cost(), 'CNY').amount, '10.00');
  equal(kindOf(at('10'), cost(), 'CNY'), 'MATCHED');
  equal(kindOf(at('12'), cost(), 'CNY'), '');
  equal(kindOf(at('12', { why: 'PRICE_VARIANCE' }), cost(), 'CNY'), 'PRICE_VARIANCE');
  equal(kindOf(at('10', { why: 'PRICE_VARIANCE' }), cost(), 'CNY'), 'MATCHED');
  equal(kindOf(at('10', { why: 'DUPLICATE_BILLING' }), cost(), 'CNY'), 'DUPLICATE_BILLING');
  equal(kindOf(looseRow('a', { amount: '1' }), undefined, 'CNY'), 'NO_MATCHING_OCCURRENCE');
  equal(offText(offBy(at('12'), cost(), 'CNY')!, 'CNY'), '多收 2.00 CNY');
  equal(offText(offBy(at('9'), cost(), 'CNY')!, 'CNY'), '少收 1.00 CNY');
  equal(offBy(at('10.00'), cost(), 'CNY'), null);
  deepEqual(Object.keys(rowIssues(at(''), cost(), 'CNY')), ['amount']);
  deepEqual(Object.keys(rowIssues(at('12'), cost(), 'CNY')), ['why']);
  deepEqual(Object.keys(rowIssues(looseRow('a', { amount: '1' }), undefined, 'CNY')), ['feeItem', 'basis']);
  deepEqual(rowIssues(looseRow('a', { amount: '1', number: 'X-9', feeItem: 'F' }), undefined, 'CNY'), {});
});
test('币种小数位没读到时不猜金额', () => {
  setCurrentRefdataNames(emptyRefdataNames);
  equal(costRow(cost(), 'CNY').amount, '');
  equal(rowIssues({ ...costRow(cost(), 'CNY'), amount: '10' }, cost(), 'CNY').amount?.includes('金额'), true);
});
test('没写依据的照数说清楚；人写了的照写', () => {
  const at = { ...costRow(cost(), 'CNY'), amount: '12', why: 'PRICE_VARIANCE' as const };
  equal(basisOf(at, cost(), 'CNY'), '账单收 12.00 CNY，按我们算的是 10.00 CNY，多收 2.00 CNY');
  equal(basisOf({ ...at, basis: ' 涨价没通知 ' }, cost(), 'CNY'), '涨价没通知');
  match(basisOf({ ...at, why: 'DUPLICATE_BILLING' }, cost({ bills: [onBill('INV-0', '1000'), onBill('INV-9', '1000', '1000')] }), 'CNY'), /^已经在账单 INV-0 上收过$/);
  match(basisOf(looseRow('a', { number: 'X-9' }), undefined, 'CNY'), /X-9/);
});
test('更正版带着上一版各行：成本换过版的照新的比，撤下的当作没有对应的', () => {
  const lines = [line(), line({ line: '2', expectedVersion: 'V2', claimedAmount: '1200', classification: 'PRICE_VARIANCE', basis: '单价', cost: { ...line().cost!, replacedBy: 'V3' } }), line({ line: '3', expectedVersion: 'V9', claimedAmount: '70' })];
  const rows = rowsFromBill(lines, new Map([['V1', cost()], ['V3', cost({ version: 'V3', amount: '1200' })]]), 'CNY');
  deepEqual(rows.map(({ ref, version, why, basis }) => [ref, version, why, basis]), [['1', 'V1', '', ''], ['2', 'V3', '', ''], ['3', undefined, '', '原来对的那笔成本已经撤下']]);
  equal(kindOf(rows[1], cost({ amount: '1200' }), 'CNY'), 'MATCHED');
});
const again = (versions: SupplierBillLineRecord[][], costs: SupplierCostRecord[]): Ground => ({ before: rowsFromBill(versions[versions.length - 1], new Map(costs.map((each) => [each.version, each])), 'CNY'), past: pastLinesOf(versions) });
const at = (row: EntryRow, costs: readonly SupplierCostRecord[], ground: Ground, rows: readonly EntryRow[]) => contentOf(head, [...rows, row], new Map(costs.map((each) => [each.version, each])), [...ground.past.lines.keys()]).lines.map(({ line: ref }) => ref);
test('更正版里去掉一行再勾回来、再贴回来，都还是原来那一行；改过数的差在哪重说，判过重复的还是重复', () => {
  const costs = [cost({ version: 'NEW', amount: '2000' }), cost({ version: 'V2', amount: '300', progress: 'PAYABLE', bills: [onBill('INV-0', '300')] })];
  const ground = again([[line({ cost: { ...line().cost!, replacedBy: 'NEW' } }), line({ line: '5', expectedVersion: 'V2', claimedAmount: '300', classification: 'DUPLICATE_BILLING', basis: '上一张收过' })]], costs);
  deepEqual(kinds(ground.before), [['NEW', '', '10.00', '', '1'], ['V2', '', '3.00', 'DUPLICATE_BILLING', '5']]);
  deepEqual(rowFor(costs[0], 'CNY', ground, []), ground.before[0]);
  const byNumber = costs.map((each, index) => ({ cost: each, numbers: [`IDP0000${index}`] }));
  for (const rows of [[], ground.before]) deepEqual(kinds(merge('IDP00000 20.00\nIDP00001 3.00', rows, byNumber, ground).rows), [['NEW', 'IDP00000', '20.00', '', '1'], ['V2', 'IDP00001', '3.00', 'DUPLICATE_BILLING', '5']]);
  equal(merge('IDP00001 3.00', [], byNumber, ground).rows[0].basis, '上一张收过');
});
test('新添的行不占历版用过的行号；早先某一版去掉的那笔成本回来，用回它自己的行号', () => {
  const costs = [cost(), cost({ version: 'V2', amount: '400', progress: 'PAYABLE' }), cost({ version: 'V3', amount: '500' })];
  const ground = again([[line(), line({ line: '2', expectedVersion: 'V2', claimedAmount: '400', passedAmount: '400' })], [line()]], costs);
  deepEqual(at(rowFor(costs[2], 'CNY', ground, ground.before), costs, ground, ground.before), ['1', '3']);
  const back = rowFor(costs[1], 'CNY', ground, ground.before);
  deepEqual([back.ref, back.why], ['2', '']);
  equal(ground.past.lines.get('2')?.passedAmount, '400');
  // 行号后来让给了别的成本的，不再还给它。
  const taken = again([[line({ line: '2', expectedVersion: 'V2' })], [line({ line: '2', expectedVersion: 'V3' })]], costs);
  deepEqual([taken.past.refsOf.get('V2'), taken.past.refsOf.get('V3')], [undefined, ['2']]);
  equal(rowFor(costs[1], 'CNY', taken, taken.before).why, 'DUPLICATE_BILLING');
});
test('更正版里再贴整张账单：没有对应成本的那一行不多出一份；说不准是不是同一行的留着问', () => {
  const none = line({ line: '6', expectedVersion: undefined, cost: undefined, claimedAmount: '3000', classification: 'NO_MATCHING_OCCURRENCE', basis: '账单上写的号是 QH-FEE-77，我们没有这一票的成本' });
  const ground = again([[line(), none]], [cost()]);
  const costs = [{ cost: cost(), numbers: ['IDP00001'] }];
  const same = merge('IDP00001 10.00\nqh-fee-77 30.00', ground.before, costs, ground);
  deepEqual([same.rows.length, same.stay.length], [2, 0]);
  match(same.said, /1 行上面已经有了/);
  const dearer = merge('QH-FEE-77 35.00', ground.before, costs, ground);
  deepEqual([dearer.rows.length, dearer.stay.length], [2, 1]);
  const other = merge('QH-FEE-78 30.00\nQH-FEE-79 12.00', ground.before, costs, ground);
  deepEqual([other.stay.map(({ number }) => number), kinds(other.rows)[2]], [['QH-FEE-78'], ['', 'QH-FEE-79', '12.00', '', '']]);
  match(other.said, /是同一行就从框里删掉/);
  // 先去掉了再贴回来，用回原来的行号。
  deepEqual(kinds(merge('QH-FEE-77 30.00', ground.before.slice(0, 1), costs, ground).rows)[1], ['', 'QH-FEE-77', '30.00', '', '6']);
});
test('账单开给谁、是哪个月的，照勾着的成本预填；说不准的留空', () => {
  equal(entityOf([cost(), cost()]), 'SYN-LE');
  equal(entityOf([cost(), cost({ legalEntity: 'SYN-LE-2' })]), '');
  equal(periodOf([cost({ occurredAt: '2026-11-30T17:00:00Z' }), cost({ occurredAt: '2026-10-01T00:00:00Z' })], 'Asia/Shanghai'), '2026-12');
  equal(periodOf([], 'Asia/Shanghai'), '');
});
const head: EntryBill = { supplier: 'SYN-SUP', number: ' INV-1 ', legalEntity: 'SYN-LE', period: '2026-12', currency: 'CNY', receivedAt: '2026-12-02T00:00:00Z', supplements: '' };
test('送出去的：对上的不带依据，别的带；更正版行号沿用，新添的不占上一版用过的号', () => {
  const costs = new Map([['V1', cost()], ['V2', cost({ version: 'V2', amount: '300', feeItem: 'SYN-FEE-2' })]]);
  const rows = [{ ...costRow(cost(), 'CNY'), ref: '2' }, { ...costRow(cost({ version: 'V2', amount: '300' }), 'CNY'), amount: '4', why: 'QUANTITY_VARIANCE' as const }, looseRow('x', { amount: '1', number: 'X-9', feeItem: 'SYN-FEE-3' })];
  const content = contentOf(head, rows, costs, ['1', '2', '3']);
  equal(content.supplierBillNumber, 'INV-1');
  equal('supplementsClaim' in content, false);
  deepEqual(content.lines, [{ line: '2', feeItem: 'SYN-FEE', claimed: '1000' }, { line: '4', feeItem: 'SYN-FEE-2', claimed: '400' }, { line: '5', feeItem: 'SYN-FEE-3', claimed: '100' }]);
  deepEqual(content.directives.map(({ line: ref, classification, expectedVersion, basis }) => [ref, classification, expectedVersion, !!basis]), [['2', 'MATCHED', 'V1', false], ['4', 'QUANTITY_VARIANCE', 'V2', true], ['5', 'NO_MATCHING_OCCURRENCE', undefined, true]]);
  equal(contentOf({ ...head, supplements: 'BILL-0' }, rows, costs).supplementsClaim, 'BILL-0');
});

// ── 审 ──

test('一行最多能付多少：对上的金额与那笔成本没用掉的，取小的；撤下的付不了', () => {
  const room = (each: SupplierBillLineRecord) => itemsToAudit([each]).map(({ open, room: most }) => [open, most]);
  deepEqual(room(line()), [[1000n, 1000n]]);
  deepEqual(room(over12), [[1200n, 1000n]]);
  deepEqual(room(line({ cost: { ...line().cost!, passedAmount: '700' } })), [[1000n, 300n]]);
  deepEqual(room(line({ cost: { ...line().cost!, withdrawn: true } })), [[1000n, 0n]]);
  deepEqual(room(line({ passedAmount: '1000', decisions: [decision('PASSED', 0, 1000)] })), []);
  equal(plain(itemsToAudit([line()])[0], 'CNY'), true);
  equal(plain(itemsToAudit([over12])[0], 'CNY'), false);
  equal(plain(itemsToAudit([line({ cost: { ...line().cost!, replacedBy: 'V2' } })])[0], 'CNY'), false);
});
test('能选的办法照各人能定什么给：不是审核人只能争议；再审只能定付还是不付', () => {
  const values = (each: SupplierBillLineRecord, powers: Powers) => choicesFor(itemsToAudit([each])[0], powers, 'CNY').map(({ value }) => value);
  const auditor = { pass: true, reject: true, dispute: true };
  deepEqual(values(line(), auditor), ['pass', 'dispute', 'reject', 'split']);
  deepEqual(values(over12, auditor), ['passDispute', 'passReject', 'dispute', 'reject', 'split']);
  deepEqual(values(over12, { ...auditor, dispute: false }), ['passReject', 'reject', 'split']);
  deepEqual(values(over12, { pass: false, reject: false, dispute: true }), ['dispute']);
  deepEqual(values(line({ matchedAmount: '0', classification: 'NO_MATCHING_OCCURRENCE', cost: undefined }), auditor), ['dispute', 'reject']);
  const [open] = itemsToResolve([line({ claimedAmount: '1200', openDisputeAmount: '200', passedAmount: '900', decisions: [decision('PASSED', 0, 900), decision('DISPUTED', 900, 1200), decision('REJECTED', 900, 1000, 'DISPUTED-900')] })]);
  deepEqual([open.open, open.room, open.free], [200n, 100n, [{ from: 1000n, to: 1200n }]]);
  deepEqual(choicesFor(open, auditor, 'CNY').map(({ value }) => value), ['passReject', 'reject', 'split']);
});
test('一行谁能定付：审核人只付没超过升级金额的，超过的只能拒绝、争议；再批的人只管超过的', () => {
  const chief = 'https://syn.example/dex#syn-chief';
  const row = { auditor: me, escalationApprover: chief };
  deepEqual([judgeOf(row, me), judgeOf(row, chief), judgeOf(row, 'x#y'), judgeOf({}, null)], ['auditor', 'approver', null, null]);
  const above = line({ mustEscalate: true });
  const values = (each: SupplierBillLineRecord, judge: Judge) => choicesFor(itemsToAudit([each])[0], powersOn(each, judge, true), 'CNY').map(({ value }) => value);
  deepEqual(values(above, 'auditor'), ['dispute', 'reject']);
  deepEqual(values(above, 'approver'), ['pass', 'dispute', 'reject', 'split']);
  deepEqual(values(line(), 'approver'), ['dispute']);
  deepEqual(values(line(), null), ['dispute']);
});
test('自己分：不超过还没定的，付的不超过上限；没分到的留着；再审里不能再争', () => {
  const [item] = itemsToAudit([over12]);
  const issue = (typed: Partial<typeof noParts>, over: object = {}) => splitIssue(partsOf('split', item, { ...noParts, ...typed }, 2), { ...item, ...over }, 'CNY');
  equal(issue({ pass: '5' }), undefined);
  match(issue({}) ?? '', /至少/);
  match(issue({ pass: 'x' }) ?? '', /12\.34/);
  match(issue({ pass: '10', reject: '3' }) ?? '', /超过了还没定的 12\.00/);
  match(issue({ pass: '11' }) ?? '', /最多能付 10\.00/);
  match(issue({ dispute: '1' }, { dispute: decision('DISPUTED', 0, 1200) }) ?? '', /只能定付还是不付/);
  deepEqual(partsOf('passReject', item, noParts, 2), { pass: 1000n, dispute: 0n, reject: 200n });
});
test('几段依次排进还没定的地方，一处放不下就分着放；一段一份，依据只在要写的那几段带', () => {
  const free = [{ from: 0n, to: 100n }, { from: 300n, to: 1000n }];
  deepEqual(segmentsOf(free, { pass: 750n, dispute: 0n, reject: 50n }).map(({ verdict, range }) => `${verdict} ${range.from}-${range.to}`), ['PASSED 0-100', 'PASSED 300-950', 'REJECTED 950-1000']);
  const [item] = itemsToAudit([over12]);
  const ids: string[] = [];
  const payloads = auditPayloads({ claim: 'BILL-1', version: '1' }, item, { pass: 1000n, dispute: 0n, reject: 200n }, ' 多收 ', (slot) => (ids.push(slot), `AUDIT-${ids.length}`));
  deepEqual(payloads, [
    { claim: 'BILL-1', version: '1', line: '1', verdict: 'PASSED', rangeFrom: '0', rangeTo: '1000', decision: 'AUDIT-1' },
    { claim: 'BILL-1', version: '1', line: '1', verdict: 'REJECTED', rangeFrom: '1000', rangeTo: '1200', basis: '多收', decision: 'AUDIT-2' },
  ]);
  equal(new Set(ids).size, 2);
  const again = auditPayloads({ claim: 'BILL-1', version: '1' }, { ...item, dispute: decision('DISPUTED', 0, 1200) }, { pass: 1200n, dispute: 0n, reject: 0n }, '核实了', () => 'A');
  deepEqual(again.map(({ basis, resolvesDispute }) => [basis, resolvesDispute]), [['核实了', 'DISPUTED-0']]);
  equal(auditSummary(payloads, 'CNY'), '付 1 行，10.00 CNY；拒绝 1 行，2.00 CNY');
  equal(segmentName(payloads[1], 'CNY'), '拒绝 2.00 CNY');
});
test('不付的理由照册上写好；都付的不用写，解除争议的要写', () => {
  match(whyNot(itemsToAudit([over12])[0], 'CNY'), /账单收 12\.00 CNY，按我们算的是 10\.00 CNY，多收 2\.00 CNY/);
  equal(whyNot(itemsToAudit([line({ classification: 'DUPLICATE_BILLING', basis: '在 INV-0 收过' })])[0], 'CNY'), '在 INV-0 收过');
  equal(whyNot(itemsToAudit([line()])[0], 'CNY'), '');
  const all1000 = { pass: 1000n, dispute: 0n, reject: 0n };
  deepEqual([needsWhy({}, all1000), needsWhy({}, { ...all1000, reject: 1n }), needsWhy({ dispute: decision('DISPUTED', 0, 1) }, all1000)], [false, true, true]);
});

// ── 送出与答复 ──

const content = contentOf(head, [costRow(cost(), 'CNY')], new Map([['V1', cost()]]));
test('登过的账单号当新的登就拦下来，不往下排；更正的才接着上一版', async () => {
  const taken = { outcome: 'SUPPLIER_BILL_NUMBERING', claim: 'BILL-0', takenVersions: ['1'], nextVersion: '2' };
  const sent = answers(taken);
  const refused = await entryJob(content, { fresh: 'BILL-9', again: false, held: new Map(), names: billNames }).run(runAt);
  equal(refused.done, false);
  match(refused.text, /登过了（第 1 版）/);
  equal(sent.length, 1);
  const next = answers(taken, { outcome: 'BILL_RECEIVED', auditAuthority: 'CONFIGURED' });
  const landed = await entryJob(content, { fresh: 'BILL-9', again: true, held: new Map(), names: billNames }).run(runAt);
  equal(landed.done, true);
  deepEqual([next[1].body?.claim, next[1].body?.version], ['BILL-0', '2']);
});
test('没等到答复再按一次，送的是同一份主张同一版，不再问号登没登过', async () => {
  const sent = answers({ outcome: 'SUPPLIER_BILL_NUMBERING', takenVersions: [], nextVersion: '1' }, 'lost', { outcome: 'EXISTING_RESULT' });
  const job = entryJob(content, { fresh: 'BILL-9', again: false, held: new Map(), names: billNames });
  equal((await job.run(runAt)).done, false);
  const landed = await job.run(runAt);
  deepEqual([landed.done, landed.opens], [true, billKey({ claim: 'BILL-9', claimVersion: '1' })]);
  deepEqual(sent.slice(1).map(({ body }) => [body?.claim, body?.version]), [['BILL-9', '1'], ['BILL-9', '1']]);
});
test('没登上的再按就重新排版本', async () => {
  const numbering = { outcome: 'SUPPLIER_BILL_NUMBERING', takenVersions: [], nextVersion: '1' };
  const sent = answers(numbering, { outcome: 'VERSION_CONFLICT' }, numbering, { outcome: 'BILL_RECEIVED' });
  const job = entryJob(content, { fresh: 'BILL-9', again: false, held: new Map(), names: billNames });
  equal((await job.run(runAt)).done, false);
  equal((await job.run(runAt)).done, true);
  equal(sent.length, 4);
});
test('登上了没有审核人的，照实说审不了', () => {
  match(readEntry(said('BILL_RECEIVED', { auditAuthority: 'UNCONFIGURED' }), { claim: 'B', version: '1' }, 'INV-1', billNames).text, /还没登/);
  equal(readEntry(said('EXPECTED_COST_NOT_CURRENT'), { claim: 'B', version: '1' }, 'INV-1', billNames).done, false);
});
test('审的答复：记下的算成，已经有别的结果的不再送', async () => {
  const [payload] = auditPayloads({ claim: 'B', version: '1' }, itemsToAudit([line()])[0], { pass: 1000n, dispute: 0n, reject: 0n }, '', () => 'AUDIT-1');
  const run = async (reply: object) => {
    answers(reply);
    return auditJob(payload, '第 1 行', 'CNY', String).run(runAt);
  };
  equal((await run({ outcome: 'PAYABLE_FORMED', payable: 'AUDIT-1', documentNumber: 'AP-1', amount: '1000', currency: 'CNY' })).done, true);
  equal((await run({ outcome: 'EXISTING_PAYABLE', payable: 'AUDIT-1' })).done, true);
  const gone = await run({ outcome: 'RANGE_ALREADY_DECIDED' });
  deepEqual([gone.done, 'over' in gone && gone.over], [false, true]);
  const stopped = await run({ outcome: 'EXPECTED_COST_EXCEEDED', expectedAmount: '1000', expectedPassedAmount: '1000' });
  deepEqual([stopped.done, 'over' in stopped], [false, false]);
});
test('人工成本登记与撤下的答复', () => {
  equal(readManual(said('ADJUSTMENT_REGISTERED')).done, true);
  equal(readManual(said('ALREADY_REGISTERED')).done, true);
  deepEqual(readManual(said('INPUT_NOT_ACCEPTED', { refusal: '没有这个报关批次。' })), { done: false, text: '没有这个报关批次。' });
  equal(readWithdrawal(said('ADJUSTMENT_WITHDRAWN')).done, true);
  const formed = readWithdrawal(said('PAYABLE_ALREADY_FORMED'));
  deepEqual([formed.done, 'over' in formed && formed.over], [false, true]);
});
