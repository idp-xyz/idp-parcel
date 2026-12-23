import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { configureDisplayTimeZone } from '../moment';
import type { ReferenceSeriesRecord } from './api';
import { correctionDraft, newDraft, nextDraft, rateDraftIssues, ratePayload, settled } from './rate-draft';

configureDisplayTimeZone('Asia/Shanghai');

const version = (over: Partial<ReferenceSeriesRecord>): ReferenceSeriesRecord => ({
  seriesId: 'SYN-FUEL', seriesVersion: 'v2', kind: 'FUEL_RATE', sourceIdentifier: 'SYN 来源', registrant: 'ops-a',
  effectiveFrom: '2026-11-30T16:00:00Z', evidenceGrade: 'ASSERTED', canonicalization: 'PRS-1', contentDigest: 'sha256:b',
  referenceDigest: '', registeredAt: '2026-12-01T00:00:00Z', reviewCount: 1, approvedReviewCount: 1,
  periods: [
    { startsAt: '2026-11-23T16:00:00Z', endsAt: '2026-11-30T16:00:00Z', value: '20' },
    { startsAt: '2026-11-30T16:00:00Z', value: '20.5' },
  ],
  ...over,
});
const weekly = { cadence: 'WEEKLY', graceDays: 0, timeZone: 'Asia/Shanghai' };
const asOf = '2026-12-17T02:00:00Z';

// Covers: 漏了几期排几行、只填新的；送出去时前面各期照旧带上，在用的末期收在头一个新起点；接着登不回指前版。
test('登下一期只填新的，送出去带齐前面各期', () => {
  const base = version({});
  const draft = nextDraft(base, [base, version({ seriesVersion: 'v1', registeredAt: '2026-11-24T00:00:00Z' })], weekly, asOf);
  deepEqual([draft.version, draft.source, draft.lines.map((l) => l.from)], ['v3', 'SYN 来源', ['2026-12-08', '2026-12-15']]);
  draft.lines.forEach((l, i) => (l.value = String(21 + i)));
  const turn = { kind: 'next', base } as const;
  ok(settled(rateDraftIssues(draft, turn, new Set(['SYN-FUEL']), ['v1', 'v2'])));
  const sent = ratePayload(draft, turn);
  deepEqual(sent.periods.map((p) => [p.startsAt, p.endsAt, p.value]), [
    ['2026-11-23T16:00:00Z', '2026-11-30T16:00:00Z', '20'],
    ['2026-11-30T16:00:00Z', '2026-12-07T16:00:00Z', '20.5'],
    ['2026-12-07T16:00:00Z', '2026-12-14T16:00:00Z', '21'],
    ['2026-12-14T16:00:00Z', undefined, '22'],
  ]);
  equal(sent.correction, undefined);
});

// Covers: 末期写了到哪天的从那天接上，不管定没定周期；拖进来、粘进来的几行优先。
test('末期有截止日的从那天接，带进来的几行优先', () => {
  const ended = version({ periods: [{ startsAt: '2026-11-30T16:00:00Z', endsAt: '2026-12-14T16:00:00Z', value: '20' }] });
  deepEqual(nextDraft(ended, [ended], undefined, asOf).lines.map((l) => l.from), ['2026-12-15']);
  // 止点带秒的，从那一秒接上，不会反过来说上一期还没到头。
  const seconds = version({ periods: [{ startsAt: '2026-11-30T16:00:00Z', endsAt: '2026-12-14T15:59:59Z', value: '20' }] });
  const draft = nextDraft(seconds, [seconds], undefined, asOf);
  draft.lines[0].value = '21';
  deepEqual(rateDraftIssues(draft, { kind: 'next', base: seconds }, new Set()).lines, {});
  equal(ratePayload(draft, { kind: 'next', base: seconds }).periods[1].startsAt, '2026-12-14T15:59:59Z');
  const given = [{ from: '2026-12-16', until: '', value: '21', evidence: '' }];
  deepEqual(nextDraft(ended, [ended], weekly, asOf, given).lines, given);
});

// Covers: 更正带出全部期次，回指前版的内容摘要，理由必填；日期式的版本号猜不准，要人起。
test('更正回指前版，要写理由', () => {
  const base = version({ seriesVersion: '2026-12' });
  const draft = correctionDraft(base, [base]);
  const turn = { kind: 'correct', base } as const;
  deepEqual([draft.version, draft.lines.map((l) => [l.from, l.until, l.value])], ['', [['2026-11-24', '', '20'], ['2026-12-01', '', '20.5']]]);
  const issues = rateDraftIssues(draft, turn, new Set(), ['2026-12']);
  ok(issues.reason && issues.version);
  deepEqual(ratePayload({ ...draft, version: '2026-12b', reason: ' 录错了 ' }, turn).correction, { priorVersion: '2026-12', priorFingerprint: 'sha256:b', basis: '录错了' });
});

// Covers: 登过的编号不能当新的再登；汇率要口径、金额要币种，别的种类不送这两格。
test('登一项新的还差哪几格', () => {
  const turn = { kind: 'new' } as const;
  const fuel = { ...newDraft('FUEL_RATE', [{ from: '2026-12-01', until: '', value: '20.25', evidence: '' }]), id: 'SYN-FUEL', source: 'SYN' };
  ok(rateDraftIssues(fuel, turn, new Set(['SYN-FUEL'])).id);
  ok(settled(rateDraftIssues(fuel, turn, new Set())));
  ok(rateDraftIssues({ ...fuel, kind: 'EXCHANGE_RATE' }, turn, new Set()).basis);
  ok(rateDraftIssues({ ...fuel, kind: 'EXCHANGE_RATE', pair: ['CNY', 'CNY'] }, turn, new Set()).id);
  ok(!rateDraftIssues({ ...fuel, pair: ['CNY', 'CNY'] }, turn, new Set()).id);
  ok(rateDraftIssues({ ...fuel, kind: 'PUBLISHED_AMOUNT' }, turn, new Set()).currency);
  const sent = ratePayload({ ...fuel, currency: 'USD', basis: { policyId: 'SYN-PP', policyVersion: 'v1' } }, turn);
  ok(!('currency' in sent) && !('quoteBasis' in sent));
});
