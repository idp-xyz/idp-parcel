import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiResult } from '../catalogue-api';
import { emptyRefdataNames, setCurrentRefdataNames } from '../refdata-names';
import type { ExternalFundsFactRecord } from './api';
import type { DocEntry, DocKind, MoneyEntry } from './funds-book';
import { aimsOf, applyJobs, docsFor, momentIssue, reasons, restWords, runFunds, splitOf, wholeText, type ApplyDraft, type FundsJob, type SentBook } from './funds-draft';

const names = { ...emptyRefdataNames, currencyScales: new Map([['CNY', 2], ['USD', 2]]) };
setCurrentRefdataNames(names);
const fact = (more: Partial<ExternalFundsFactRecord> = {}) => ({ fact: 'F', version: 'v1', kind: 'RECEIPT_CONFIRMED', source: 'SYN', currency: 'CNY', amount: '1000', unappliedAmount: '1000', customerScopes: 0, mappings: [], applications: [], occurredAt: '2026-05-01T00:00:00Z', ...more }) as unknown as ExternalFundsFactRecord;
const money = (left: bigint, more: Partial<MoneyEntry> = {}, of: Partial<ExternalFundsFactRecord> = {}): MoneyEntry => ({ key: 'money|F', fact: fact(of), party: 'SYN-CUS-1', account: '', left, settled: false, duty: false, lines: [], ...more });
const doc = (kind: DocKind, ref: string, left: bigint, more: Partial<DocEntry> = {}): DocEntry => ({ key: `doc|${kind}|${ref}`, kind, ref, title: ref, note: '', party: 'SYN-CUS-1', entity: 'SYN-LE', account: 'SYN-AC-1', currency: 'CNY', total: left, done: 0n, left, at: '2026-05-01T00:00:00Z', ...more });
const at = (docs: DocEntry[]) => new Map(docs.map((each) => [each.key, each]));
const picks = (...docs: DocEntry[]) => docs.map((each) => ({ key: each.key, typed: wholeText(fact(), each, names) }));
const values = (split: ReturnType<typeof splitOf>) => split.shares.map((share) => [share.doc.ref, share.minor, share.back]);

// Covers: 金额只认人填的，没填的点名、不替人分；退给客户的单先加回来；多过单、多过钱的都说。
test('勾上的单各核多少', () => {
  const [a, b, back] = [doc('STATEMENT', 'A', 700n), doc('STATEMENT', 'B', 600n), doc('STATEMENT', 'R', -200n)];
  const docs = at([a, b, back]);
  const split = (left: bigint, ...rows: [DocEntry, string][]) => splitOf(money(left), rows.map(([{ key }, typed]) => ({ key, typed })), docs, names);
  const blank = split(1000n, [a, '7.00'], [b, '']);
  deepEqual([values(blank), blank.shares.map((share) => !!share.issue), blank.issue], [[['A', 700n, false], ['B', null, false]], [false, true], '']);
  const whole = split(1000n, [a, '7'], [back, '2'], [b, '5']);
  deepEqual([values(whole), whole.used, whole.left, whole.issue], [[['A', 700n, false], ['R', 200n, true], ['B', 500n, false]], 1000n, 0n, '']);
  equal(split(1000n, [a, '8']).shares[0].issue, '最多 7.00 CNY');
  ok(split(1000n, [a, '1.234']).shares[0].issue);
  equal(split(500n, [a, '6']).issue, '超出这笔钱还没核的 5.00 CNY');
  ok(split(500n, [back, '2']).issue.startsWith('光是退给客户的单核不了'));
  equal(split(500n).issue, '勾上要核的单');
  deepEqual([wholeText(fact(), a, names), wholeText(fact(), back, names)], ['7.00', '2.00']);
});

// Covers: 勾上以后别人核清了的那一张点名去掉，填的数对也不放过去；没变的不受牵连。
test('勾上以后别人核清了', () => {
  const [a, b] = [doc('STATEMENT', 'A', 700n), doc('STATEMENT', 'B', 100n)];
  const split = splitOf(money(1000n), picks(a, b), at([a, b]), names, new Set([a.key]));
  deepEqual(split.shares.map((share) => share.issue), ['这一张刚结清或者作废了，去掉它的勾', '']);
});

// Covers: 从付款里扣下的追偿款要连同同一家、同一公司主体的应付一起核；扣下的先加回来。
test('付款里扣下追偿款', () => {
  const pay = doc('PAYABLE', 'P', 1000n, { party: 'SYN-SUP' });
  const claim = doc('RECOVERY_ACKNOWLEDGEMENT', 'C', 300n, { party: 'SYN-SUP' });
  const paid = money(700n, { party: 'SYN-SUP' }, { kind: 'PAYMENT_CONFIRMED' });
  const split = splitOf(paid, picks(pay, claim), at([pay, claim]), names);
  deepEqual([values(split), split.used, split.issue], [[['P', 1000n, false], ['C', 300n, true]], 700n, '']);
  ok(splitOf(paid, picks(claim), at([pay, claim]), names).issue.includes('要连同'));
  const other = { ...pay, entity: 'SYN-LE-2' };
  ok(splitOf(paid, picks(other, claim), at([other, claim]), names).issue.includes('同一公司主体'));
});

