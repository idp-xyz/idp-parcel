import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { May } from '../exceptions/exception-acts';
import { emptyRefdataNames, setCurrentRefdataNames, type RefdataNames } from '../refdata-names';
import type { CustomerChargeAdjustment, CustomerChargeRecord } from '../settlement/api';
import { chargeAdjustmentDecision, chargeAlso, chargeConfirmationDecision, chargeTurn, type Hands } from './charges-acts';
import { chargePlaceHash, chargePlaceOf, chargeProgressCodes, chargesHash, chargeTasks, costStandings, progressOfTask } from './charges-address';
import { loadCharges, loadCost, loadRepricings } from './charges-books';
import { adjustmentJob, confirmJobs, readAdjustment, readConfirmation, type AdjustmentPayload } from './charges-run';
import { adjustmentAmount, adjustmentWhy, amountIssue, amountNote, correctedBy, costNote, costPill, endingOf, netAfter, netOf, originText, parcelsOf, progressNote, progressOptions, progressPill, taskWords } from './charges-words';

// 本文件钉客户费用页的纯逻辑：地址、轮到谁、怎么说、送出去什么与答回来怎么认。合成数据只记 `S`。

const everything: Hands = { may: () => true, registers: true };
const nothing: Hands = { may: () => false, registers: false };
const holds = (...decisions: string[]): May => (decision) => decisions.includes(decision);
const at = '2026-12-03T00:00:00Z';
const scales = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2], ['USD', 2]]) } as RefdataNames;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setCurrentRefdataNames(emptyRefdataNames);
});
function answers(...replies: (object | 'lost')[]) {
  const sent: { path: string; body: Record<string, unknown> | undefined }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ path: String(input).replace(/^.*?(?=\/[a-z-]+(\?|$))/, ''), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const reply = replies[Math.min(sent.length, replies.length) - 1];
    return reply === 'lost' ? new Response(JSON.stringify({ error: { code: 'NO_ANSWER_FORMED' } }), { status: 503 }) : new Response(JSON.stringify(reply), { status: 200 });
  }) as typeof fetch;
  return sent;
}
const said = (outcome: string, more: object = {}) => ({ kind: 'outcome', status: 200, body: { outcome, ...more } }) as const;

const adjustment = (over: Partial<CustomerChargeAdjustment> = {}): CustomerChargeAdjustment => ({ adjustment: 'SYN-ADJ-1', kind: 'COMMERCIAL_CONCESSION', direction: 'CREDIT', settlementAmount: '400', ...over }) as CustomerChargeAdjustment;
const charge = (over: Partial<CustomerChargeRecord> = {}): CustomerChargeRecord =>
  ({ charge: 'SYN-CC-1', feeItem: 'SYN-FEE', evaluation: 'SYN-EV-1', stage: 'CONFIRMED', originalCurrency: 'CNY', originalAmount: '9600', settlementCurrency: 'CNY', settlementAmount: '9600', formedAt: '2026-12-01T00:00:00Z', adjustments: [], confirmationBases: [], ...over }) as CustomerChargeRecord;
const basis = (basisKind: string) => ({ basisKind, basis: 'SYN-B', recordedAt: '2026-12-02T00:00:00Z' }) as CustomerChargeRecord['confirmationBases'][number];

// ── 地址 ──

