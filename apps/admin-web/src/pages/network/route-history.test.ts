import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { InitialRouteRecord, InitialRouteTieRecord, ReassessmentNotJudgedRecord, RerouteSuggestionRecord, RouteReassessmentRecord } from './api';
import { eventOf, recheckNote, recheckPill, recordKeys, routeHistoryOf, type RouteRecords } from './route-history';

const names = { place: (code: string) => code, line: (reference: string) => `「${reference}」` };
const key = { customerAccountId: 'SYN-ACC', shipmentRequestId: 'SHR-1', acceptanceBaseline: 'B', declaredParcelId: 'P1', servicePurpose: 'N' };
const day = (n: number) => `2026-12-0${n}T00:00:00Z`;
const none: RouteRecords = { initial: [], ties: [], reassessments: [], notJudged: [], suggestions: [] };
const checked = (correlationId: string, n: number, conclusion = 'STILL_APPLICABLE', lapseBasis?: string): RouteReassessmentRecord => ({ ...key, correlationId, conclusion, lapseBasis, reviewedPlan: lapseBasis && 'V1', reassessedAt: day(n), recordedAt: day(n) });
const formed: InitialRouteRecord = { ...key, conclusion: 'ROUTE_FORMED', planVersion: 'V1', selectedLine: 'A@1', recordedAt: day(1) };

// Covers: 连着几次照旧走合成一条、时刻取最近那次；中间夹了别的事就断开；点进来的那一次仍落得到这一条上。
test('连着几次照旧走合成一条', () => {
  const line = routeHistoryOf({ ...none, initial: [formed], reassessments: [checked('R1', 2), checked('R2', 3), checked('R3', 4, 'PLAN_LAPSED', 'SYN-WHY'), checked('R4', 5)] }, names);
  deepEqual(line.map((event) => event.text), ['系统定了路线：「A@1」', '复核过 2 次，都照旧走', '原来的路走不了', '复核过，照旧走']);
  deepEqual(line[1].records, ['R1', 'R2']);
  equal(line[1].at, day(3));
  equal(line[2].note, 'SYN-WHY');
});

// Covers: 原来的路走不了以后有没有别的路、为什么没改过去，都说得出；本来就没有路的不说成「原来的路」。
test('走不了以后有没有别的路', () => {
  const lapsed = checked('R', 1, 'PLAN_LAPSED');
  equal(recheckNote({ ...lapsed, candidateState: 'NO_QUALIFIED_CANDIDATES' }, names), '没有别的路能走');
  match(recheckNote({ ...lapsed, candidateState: 'CANDIDATE_REVIEW_UNDECIDED' }, names), /没比出该走哪条/);
  match(recheckNote({ ...lapsed, candidateState: 'CANDIDATES_AVAILABLE', rerouteState: 'BARRED' }, names), /不许改/);
  equal(recheckNote(checked('R', 1), names), '');
  equal(recheckPill({ ...lapsed, reviewedPlan: 'V1' }).label, '原来的路走不了');
  equal(recheckPill(lapsed).label, '还是没有路');
  match(recheckNote({ ...lapsed, candidateState: 'CANDIDATES_AVAILABLE', rerouteState: 'SUGGESTION_ONLY' }, names), /几条一样便宜，等人定/);
  match(recheckNote({ ...lapsed, reviewedPlan: 'V1', candidateState: 'CANDIDATES_AVAILABLE', rerouteState: 'SUGGESTION_ONLY' }, names), /没有自己改/);
});

test('人定的那一次说清谁定的、凭什么，不再说一遍系统定了', () => {
  const tie: InitialRouteTieRecord = { ...key, candidates: [], tied: [{ candidate: 'A@1', amountMinor: 1, currency: 'CNY' }, { candidate: 'B@1', amountMinor: 1, currency: 'CNY' }], acceptedAt: day(1), settledAt: day(1), state: 'DECIDED', decision: { candidate: 'B@1', planVersion: 'V1', decidedBy: 'OPERATOR/x#1', basis: '少转一次', decidedAt: day(2) } };
  const [only, ...rest] = routeHistoryOf({ ...none, initial: [formed], ties: [tie] }, names);
  deepEqual([only.text, only.by, only.note, rest.length], ['2 条一样便宜，定了走 「B@1」', 'OPERATOR/x#1', '少转一次', 0]);
  deepEqual(only.records, [recordKeys.tie(tie)]);
  // 还没定的只在队里，经过里没有它。
  equal(routeHistoryOf({ ...none, ties: [{ ...tie, state: 'PENDING', decision: undefined }] }, names).length, 0);
});

test('改路、没判成与没有路都按时间排进来', () => {
  const missed: ReassessmentNotJudgedRecord = { ...key, correlationId: 'R9', reason: 'FREEZE_FORM_UNCONFIGURED', triggerOccurredAt: day(2), settledAt: day(2) };
  const suggestion: RerouteSuggestionRecord = { ...key, correlationId: 'R3', reviewedPlan: 'V1', blockers: [], candidates: [], suggestedAt: day(3), recordedAt: day(3), state: 'DECIDED', decision: { candidate: 'C@2', newPlanVersion: 'V2', decidedBy: 'OPERATOR/x#1', basis: '停运', decidedAt: day(4) } };
  const line = routeHistoryOf({ ...none, initial: [{ ...formed, conclusion: 'NO_CURRENT_ROUTE', planVersion: undefined }], notJudged: [missed], suggestions: [suggestion, { ...suggestion, correlationId: 'R5', decision: undefined, state: 'PENDING' }] }, names);
  deepEqual(line.map((event) => event.text), ['系统比过，没有一条走得了', '复核没判成', '改走 「C@2」']);
  // 没有哪份计划被复核的那份建议，定下来的是头一条路。
  equal(routeHistoryOf({ ...none, suggestions: [{ ...suggestion, reviewedPlan: undefined }] }, names)[0].text, '定了走 「C@2」');
});

// Covers: 同一次交接的复核、没判成与改路共用一个编号，从哪一册点进来就标哪一条；还没人定的建议标在提出它的那次复核上。
test('从历次点进来的那一次标在自己那一条上', () => {
  const missed: ReassessmentNotJudgedRecord = { ...key, correlationId: 'R3', reason: 'FREEZE_FORM_UNCONFIGURED', triggerOccurredAt: day(2), settledAt: day(2) };
  const suggestion: RerouteSuggestionRecord = { ...key, correlationId: 'R3', reviewedPlan: 'V1', blockers: [], candidates: [], suggestedAt: day(3), recordedAt: day(3), state: 'DECIDED', decision: { candidate: 'C@2', newPlanVersion: 'V2', decidedBy: 'OPERATOR/x#1', basis: '停运', decidedAt: day(4) } };
  const records = { ...none, initial: [formed], reassessments: [checked('R3', 3, 'PLAN_LAPSED', 'SYN-WHY')], notJudged: [missed], suggestions: [suggestion] };
  const line = routeHistoryOf(records, names);
  const said = (record?: string) => line[eventOf(line, record)]?.text;
  deepEqual([said(recordKeys.missed('R3')), said(recordKeys.recheck('R3')), said(recordKeys.reroute('R3')), said(undefined), said('SYN-NONE')], ['复核没判成', '原来的路走不了', '改走 「C@2」', undefined, undefined]);
  const waiting = routeHistoryOf({ ...records, suggestions: [{ ...suggestion, state: 'PENDING', decision: undefined }] }, names);
  equal(waiting[eventOf(waiting, recordKeys.reroute('R3'))].text, '原来的路走不了');
});