// Covers: 同一账户的在前、同一家的其次、别家的另放；币种不同、核不到的不列；供应商退回来的只列付过的。
test('能核的单怎么排', () => {
  const docs = [doc('STATEMENT', 'A', 1n, { account: 'SYN-AC-2' }), doc('STATEMENT', 'B', 1n, { at: '2026-06-01T00:00:00Z' }), doc('STATEMENT', 'C', 1n), doc('STATEMENT', 'D', 1n, { party: 'SYN-CUS-2' }), doc('STATEMENT', 'E', 1n, { currency: 'USD' }), doc('PAYABLE', 'P', 1n, { done: 5n })];
  const { near, far } = docsFor(money(10n, { account: 'SYN-AC-1' }), docs);
  deepEqual([near.map((each) => each.ref), far.map((each) => each.ref)], [['C', 'B', 'A'], ['D']]);
  deepEqual(docsFor(money(10n, { party: '' }, { kind: 'FUNDS_RETURNED' }), docs).far.map((each) => each.ref), ['P']);
});

// Covers: 已记在客户账上的不再问；认过的不能再整笔当代收货款；付款没成的哪里都不去。
test('钱能去哪儿', () => {
  const mapped = [{ mapping: 'm', targetKind: 'ACCOUNT', target: 'x', basis: '', mappedAt: '' }];
  deepEqual(aimsOf(money(1n)), ['docs', 'account', 'principal']);
  deepEqual(aimsOf(money(1n, {}, { mappings: mapped, customerScopes: 1 })), ['docs']);
  deepEqual(aimsOf(money(1n, {}, { kind: 'FUNDS_RETURNED' })), ['account', 'docs']);
  deepEqual(aimsOf(money(1n, {}, { kind: 'PAYMENT_FAILED' })), []);
  // 退款已经从账户上扣了、核到的单作废了还没撤：都不在这张表单上办。
  deepEqual(aimsOf(money(1n, {}, { kind: 'FUNDS_RETURNED', mappings: mapped, customerScopes: 2 })), []);
  deepEqual(aimsOf(money(1n, {}, { voidedStatements: ['S1'] })), []);
});

// Covers: 金额对得上不算凭据，不列进可点的几句；剩下的钱算谁的照实说。
test('依据与剩下的钱', () => {
  const [a, b] = [doc('STATEMENT', 'A', 1000n), doc('STATEMENT', 'B', 1000n, { party: 'SYN-CUS-2', account: 'SYN-AC-2' })];
  equal(reasons(fact()).some((text) => text.includes('金额')), false);
  const rest = (left: bigint, ...docs: DocEntry[]) => restWords(money(left), splitOf(money(left), picks(...docs), at(docs), names));
  equal(rest(1000n, a), null);
  deepEqual(rest(1500n, a), { text: '还剩 5.00 CNY，记在 SYN-AC-1 账上，以后的对账单能抵', warn: false });
  equal(rest(2500n, a, b)?.warn, true);
});

const draft: ApplyDraft = { aim: 'docs', picks: [], account: '', basis: '回单附言' };
const ids = () => { const held = new Map<string, string>(); return (slot: string) => held.get(slot) ?? (held.set(slot, `ID-${held.size + 1}`), held.get(slot)!); };
// Covers: 认过的不重复认；没认过的先认再核，编号用同一个。
test('要交哪几步', () => {
  const [a, b] = [doc('STATEMENT', 'A', 700n), doc('STATEMENT', 'B', -100n)];
  const known = money(1000n, {}, { mappings: [{ mapping: 'm-A', targetKind: 'STATEMENT', target: 'A', basis: '', mappedAt: '' }] });
  const jobs = applyJobs(known, draft, splitOf(known, picks(a, b), at([a, b]), names), ids());
  deepEqual(jobs.map((job) => job.slot), ['map F STATEMENT B', 'apply F']);
  deepEqual(jobs[1].content.allocations, [{ mappingRef: 'm-A', targetKind: 'STATEMENT', targetRef: 'A', direction: 'DEBIT', amountMinor: 700 }, { mappingRef: 'ID-1', targetKind: 'STATEMENT', targetRef: 'B', direction: 'CREDIT', amountMinor: 100 }]);
});

