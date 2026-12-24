// Covers: 定谁付、对付款、扣货、放货送出去的内容，和断了接着登
import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { assignDraftOf, assignIssues, assignJobs, blankPay, decisionsFor, holdIssues, holdJob, itemKey, newId, owing, payEffect, payIssues, payJobs, releaseJob, releasesFor, runDuty, type DutyJob, type Landed } from './duty-draft';
import type { BatchEntry, HoldEntry } from './duty-book';
import type { ExternalResultBody } from './api';

const at = '2026-12-05T00:00:00Z';
const batch = (over: object = {}) => ({ key: 'U', kind: 'batch', direction: 'IMPORT', procedure: 'P1', parcels: ['X1', 'X2'], live: true, open: true, waybill: 'W', case: { roles: [{ role: '申报人', party: 'SYN-LE', authority: 'A' }] }, duties: [], holds: [], decisions: [], releases: [], taxed: [], stops: [], tasks: [], ...over }) as unknown as BatchEntry;
const result = (source: string, layer: string, over: object = {}) => ({ source, layer, scope: 'U', unattributable: false, layerConflict: false, correctionInForce: false, occurredAt: at, recordedAt: at, ...over }) as unknown as ExternalResultBody;
const pay = { ...blankPay, funds: 'F1', clear: 'yes' as const, basis: 'B' };

test('只有一笔没定的税费替人选上，申报人只有一个就带出来', () => {
  const duty = { duty: 'D1', state: 'unassigned', checks: [] };
  deepEqual(assignDraftOf(batch({ duties: [duty] }), undefined), { mode: 'pay', duty: 'D1', waived: ['D1'], obligor: 'SYN-LE', requirement: '', target: '', reason: '' });
  equal(assignDraftOf(batch({ duties: [duty, { ...duty, duty: 'D2' }] }), undefined).duty, '');
  const before = { ...duty, before: { obligor: 'O', target: 'T' } };
  deepEqual([assignDraftOf(batch({ duties: [before] }), 'D1').obligor, assignDraftOf(batch({ duties: [before] }), 'D1').target], ['O', 'T']);
});

test('不用付：海关一笔都没核的说整批；核下来的勾哪几笔送哪几笔，付清了、免过了的不在里头', () => {
  const draft = { mode: 'waive' as const, duty: 'D1', waived: [], obligor: 'O', requirement: 'R', target: 'T', reason: ' 免 ' };
  const rest = { scopeRef: 'U', obligorRef: 'O', requirementRef: 'R', targetRef: 'T' };
  const sent = (from: BatchEntry, over: object = {}) => assignJobs(from, { ...draft, ...over }).map((job) => job.content);
  deepEqual(sent(batch()), [{ kind: 'EXPLICITLY_NOT_REQUIRED', noPayBasis: '免', ...rest }]);
  deepEqual(sent(batch(), { mode: 'pay' }), [{ kind: 'ASSESSED_DUTY', dutyRef: 'D1', ...rest }]);
  deepEqual(Object.keys(assignIssues({ ...draft, reason: '' }, batch())), ['reason']);
  const many = batch({ duties: [{ duty: 'D1', state: 'unpaid', told: {}, checks: [] }, { duty: 'D2', state: 'unassigned', checks: [] }, { duty: 'D3', state: 'paid', checks: [] }, { duty: 'D4', state: 'waived', waiver: {}, checks: [] }, { duty: 'D5', state: 'unpaid', spent: true, checks: [] }] });
  deepEqual(owing(many).map((entry) => entry.duty), ['D1', 'D2']);
  deepEqual(Object.keys(assignIssues(draft, many)), ['waived']);
  deepEqual(sent(many, { waived: ['D1', 'D2'] }), ['D1', 'D2'].map((dutyRef) => ({ kind: 'EXPLICITLY_NOT_REQUIRED', noPayBasis: '免', dutyRef, ...rest })));
  // 从某一笔进来的只勾那一笔；没指着哪一笔、又不止一笔的，留给人勾。
  deepEqual([assignDraftOf(many, 'D1', true).waived, assignDraftOf(many, undefined).waived], [['D1'], []]);
});