test('看哪里写进地址再读回是同一处；检索词留着，点开的那一笔不留', () => {
  for (const only of ['', ...chargeProgressCodes]) deepEqual(chargePlaceOf(chargesHash({ only })), { show: 'charges', task: '', only });
  for (const only of ['', ...costStandings]) deepEqual(chargePlaceOf(chargesHash({ show: 'costs', only })), { show: 'costs', task: '', only });
  for (const task of chargeTasks) deepEqual(chargePlaceOf(chargesHash({ task })), { show: 'charges', task, only: '' });
  equal(chargePlaceHash('#/charges-billing?q=SYN&open=X&task=rate', { show: 'costs', task: '', only: '' }), '#/charges-billing?q=SYN&show=costs');
  equal(chargesHash({ open: 'SYN-CC-1' }), '#/charges-billing?open=SYN-CC-1');
});
test('认不得的写法当没点名；一种看法的词落不到另一种上', () => {
  deepEqual(chargePlaceOf('#/charges-billing?show=nope&task=nope&only=nope'), { show: 'charges', task: '', only: '' });
  deepEqual(chargePlaceOf('#/charges-billing?show=costs&only=READY'), { show: 'costs', task: '', only: '' });
  deepEqual(chargePlaceOf('#/charges-billing?only=old'), { show: 'charges', task: '', only: '' });
});

// ── 轮到谁 ──

test('三队各有一枚键，别的没有要办的；没有授予的说等谁', () => {
  const turn = (progress: string | undefined, hands: Hands) => {
    const next = chargeTurn({ progress } as CustomerChargeRecord, hands);
    return next && 'act' in next ? next.act : next && 'waits' in next ? 'waits' : null;
  };
  deepEqual(chargeTasks.map((task) => turn(progressOfTask[task], everything)), ['confirm', 'rate', 'condition']);
  for (const task of chargeTasks) equal(turn(progressOfTask[task], nothing), 'waits', task);
  for (const progress of ['AWAITING_BASIS', 'UNBILLED', 'BILLED', 'SUPERSEDED', undefined]) equal(turn(progress, everything), null, String(progress));
  // 会确认费用的不一定登得了费用项目，反过来也一样。
  equal(turn('RATE_MISSING', { may: holds(chargeConfirmationDecision), registers: false }), 'waits');
  equal(turn('READY', { may: holds(), registers: true }), 'waits');
});
test('确认过的才调整得了', () => {
  equal(chargeAlso(charge(), { may: holds(chargeAdjustmentDecision), registers: false }).length, 1);
  equal(chargeAlso(charge(), nothing).length, 0);
  equal(chargeAlso(charge({ stage: 'ESTIMATED' }), everything).length, 0);
});

// ── 怎么说 ──

