import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { ParcelRouteStanding } from './api';
import { blockersText, customersNamed, leftWhy, planGone, registerKeyword, reviewText, routeStep, standingConditions, standingNote, standingPill, whyOut, type RouteNames } from './route-standing';

const names: RouteNames = { place: (code) => (code === 'SYN-NODE-LAX' ? '洛杉矶枢纽' : code), line: (reference) => reference };
const row = (over: Partial<ParcelRouteStanding>): ParcelRouteStanding => ({
  customerAccountId: 'SYN-ACC',
  shipmentRequestId: 'SHR-SYN-1',
  acceptanceBaseline: 'SYN-BASE',
  declaredParcelId: 'DPCL-SYN-1',
  servicePurpose: 'NETWORK_SERVICE',
  standing: 'PLAN_IN_FORCE',
  judgedAt: '2026-12-01T00:00:00Z',
  waitingSince: '2026-12-01T00:00:00Z',
  ...over,
});
const plan = { version: 'V', source: 'INITIAL_ROUTE', routeStrategy: 'SYN-RS@1', effectiveFrom: '2026-12-01T00:00:00Z', rerouted: false, applicability: 'CURRENTLY_EFFECTIVE', legs: [] };

// Covers: 六格各有词；下面一行小字说的是为什么停在这里。
test('现在怎样与为什么', () => {
  equal(standingPill({ standing: 'CHOICE_PENDING' }).label, '等人定走哪条');
  equal(standingPill({ standing: 'SYN-NEW' }).label, 'SYN-NEW');
  equal(standingNote(row({ standing: 'CHOICE_PENDING', notFormed: { reason: 'CANDIDATES_TIED', tiedCandidates: ['A@1', 'B@1'] } }), names), '2 条一样便宜');
  equal(standingNote(row({ standing: 'NOT_FORMED', notFormed: { reason: 'CANDIDATE_COSTS_PENDING' } }), names), '成本算不出');
  equal(standingNote(row({ standing: 'REROUTE_PENDING', plan: { ...plan, leftBasis: 'PLAN_ORIGIN_MISMATCH/SYN-NODE-LAX' } }), names), '货到了 洛杉矶枢纽，不在原来那条路上');
  equal(standingNote(row({ standing: 'NO_CURRENT_ROUTE', candidates: [{ id: 'A@1', outcome: 'ELIMINATED', reason: 'X' }] }), names), '比了 1 条，都走不了');
  equal(standingNote(row({ standing: 'NO_CURRENT_ROUTE' }), names), '没有一条线路可比');
  equal(standingNote(row({ plan }), names), '');
  equal(standingNote(row({ plan: { ...plan, source: 'AUTHORIZED_REROUTE', rerouted: true }, recheck: { reason: 'FREEZE_FORM_UNCONFIGURED', triggerOccurredAt: '', settledAt: '' } }), names), '中途改过路 · 上次复核没判成');
  // 头一次没有路、复核才定出来的那条，不是改过路。
  equal(standingNote(row({ plan: { ...plan, source: 'REASSESSMENT' } }), names), '');
  // 没有路可走的照最近一次复核说：头一次都走不了，后来可能是几条分不出高低。
  const nowhere = (candidateState: string, over: Partial<ParcelRouteStanding> = {}) => standingNote(row({ standing: 'NO_CURRENT_ROUTE', candidates: [{ id: 'A@1', outcome: 'ELIMINATED', reason: 'X' }], review: { candidateState, reviewedAt: '' }, ...over }), names);
  match(nowhere('CANDIDATE_REVIEW_UNDECIDED'), /没比出该走哪条/);
  match(nowhere('NO_QUALIFIED_CANDIDATES'), /还是都走不了/);
  equal(nowhere('CANDIDATE_REVIEW_UNDECIDED', { plan: { ...plan, leftBasis: 'SYN-CLOSURE-7' } }), 'SYN-CLOSURE-7 · 没比出该换哪条');
  match(reviewText('CANDIDATE_REVIEW_UNDECIDED'), /缺成本价/);
  // 一直没有路、复核比出几条一样便宜的：没有原来那条可改，说成头一次定。
  deepEqual([standingPill({ standing: 'REROUTE_PENDING', plan }).label, standingPill({ standing: 'REROUTE_PENDING' }).label], ['等人改路', '等人定走哪条']);
  match(standingNote(row({ standing: 'REROUTE_PENDING' }), names), /几条一样便宜/);
  equal(reviewText('NO_QUALIFIED_CANDIDATES'), '没有一条走得了');
  match(reviewText('CANDIDATES_AVAILABLE'), /不许改/);
  // 本次服务了结了的不再等人，说清是办完了还是取消了；原来那条路要是走不了的，图上照旧划掉。
  const over = (by: string, rest: Partial<ParcelRouteStanding> = {}) => row({ standing: 'CONCLUDED', ended: { by, at: '' }, ...rest });
  deepEqual([standingPill(over('FINAL')).label, standingNote(over('FINAL'), names), standingNote(over('CANCELLED'), names)], ['已走完', '这一件办完了', '这一件取消了']);
  equal(routeStep(over('FINAL'), () => true), null);
  deepEqual([planGone(over('FINAL', { plan })), planGone(over('FINAL', { plan: { ...plan, applicability: 'LAPSED' } })), planGone(row({ standing: 'REROUTE_PENDING', plan })), planGone(row({ plan })), planGone(over('FINAL'))], [false, true, true, false, false]);
  // 交接时间早于参照点的不用人做什么，不拿它惊动人。
  equal(standingNote(row({ plan, recheck: { reason: 'TRIGGER_PRECEDES_CURRENT_POSITION', triggerOccurredAt: '', settledAt: '' } }), names), '');
});