type Body = { outcome: string; cause?: string };
const job = (slot: string, value: string, frozen = false): FundsJob => ({ slot, path: slot, timed: 'at', content: { value }, done: ['OK', 'SAME'], frozen });
const run = async (jobs: FundsJob[], sent: SentBook, answers: ApiResult<Body>[], now = 'T1') => {
  const seen: Record<string, unknown>[] = [];
  const result = await runFunds<Body>(jobs, { now }, sent, async (_, payload) => (seen.push(payload), answers.shift()!), (code) => code);
  return { ...result, seen };
};
const done = (outcome: string): ApiResult<Body> => ({ kind: 'outcome', status: 201, body: { outcome } });
const lost: ApiResult<Body> = { kind: 'transport', message: 'x' };
// Covers: 没等到答复的照原来那一刻再交、办过的不重复；改了内容又撞上，说办成的是上一次；被拒的下次照新的交。
test('断了再接着办', async () => {
  const sent: SentBook = new Map();
  const first = await run([job('map', 'a', true), job('apply', 'a')], sent, [done('OK'), lost]);
  ok(first.issue.startsWith('没有等到答复'));
  deepEqual((await run([job('map', 'a', true), job('apply', 'a')], sent, [done('SAME')], 'T2')).seen, [{ value: 'a', at: 'T1' }]);
  const again: SentBook = new Map();
  await run([job('apply', 'a')], again, [lost]);
  const changed = await run([job('apply', 'b')], again, [done('APPLICATION_CONFLICT')], 'T2');
  deepEqual([changed.issue, changed.earlier], ['', true]);
  const fresh: SentBook = new Map();
  ok((await run([job('apply', 'a')], fresh, [done('APPLICATION_IMBALANCE')])).issue.includes('剩的不够这么多'));
  deepEqual((await run([job('apply', 'a')], fresh, [done('OK')], 'T2')).seen, [{ value: 'a', at: 'T2' }]);
});

// Covers: 同一张单换一笔钱核是另一步、另一个编号：拿头一笔的步骤去顶，第二笔就永远办不成。
test('换一笔钱核同一张单', () => {
  const a = doc('STATEMENT', 'A', 700n);
  const idOf = ids();
  const jobs = [fact({ fact: 'F1' }), fact({ fact: 'F2' })].flatMap((each) => applyJobs({ ...money(1000n), fact: each }, draft, splitOf(money(1000n), picks(a), at([a]), names), idOf));
  equal(new Set(jobs.map((each) => each.slot)).size, 4);
  equal(new Set(jobs.map((each) => each.content.mappingRef ?? each.content.applicationRef)).size, 4);
});

// Covers: 没等到答复又改了内容的，先看册上那一份办成没有：办成了就不再交新的；没办成才交新的；读不到一步都不交；前面认下的那一步办成了要说。
test('没等到答复又改了内容', async () => {
  const again = async (there: boolean | null, before: FundsJob[], answers: ApiResult<Body>[], next: FundsJob[]) => {
    const sent: SentBook = new Map();
    await run(before, sent, [...answers]);
    const asked: unknown[] = [];
    const seen: string[] = [];
    const press = () => runFunds<Body>(next, { now: 'T2' }, sent, async (path) => (seen.push(path), done('OK')), (code) => code, undefined, async (payload) => (asked.push(payload.value), there));
    return { result: await press(), asked, seen, press };
  };
  const inPlace = await again(true, [job('fact', 'a')], [lost], [job('fact', 'b')]);
  deepEqual([inPlace.result.earlier, inPlace.asked, inPlace.seen], [true, ['a'], []]);
  const absent = await again(false, [job('apply F1', 'a')], [lost], [job('apply F2', 'b')]);
  deepEqual([absent.result, absent.seen], [{ issue: '', last: { outcome: 'OK' } }, ['apply F2']]);
  const unknown = await again(null, [job('fact', 'a')], [lost], [job('fact', 'b')]);
  deepEqual([unknown.result.held, unknown.seen], [true, []]);
  const midway = await again(true, [{ ...job('map A', 'a', true), fixed: '已经认到对账单 A' }, job('apply', 'a')], [lost], [job('map B', 'b', true), job('apply', 'b')]);
  ok(midway.result.issue.includes('已经认到对账单 A'));
  deepEqual(midway.seen, []);
  equal((await midway.press()).issue, '');
  deepEqual([midway.asked, midway.seen], [['a'], ['map B', 'apply']]);
});

// Covers: 办到一半关了表单选「停下」，后面的几步不再交。
test('停下就真的停下', async () => {
  let open = true;
  const seen: string[] = [];
  const result = await runFunds<Body>([job('map', 'a', true), job('apply', 'a')], { now: 'T1' }, new Map(), async (path) => (seen.push(path), (open = false), done('OK')), (code) => code, () => open);
  deepEqual([seen, result.issue], [['map'], '停下了']);
});

// Covers: 时间没选、还没到、早于钱到的那一刻。
test('选的时间', () => {
  const now = Date.parse('2026-05-10T00:00:00Z');
  const issue = (value: string | null) => momentIssue('at', value, '2026-05-05T08:00:30Z', now, { early: '太早' });
  deepEqual([momentIssue('now', null, '', now, { early: '' }), issue(null), issue('2026-05-11T00:00:00Z'), issue('2026-05-05T07:00:00Z'), issue('2026-05-05T08:00:00Z')], ['', '选一个时间', '还没到这个时间', '太早', '']);
});