test('走到哪了的每一步都有中文词与旁边那一句；读口没给的照阶段说', () => {
  deepEqual(progressOptions.map(({ value }) => value), [...chargeProgressCodes]);
  for (const { label } of progressOptions) ok(!/[A-Z]/.test(label), label);
  for (const task of chargeTasks) ok(taskWords[task].text && taskWords[task].none);
  const note = (over: Partial<CustomerChargeRecord>) => progressNote(charge(over));
  equal(note({ progress: 'READY', requiredBasisKind: 'EFFECTIVE_DELIVERY_FINALIZED' }), '签收了，系统没确认上');
  match(note({ progress: 'READY', requiredBasisKind: 'EFFECTIVE_DELIVERY_FINALIZED', confirmationBases: [basis('PARCEL_LOST')] }), /收费比例登好了$/);
  equal(note({ progress: 'READY', requiredBasisKind: 'WAREHOUSE_WORK_OCCURRED', confirmationBases: [basis('WAREHOUSE_WORK_OCCURRED'), basis('RETURN_COMPLETED')] }), '仓内作业做完了，系统没确认上', '不等签收的不说比例');
  equal(note({ progress: 'READY' }), '要等的事到了，系统没确认上');
  equal(note({ progress: 'AWAITING_BASIS', requiredBasisKind: 'EFFECTIVE_DELIVERY_FINALIZED' }), '签收以后自动确认');
  equal(note({ progress: 'BILLED', billedOn: 'SYN-STMT-1' }), 'SYN-STMT-1');
  match(note({ progress: 'SUPERSEDED', supersededBy: 'SYN-CC-2' }), /以新的为准/);
  match(note({ progress: 'SUPERSEDED' }), /不用收/);
  ok(!/[A-Z]/.test(progressPill({ progress: undefined, stage: 'CONFIRMED' } as CustomerChargeRecord).label));
});
test('签收不算没签收就结束；退回、灭失这几种才算', () => {
  equal(endingOf({ confirmationBases: [basis('EFFECTIVE_DELIVERY_FINALIZED')] }), undefined);
  equal(endingOf({ confirmationBases: [basis('EFFECTIVE_DELIVERY_FINALIZED'), basis('RETURN_COMPLETED')] }), 'RETURN_COMPLETED');
});
test('哪几件货：计价请求指名的在前，没有的从来源事实里认；都认不出的说从哪算的', () => {
  deepEqual(parcelsOf(charge({ parcels: ['DPCL-SYN-1', 'DPCL-SYN-2'], sourceFact: 'network-intake/DPCL-SYN-1/NODE_INTAKE/V' })), ['DPCL-SYN-1', 'DPCL-SYN-2']);
  deepEqual(parcelsOf(charge({ sourceFact: 'network-intake/DPCL-SYN9/NODE_INTAKE/V' })), ['DPCL-SYN9']);
  deepEqual(parcelsOf(charge()), []);
  equal(originText(charge()), '不按件收');
});
test('调整后收多少：加收往上加、减收往下减；同币种不提原币', () => {
  setCurrentRefdataNames(scales);
  const row = charge({ adjustments: [adjustment(), adjustment({ direction: 'DEBIT', settlementAmount: '150' })] });
  equal(netOf(row), 9350n);
  equal(amountNote(charge()), '');
  match(amountNote(row), /^调整后 .*93\.50/);
  match(amountNote(charge({ originalCurrency: 'USD', originalAmount: '1300' })), /^原币 .*13\.00/);
  match(adjustmentAmount(adjustment(), 'CNY'), /^减收 .*4\.00/);
});
test('打过折的再纠错：比例打在新的原价上，和系统随后重算的一个数', () => {
  const halved = (bps: number | undefined, credited: string) => charge({ settlementAmount: '10000', adjustments: [adjustment({ kind: 'FINAL_OUTCOME_RATE', finalOutcomeRateBps: bps, settlementAmount: credited })] });
  equal(netAfter(halved(5000, '5000'), 'PRICING_CORRECTION', -2000n), 4000n);
  equal(netAfter(halved(5000, '5000'), 'PRICING_CORRECTION', 2000n), 6000n);
  equal(netAfter(halved(0, '10000'), 'PRICING_CORRECTION', 2000n), 0n);
  equal(netAfter(halved(3333, '6667'), 'PRICING_CORRECTION', 1n), 3333n, '四舍五入');
  equal(netAfter(halved(undefined, '5000'), 'PRICING_CORRECTION', 2000n), null, '比例没读到就不报数');
  // 让利不随比例缩放，也不改已经打过的折。
  const row = halved(5000, '5000');
  equal(netAfter({ ...row, adjustments: [...row.adjustments, adjustment({ settlementAmount: '1000' })] }, 'PRICING_CORRECTION', 2000n), 5000n);
  equal(netAfter(row, 'COMMERCIAL_CONCESSION', -1000n), 4000n);
  equal(netAfter(charge(), 'PRICING_CORRECTION', -600n), 9000n);
});
test('照哪几次重新计价调过差额：同一次的几笔合在一处，没引计价的不算', () => {
  setCurrentRefdataNames(scales);
  const row = charge({ adjustments: [adjustment({ evaluation: '' }), adjustment({ kind: 'PRICING_CORRECTION', evaluation: 'SYN-EV-2' }), adjustment({ kind: 'PRICING_CORRECTION', evaluation: 'SYN-EV-2', direction: 'DEBIT', settlementAmount: '100' })] });
  deepEqual([...correctedBy(row).keys()], ['SYN-EV-2']);
  match(correctedBy(row).get('SYN-EV-2') ?? '', /^减收 .*4\.00.*、加收 .*1\.00/);
  equal(correctedBy(charge()).size, 0);
});
test('金额没填对时的例子照币种的小数位写', () => {
  setCurrentRefdataNames({ ...scales, currencyScales: new Map([['CNY', 2], ['JPY', 0], ['KWD', 3]]) } as RefdataNames);
  match(amountIssue('CNY'), /例如 12\.50$/);
  match(amountIssue('KWD'), /例如 12\.500$/);
  match(amountIssue('JPY'), /JPY 没有小数$/);
});
test('为什么调整：让利带凭据，照结局计收的说按几成', () => {
  equal(adjustmentWhy(adjustment({ authorization: 'SYN-AUTH-1' })), '给客户让利，凭 SYN-AUTH-1');
  equal(adjustmentWhy(adjustment({ kind: 'FINAL_OUTCOME_RATE', finalOutcomeRateBps: 5000 })), '照货的结局，按原费用收 50%');
  equal(adjustmentWhy(adjustment({ kind: 'FINAL_OUTCOME_RATE', finalOutcomeRateBps: 0 })), '照货的结局，不收');
  equal(adjustmentWhy(adjustment({ kind: 'FINAL_OUTCOME_RATE' })), '照货的结局计收');
});
test('预期成本：作废的先说作废，改过的说为什么改', () => {
  equal(costPill({ withdrawn: true, priorVersion: 'V1' }).label, '不成立了');
  equal(costPill({ priorVersion: 'V1' }).label, '改过的');
  equal(costPill({}).label, '头一版');
  equal(costPill({ replacedBy: 'V2' }).label, '后来改过');
  equal(costPill({ withdrawn: true, priorVersion: 'V1', replacedBy: 'V3' }).label, '后来改过');
  for (const correctionReason of ['OCCURRENCE_SUPERSEDED', 'OCCURRENCE_INVALIDATED', 'MEASUREMENT_CHANGED']) ok(!/[A-Z]/.test(costNote({ correctionReason })), correctionReason);
  equal(costNote({}), '');
  match(costNote({ withdrawn: true }), /作废/);
});