test('没选上的缘故逐格说成白话，补得了的带着去哪一页', () => {
  const why = (reason: string, outcome = 'ELIMINATED') => whyOut({ outcome, reason }, names);
  equal(why('', 'QUALIFIED').text, '走得了');
  deepEqual(why('SERVICE_AREA_EXCLUDES_DESTINATION/SYN-AREA-1@1+SYN-AREA-2@3'), { text: '服务区域 SYN-AREA-1、SYN-AREA-2 送不到收件地', to: { label: '去网络与网点看', hash: '#/network-catalog?show=areas&q=SYN-AREA-1' } });
  match(why('SERVICE_AREA_EXCLUDES_ORIGIN/SYN-AREA-1@1').text, /不收寄件地的货/);
  equal(why('PATH_NOT_EXECUTABLE/CALENDAR_NOT_REGISTERED/SYN-NODE-LAX').text, '洛杉矶枢纽 没登班期、截单时间或路上多久');
  equal(why('PATH_NOT_EXECUTABLE/ADJUSTMENT/SYN-STOP-1@1').text, '停运或关闭了（SYN-STOP-1）');
  match(why('HARD_CONSTRAINT_RESTRICTION/CUSTOMS_APPLICABILITY/J1/PATH_DIRECTION_NOT_COVERED').text, /清关走不通/);
  match(why('HARD_CONSTRAINT_RESTRICTION/SYN-LIMIT').text, /SYN-LIMIT/);
  match(why('HARD_CONSTRAINT_STATUS_UNKNOWN', 'EVIDENCE_UNKNOWN').text, /说不准/);
  match(why('TIME_COMMITMENT_NOT_MET/X').text, /赶不上/);
  match(why('ROUTE_COMMITMENT_NOT_SATISFIED/X').text, /合同/);
  match(why('SYN-NEW-REASON/1').text, /SYN-NEW-REASON\/1/);
  match(why('', 'EVIDENCE_UNKNOWN').text, /资料不全/);
});

test('为什么不走了、为什么没自动改', () => {
  equal(leftWhy(undefined, names), '');
  match(leftWhy('HARD_CONSTRAINT_RESTRICTION/CUSTOMS_APPLICABILITY/J/PATH_DIRECTION_NOT_COVERED', names), /清关走不通/);
  equal(leftWhy('SYN-CLOSURE-7', names), 'SYN-CLOSURE-7');
  // 并列的几条各报一次，合成一句。
  equal(blockersText(['LOWEST_COST_TIED/A@1', 'LOWEST_COST_TIED/B@1', 'NOT_AT_CONTROLLED_NODE']), '几条一样便宜，系统选不出一条；货不在自己人看着的网点上');
  match(blockersText(['OUTSTANDING_RESPONSIBILITY/SYN-DUTY']), /SYN-DUTY/);
  equal(blockersText(['SYN-NEW']), 'SYN-NEW');
});

test('该做的那一步：有授予的能定、能改，没有的说等谁；缺东西的谁都看得到缺什么', () => {
  const [yes, no] = [() => true, () => false];
  equal(routeStep({ standing: 'CHOICE_PENDING' }, yes)?.act, 'choose');
  deepEqual([routeStep({ standing: 'REROUTE_PENDING', plan }, yes)?.label, routeStep({ standing: 'REROUTE_PENDING' }, yes)?.label], ['改路', '定走哪条']);
  equal(routeStep({ standing: 'REROUTE_PENDING' }, yes)?.act, 'reroute');
  equal(routeStep({ standing: 'CHOICE_PENDING' }, no)?.act, undefined);
  equal(routeStep({ standing: 'CHOICE_PENDING' }, no)?.label, '等同事办');
  equal(routeStep({ standing: 'NOT_FORMED' }, no)?.act, 'see');
  equal(routeStep({ standing: 'PLAN_IN_FORCE' }, yes), null);
});

test('检索：运单号认成包裹，客户名认成客户，都不是才按字面对编号', () => {
  const none: string[] = [];
  deepEqual(standingConditions({ term: '', parcels: null }, none, { task: '' }), { filters: { parcel: [], customer: [], standing: [], notFormedReason: [] } });
  deepEqual(standingConditions({ term: 'IDP1', parcels: ['P1', 'P2'] }, ['SYN-ACC'], { task: 'choice', reason: 'X', sort: 'judgedAt' }), { sort: 'judgedAt', filters: { parcel: ['P1', 'P2'], customer: [], standing: ['CHOICE_PENDING'], notFormedReason: [] } });
  deepEqual(standingConditions({ term: '合成', parcels: null }, ['SYN-ACC'], { task: 'unrouted', reason: 'X' }), { filters: { parcel: [], customer: ['SYN-ACC'], standing: ['NOT_FORMED'], notFormedReason: ['X'] } });
  deepEqual(standingConditions({ term: 'SYN-9', parcels: null }, none, { task: '' }).q, 'SYN-9');
  deepEqual(customersNamed(new Map([['A', '合成客户甲'], ['B', 'SYN Beta']]), 'beta'), ['B']);
  deepEqual(customersNamed(new Map([['A', '合成客户甲']]), ' '), []);
});

test('历次几册只按编号对：一件的用包裹号，一整票的用运单', () => {
  equal(registerKeyword({ term: 'IDP1', parcels: ['P1'], shipments: ['S1'] }), 'P1');
  equal(registerKeyword({ term: 'IDP1', parcels: ['P1', 'P2'], shipments: ['S1'] }), 'S1');
  equal(registerKeyword({ term: 'X', parcels: null }), 'X');
});