test('付清了一下填好三项；三项互相打架的点名', () => {
  deepEqual(payIssues(pay, false), {});
  deepEqual(Object.keys(payIssues(pay, true)), ['payer']);
  deepEqual(Object.keys(payIssues({ ...pay, clear: 'no', coverage: 'COVERED', delta: 'SHORT', validity: 'VALID' }, false)), ['delta']);
  deepEqual(Object.keys(payIssues({ ...pay, clear: 'no', coverage: 'PARTIAL', delta: 'NO_DELTA', validity: 'VALID' }, false)), ['delta']);
  deepEqual(payIssues({ ...pay, clear: 'no', coverage: 'PARTIAL', delta: 'SHORT', validity: 'VALID' }, false), {});
  deepEqual(payJobs(batch(), 'D1', { ...pay, payer: 'no' }, '3', true).map((job) => job.content), [{ procedureRef: 'P1', payerRequired: false }, { dutyRef: 'D1', fundsRef: 'F1', fundsVersion: '3', scopeRef: 'U', procedureRef: 'P1', coverage: 'COVERED', delta: 'NO_DELTA', validity: 'VALID', basis: 'B' }]);
});

test('照这样登了货走不走得了：看规则收哪几种，还看别的税费', () => {
  const rule = { scope: '*', action: 'FINAL_DELIVERY', boundary: 'P1', registeredAt: at, notAPrecondition: false, acceptCoverage: ['COVERED'], acceptDelta: ['NO_DELTA'], acceptValidity: ['VALID'] };
  const taxed = { taxed: ['FINAL_DELIVERY'] };
  equal(payEffect(pay, batch(), [rule], 'D1'), null);
  equal(payEffect(pay, batch(taxed), [rule], 'D1')?.go, true);
  equal(payEffect({ ...pay, clear: 'no', coverage: 'COVERED', delta: 'EXCESS', validity: 'VALID' }, batch(taxed), [rule], 'D1')?.go, false);
  equal(payEffect(pay, batch({ stops: [{ step: 'FINAL_DELIVERY', held: false, tax: false, unset: 'procedure' }] }), [], 'D1')?.go, false);
  equal(payEffect(pay, batch({ ...taxed, duties: [{ duty: 'D1', state: 'unpaid', checks: [] }, { duty: 'D2', state: 'unassigned', checks: [] }] }), [rule], 'D1')?.go, false);
  // 别的一笔多付了、而规则不收多付的：它自己写着付清，货照样要等。
  equal(payEffect(pay, batch({ ...taxed, duties: [{ duty: 'D2', state: 'paid', told: {}, checks: [{ coverage: 'COVERED', delta: 'EXCESS', validity: 'VALID' }] }] }), [rule], 'D1')?.go, false);
});

test('能拿来扣货的决定：没被更正、没有两种说法（两份都不行）、没正拿它扣着', () => {
  const decisions = [result('K1', 'PROCESS_DECISION'), result('K2', 'DISPOSITION_DECISION'), result('K3', 'PROCESS_DECISION', { layerConflict: true, submissionVersion: 'S2', rawSemantics: '扣' }), result('K6', 'PROCESS_DECISION', { submissionVersion: 'S2', rawSemantics: '放' }), result('K4', 'PROCESS_DECISION')];
  const all = [...decisions, result('K5', 'PROCESS_DECISION', { correctsSource: 'K2', correctionInForce: true })];
  const holds = [{ open: [{ scope: 'U', step: 'FINAL_DELIVERY' }], regulatory: { decision: 'K4' } }];
  deepEqual(decisionsFor(batch({ decisions, holds }), all).map((row) => row.source), ['K1']);
});

test('整批扣和扣几件：范围不同，编号同一个', () => {
  const draft = { by: 'own' as const, batch: 'U', parcels: [], decision: '', steps: ['LOADING_DEPARTURE' as const, 'FINAL_DELIVERY' as const], source: ' 合规部 ', basis: 'B', condition: 'C' };
  const coverageOf = (parcels: string[]) => (holdJob({ ...draft, parcels }, 'HOLD-1', undefined).content as [{ coverage: unknown[]; source: string }])[0];
  deepEqual(coverageOf([]).coverage, [{ scope: 'U', action: 'LOADING_DEPARTURE', standing: 'IN_FORCE' }, { scope: 'U', action: 'FINAL_DELIVERY', standing: 'IN_FORCE' }]);
  equal(coverageOf(['X1', 'X2']).coverage.length, 4);
  equal(coverageOf([]).source, '合规部');
  deepEqual(Object.keys(holdIssues({ ...draft, by: 'customs' })), ['decision']);
  match(newId('HOLD', new Date(at)), /^HOLD-20261205-[A-Z2-9]{6}$/);
});