// ── 取数 ──

test('点了名的几笔五十笔一批，照点的先后交回，找不到的不算；有一批没答出来就整份算没读到', async () => {
  const ids = Array.from({ length: 60 }, (_, i) => `SYN-CC-${i}`);
  const sent = answers({ page: {}, charges: [charge({ charge: 'SYN-CC-3' }), charge({ charge: 'SYN-CC-1' })] }, { page: {}, charges: [charge({ charge: 'SYN-CC-55' })] });
  const answer = await loadCharges(ids);
  equal(sent.length, 2);
  deepEqual(sent.map(({ path }) => new URLSearchParams(path.split('?')[1]).getAll('charge').length), [50, 10]);
  deepEqual(answer.kind === 'outcome' && answer.body.map((row) => row.charge), ['SYN-CC-1', 'SYN-CC-3', 'SYN-CC-55']);
  answers({ page: {}, charges: [] }, 'lost');
  ok((await loadCharges(ids)).kind !== 'outcome');
});
test('一版预期成本连同同一件事、同一费用项目的各版；没有这一版的答空', async () => {
  const cost = { version: 'SYN-V2', occurrence: 'SYN-OCC-1', feeItem: 'SYN-FEE' };
  const sent = answers({ page: {}, costs: [cost] }, { page: {}, costs: [cost, { ...cost, version: 'SYN-V1' }, { ...cost, version: 'SYN-V9', occurrence: 'SYN-OCC-10' }] });
  const answer = await loadCost('SYN-V2');
  deepEqual(answer.kind === 'outcome' && answer.body?.versions.map(({ version }) => version), ['SYN-V2', 'SYN-V1']);
  match(sent[1].path, /feeItem=SYN-FEE/);
  answers({ page: {}, costs: [] });
  const gone = await loadCost('SYN-V2');
  equal(gone.kind === 'outcome' && gone.body, null);
});
test('重新计价只列卖价那一侧、这笔费用算出来以后的；自己依的那一次不列；说不出是哪件货的不去问', async () => {
  const sent = answers({ page: {}, evaluations: [{ evaluationId: 'SYN-EV-2', recordedAt: '2026-12-02T00:00:00Z' }, { evaluationId: 'SYN-EV-1', recordedAt: '2026-12-02T00:00:00Z' }, { evaluationId: 'SYN-EV-0', recordedAt: '2026-11-30T00:00:00Z' }] });
  const answer = await loadRepricings(charge(), ['DPCL-SYN-1']);
  deepEqual(answer.kind === 'outcome' && answer.body.map(({ evaluationId }) => evaluationId), ['SYN-EV-2']);
  match(sent[0].path, /direction=SELL/);
  await loadRepricings(charge(), []);
  equal(sent.length, 1);
});

