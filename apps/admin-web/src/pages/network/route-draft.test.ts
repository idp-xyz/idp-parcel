import { afterEach, test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { InitialRouteTieRecord, ParcelRouteStandingListResponseBody, RerouteSuggestionRecord } from './api';
import { choiceOfSuggestion, choiceOfTie, routeJob, togetherWith, type RouteChoice, type RouteChoiceKind } from './route-draft';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const key = { customerAccountId: 'SYN-ACC', acceptanceBaseline: 'B', servicePurpose: 'N' };
const names = { place: (code: string) => code, line: (reference: string) => `「${reference}」` };
const choice = (parcel: string, shipment: string, candidates: string[]): RouteChoice => ({ parcel, shipment, customer: 'SYN-ACC', candidates, since: '2026-12-01T00:00:00Z', suggestion: 'R1' });

/** 送一次，答 `answer`；这一件现在走 `now`。 */
async function press(kind: RouteChoiceKind, answer: { status?: number; body: unknown }, now?: string) {
  const sent: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const standing = async () => ({ kind: 'outcome' as const, status: 200, body: { standings: [{ declaredParcelId: 'P1', plan: now ? { selectedLine: now } : undefined }] } as unknown as ParcelRouteStandingListResponseBody });
  const reading = await routeJob(kind, choice('P1', 'S1', ['A@1', 'B@1']), 'A@1', ' 少转一次 ', { names, standing, label: (parcel) => parcel }).run('');
  return { reading, sent };
}

test('能一起定的是能选的几条完全一样的，同一票的在前', () => {
  const first = choice('P1', 'S1', ['A@1', 'B@1']);
  deepEqual(togetherWith(first, [choice('P9', 'S2', ['B@1', 'A@1']), first, choice('P2', 'S1', ['B@1', 'A@1']), choice('P3', 'S1', ['A@1', 'C@1'])]).map((each) => each.parcel), ['P1', 'P2', 'P9']);
});

test('并列的取打平的几条，改路的只取走得了的几条', () => {
  const tie = { ...key, declaredParcelId: 'P1', shipmentRequestId: 'S1', candidates: [], tied: [{ candidate: 'A@1', amountMinor: 1230, currency: 'CNY' }, { candidate: 'B@1', amountMinor: 1230, currency: 'CNY' }], acceptedAt: '', settledAt: '', state: 'PENDING' } satisfies InitialRouteTieRecord;
  deepEqual([choiceOfTie(tie).candidates, choiceOfTie(tie).cost], [['A@1', 'B@1'], { amount: '1230', currency: 'CNY' }]);
  const suggestion = { ...key, correlationId: 'R1', declaredParcelId: 'P1', shipmentRequestId: 'S1', blockers: ['LOWEST_COST_TIED/A@1'], candidates: [{ id: 'A@1', outcome: 'QUALIFIED' }, { id: 'B@1', outcome: 'ELIMINATED', reason: 'X' }], suggestedAt: '', recordedAt: '', state: 'PENDING' } satisfies RerouteSuggestionRecord;
  deepEqual([choiceOfSuggestion(suggestion).candidates, choiceOfSuggestion(suggestion).suggestion], [['A@1'], 'R1']);
  // 头一次定只在一样便宜的几条里选，更贵的走得了也不摆。
  const three = { ...suggestion, blockers: ['LOWEST_COST_TIED/A@1', 'LOWEST_COST_TIED/C@1'], candidates: ['A@1', 'C@1', 'D@1'].map((id) => ({ id, outcome: 'QUALIFIED' })) };
  deepEqual([choiceOfSuggestion(three).candidates, choiceOfSuggestion({ ...three, reviewedPlan: 'V1' }).candidates], [['A@1', 'C@1'], ['A@1', 'C@1', 'D@1']]);
  deepEqual([choiceOfSuggestion(suggestion).first, choiceOfSuggestion({ ...suggestion, reviewedPlan: 'V1' }).first], [true, false]);
});

test('送出去的只有包裹、选的那条与为什么；改路另带对着哪一次建议', async () => {
  const chosen = await press('choose', { body: { outcome: 'INITIAL_ROUTE_DECIDED' } });
  deepEqual(chosen.sent, [{ url: '/route-initial-route-decisions', body: { declaredParcelId: 'P1', candidate: 'A@1', basis: '少转一次' } }]);
  equal(chosen.reading.done, true);
  const rerouted = await press('reroute', { body: { outcome: 'REROUTE_DECIDED', decision: { candidate: 'A@1', effectiveFromNode: 'SYN-NODE' } } });
  deepEqual(rerouted.sent, [{ url: '/route-reroute-decisions', body: { declaredParcelId: 'P1', suggestion: 'R1', candidate: 'A@1', basis: '少转一次' } }]);
  match(rerouted.reading.text, /从 SYN-NODE 接着走/);
});

// Covers: 没等到答复再按一次、上一次其实登上了：定的就是自己选的那条算成；是别人先定的另一条，要说出来，不当成自己定的。
test('已经定过的，看定的是不是自己选的那条', async () => {
  const already = { body: { outcome: 'INITIAL_ROUTE_ALREADY_FORMED' } };
  equal((await press('choose', already, 'A@1')).reading.done, true);
  const other = (await press('choose', already, 'B@1')).reading;
  deepEqual([other.done, other.over], [false, true]);
  match(other.text, /走的是 「B@1」，不是你选的/);
  const rerouted = (candidate: string) => press('reroute', { body: { outcome: 'SUGGESTION_ALREADY_DECIDED', decision: { candidate } } });
  equal((await rerouted('A@1')).reading.done, true);
  match((await rerouted('B@1')).reading.text, /走的是 「B@1」，不是你选的/);
});

test('走不了的说出缘故；没有答案的停下，不当成办好了', async () => {
  const refused = (await press('choose', { body: { outcome: 'CANDIDATE_RESTRICTED', candidateReason: 'PATH_NOT_EXECUTABLE/ADJUSTMENT/SYN-STOP@1' } })).reading;
  deepEqual([refused.done, refused.text], [false, '这一条现在走不了：停运或关闭了（SYN-STOP）。换一条。']);
  // 线路登了新版：定首条的等系统照新版重新比，改路的等下一次交接，都不当成这条线路走不了。
  const outside = { body: { outcome: 'CANDIDATE_NOT_QUALIFIED', candidateReason: 'NOT_IN_CANDIDATE_SPACE' } };
  match((await press('choose', outside)).reading.text, /登了新版.*照新版重新比/);
  match((await press('reroute', outside)).reading.text, /登了新版.*下一次交接/);
  for (const outcome of ['CANDIDATE_NOT_QUALIFIED', 'CANDIDATE_EVIDENCE_UNKNOWN', 'UNDECIDED']) for (const kind of ['choose', 'reroute'] as const) equal((await press(kind, { body: { outcome } })).reading.done, false, outcome);
  for (const outcome of ['NO_TIE_REGISTERED', 'CANDIDATE_NOT_TIED', 'INITIAL_ROUTE_EVIDENCE_NOT_CONFIGURED']) equal((await press('choose', { body: { outcome } })).reading.text.includes('不认得'), false, outcome);
  for (const outcome of ['SUGGESTION_NOT_FOUND', 'SUGGESTION_SUPERSEDED', 'CANDIDATE_NOT_SUGGESTED', 'REROUTE_EVIDENCE_NOT_CONFIGURED']) equal((await press('reroute', { body: { outcome } })).reading.text.includes('不认得'), false, outcome);
  equal((await press('choose', { status: 503, body: { error: { code: 'NO_ANSWER_FORMED' } } })).reading.stop, true);
  equal((await press('choose', { status: 403, body: { error: { code: 'OPERATOR_NOT_GRANTED' } } })).reading.stop, true);
});