test('放海关扣的只认扣了以后的全部放行或另一条决定', () => {
  const hold = { key: 'customs:R', by: 'customs', id: 'R', since: at, items: [], open: [{ scope: 'U', step: 'FINAL_DELIVERY' }], regulatory: { decision: 'K1' } } as unknown as HoldEntry;
  const later = { occurredAt: '2026-12-06T00:00:00Z' };
  const releases = [result('L1', 'RELEASE_RESULT', { ...later, release: { kind: 'FULL' } }), result('L2', 'RELEASE_RESULT', { ...later, release: { kind: 'PARTIAL' } }), result('L3', 'RELEASE_RESULT', { occurredAt: '2026-12-01T00:00:00Z', release: { kind: 'FULL' } })];
  const decisions = [result('K1', 'PROCESS_DECISION'), result('K2', 'DISPOSITION_DECISION', later)];
  deepEqual(releasesFor(hold, batch({ releases, decisions }), [...releases, ...decisions]).map((row) => row.source), ['L1', 'K2']);
  deepEqual(releaseJob(hold, { kind: 'RELEASE', covers: [], result: 'L1', evidence: '', authority: '' }, 'X', undefined).content, { restrictionId: 'R', result: 'L1' });
});

test('公司扣的只放选中的那几项，责任来源照原来的字面', () => {
  const open = [{ scope: 'U', step: 'LOADING_DEPARTURE' as const }, { scope: 'U', step: 'FINAL_DELIVERY' as const }];
  const hold = { key: 'own:H', by: 'own', id: 'H', since: at, items: open, open, internal: { source: '合规部' } } as unknown as HoldEntry;
  const [body] = releaseJob(hold, { kind: 'RELEASE', covers: [itemKey(open[1])], result: '', evidence: 'E', authority: 'A' }, 'LIFT-1', undefined).content as [object];
  deepEqual(body, { restrictionId: 'H', decisionId: 'LIFT-1', kind: 'RELEASE', source: '合规部', covers: [{ scope: 'U', action: 'FINAL_DELIVERY' }], evidence: 'E', authority: 'A' });
});

const job = (content: unknown, answers: ('lost' | string)[], sent: string[]): DutyJob => ({
  content,
  send: async (pressed) => {
    sent.push(`${JSON.stringify(content)} ${pressed}`);
    const next = answers.shift()!;
    return next === 'lost' ? { kind: 'transport', message: '' } : { kind: 'outcome', status: 200, body: { outcome: next } };
  },
  said: (outcome, _reason, again) => (outcome === 'OK' ? '' : again ? '刚才登上了' : '别的内容'),
});

test('没等到答复再按：没改内容的照头一回那个时刻重交，办成的不重复办', async () => {
  const landed: Landed = new Map();
  const sent: string[] = [];
  const jobs = [job('a', ['OK'], sent), job('b', ['lost', 'OK'], sent)];
  match(await runDuty(jobs, 'T1', landed), /没有等到答复/);
  equal(await runDuty(jobs, 'T2', landed), '');
  deepEqual(sent, ['"a" T1', '"b" T1', '"b" T1']);
});

test('办到一半关了表单选「停下」，后面的不再登', async () => {
  const sent: string[] = [];
  equal(await runDuty([job('a', ['OK'], sent), job('b', ['OK'], sent)], 'T1', new Map(), () => !sent.length), '停下了');
  equal(sent.length, 1);
});

test('没等到答复以后改了内容，撞上的说清是自己刚才那一次', async () => {
  const landed: Landed = new Map();
  await runDuty([job('b', ['lost'], [])], 'T1', landed);
  equal(await runDuty([job('c', ['CONFLICT'], [])], 'T2', landed), '刚才登上了');
  // 头一回就明明白白没收的，不算交过。
  const fresh: Landed = new Map();
  equal(await runDuty([job('b', ['CONFLICT'], [])], 'T1', fresh), '别的内容');
  equal(await runDuty([job('b', ['CONFLICT'], [])], 'T2', fresh), '别的内容');
});