// ── 送出去的与答回来的 ──

test('确认只送费用标识；几笔各送各的', async () => {
  const sent = answers({ outcome: 'CHARGE_CONFIRMED' });
  const jobs = confirmJobs([{ charge: 'SYN-CC-1', name: '甲' }, { charge: 'SYN-CC-2', name: '乙' }]);
  for (const job of jobs) equal((await job.run(at)).done, true);
  deepEqual(sent, [
    { path: '/settlement-charge-confirmations', body: { charge: 'SYN-CC-1' } },
    { path: '/settlement-charge-confirmations', body: { charge: 'SYN-CC-2' } },
  ]);
});
test('确认的每一种答复都说得清：确认过的算办成，没登全的指去哪里登，读不全的说再按一次', () => {
  equal(readConfirmation(said('ALREADY_CONFIRMED')).done, true);
  for (const outcome of ['CHARGE_SUPERSEDED', 'CONDITION_NOT_MET', 'SOURCE_NOT_ACCEPTED', 'SETTLEMENT_MOMENT_UNCONFIGURED', 'SETTLEMENT_MOMENT_NOT_ACCEPTED']) {
    const reading = readConfirmation(said(outcome));
    equal(reading.done, false, outcome);
    ok(!/[A-Z]{3}/.test(reading.text), reading.text);
  }
  match(readConfirmation(said('CONFIRM_UNDECIDED', { undecidedReason: 'CONDITION_UNCONFIGURED' })).text, /费用项目/);
  match(readConfirmation(said('CONFIRM_UNDECIDED', { undecidedReason: 'CHARGE_UNAVAILABLE' })).text, /再按一次/);
});
test('调整照填的送；没等到答复再按一次还是同一个标识', async () => {
  const payload: AdjustmentPayload = { adjustment: 'ADJ-SYN', charge: 'SYN-CC-1', kind: 'COMMERCIAL_CONCESSION', direction: 'CREDIT', authorization: 'SYN-AUTH-1', originalCurrency: 'CNY', originalMinor: '400', settlementCurrency: 'CNY', settlementMinor: '400' };
  const sent = answers('lost', { outcome: 'ALREADY_RECORDED' });
  const job = adjustmentJob(payload);
  equal((await job.run(at)).done, false);
  equal((await job.run(at)).done, true);
  deepEqual(sent.map(({ body }) => body), [payload, payload]);
  equal(sent[0].path, '/settlement-charge-adjustments');
});
test('调整没登上的各说各的，不露英文词', () => {
  for (const outcome of ['ADJUSTMENT_CONFLICT', 'ADJUSTMENT_EXCEEDS_CHARGE', 'CHARGE_NOT_CONFIRMED', 'SOURCE_NOT_ACCEPTED']) {
    const reading = readAdjustment(said(outcome));
    equal(reading.done, false, outcome);
    ok(!/[A-Z]{3}/.test(reading.text), reading.text);
  }
});
