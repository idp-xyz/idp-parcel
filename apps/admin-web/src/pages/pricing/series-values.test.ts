import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { configureDisplayTimeZone } from '../moment';
import type { ReferenceSeriesCoverageRecord, ReferenceSeriesRecord } from './api';
import {
  againstText,
  decimalDifference,
  headChanges,
  missedStarts,
  periodMomentText,
  readPeriods,
  scheduleText,
  seriesValueText,
  valueCaution,
  valueChangeText,
  valueStandingOf,
  versionInForce,
  versionStandingOf,
  versionToCompare,
  versionToReview,
} from './series-values';

const asOf = '2026-12-21T02:00:00Z';

function coverage(over: Partial<ReferenceSeriesCoverageRecord>): ReferenceSeriesCoverageRecord {
  return {
    seriesId: 'SYN-FUEL', kind: 'FUEL_RATE', registeredVersionCount: 1, inForceResolved: true,
    unreviewedVersionCount: 0, returnedVersionCount: 0, standing: 'CURRENT', ...over,
  };
}

function version(over: Partial<ReferenceSeriesRecord>): ReferenceSeriesRecord {
  return {
    seriesId: 'SYN-FUEL', seriesVersion: 'v1', kind: 'FUEL_RATE', sourceIdentifier: 'src', registrant: 'ops-a',
    effectiveFrom: '2026-11-02T00:00:00Z', evidenceGrade: 'ASSERTED', canonicalization: 'PRS-1', contentDigest: 'sha256:a',
    referenceDigest: '', registeredAt: '2026-11-02T00:00:00Z', reviewCount: 0, approvedReviewCount: 0,
    periods: [{ startsAt: '2026-11-02T00:00:00Z', value: '20.25' }], ...over,
  };
}

// Covers: 燃油费率按百分数写（引擎乘完再除以一百），金额带币种，汇率是裸数。
test('数值带着它的单位', () => {
  equal(seriesValueText('FUEL_RATE', '20.25'), '20.25%');
  equal(seriesValueText('PUBLISHED_AMOUNT', '1.5', 'USD'), '1.5 USD');
  equal(seriesValueText('EXCHANGE_RATE', '7.12'), '7.12');
});

// Covers: 差逐位算，不出浮点尾数；费率差是百分点，汇率另给相对变化。
test('与上一期的差是精确的，按种类说单位', () => {
  equal(decimalDifference('7.12', '7.18'), '-0.06');
  equal(decimalDifference('0.3', '0.1'), '0.2');
  equal(decimalDifference('20', '19.75'), '0.25');
  equal(decimalDifference('1.50', '1.5'), '0');
  equal(decimalDifference('abc', '1'), null);
  equal(valueChangeText('FUEL_RATE', '20.5', '20.25'), '+0.25 个百分点');
  equal(valueChangeText('EXCHANGE_RATE', '7.12', '7.18'), '-0.06（-0.84%）');
  equal(valueChangeText('PUBLISHED_AMOUNT', '1.65', '1.5', 'USD'), '+0.15 USD（+10.00%）');
  equal(valueChangeText('EXCHANGE_RATE', '7.10', '7.1'), '持平');
});

test('小数点错位与把百分数填成小数都提醒，平常的变动不提', () => {
  ok(valueCaution('FUEL_RATE', '0.205')?.includes('要填 20.5'));
  ok(valueCaution('EXCHANGE_RATE', '71.2', '7.12')?.includes('十倍'));
  equal(valueCaution('EXCHANGE_RATE', '7.5', '7.12'), null);
  equal(valueCaution('FUEL_RATE', '0', '20'), null);
});

// Covers: 没登周期不说「在用」也不说「长期可用」；漏登的说出哪天该有、过了几天，并说清计价仍在用旧数值。
test('状态说出旧不旧，看不出的照实说看不出', () => {
  const unscheduled = valueStandingOf(coverage({ standing: 'UNSCHEDULED' }), asOf);
  equal(unscheduled.label, '没定公布周期');
  const currentPeriod = { startsAt: '2026-11-30T00:00:00Z', value: '20.5' };
  const overdue = valueStandingOf(coverage({ standing: 'OVERDUE', currentPeriod, nextDueAt: '2026-12-07T00:00:00Z', lapsedAt: '2026-12-07T00:00:00Z' }), asOf);
  equal(overdue.label, '该登新一期');
  ok(overdue.detail.includes('2026-12-07') && overdue.detail.includes('已过 14 天') && overdue.detail.includes('旧数值'));
  const registered = coverage({ standing: 'OVERDUE', nextDueAt: '2026-12-07T00:00:00Z', unreviewedVersionCount: 1 });
  equal(valueStandingOf({ ...registered, currentPeriod }, asOf).label, '新数值等复核');
  // 旺季已过、登了周期的金额也算漏登，那时没有旧数值在用。
  const season = { kind: 'PUBLISHED_AMOUNT', standing: 'OVERDUE', nextDueAt: '2026-12-07T00:00:00Z', currentPeriod: undefined };
  const { detail } = valueStandingOf(coverage(season), asOf);
  ok(detail.includes('现在没有可用的数值') && !detail.includes('旧数值'));
  equal(valueStandingOf(coverage({ standing: 'CURRENT', nextDueAt: '2026-12-28T00:00:00Z' }), asOf).detail, '下一期 2026-12-28');
  equal(valueStandingOf(coverage({ standing: undefined }), asOf).label, '—');
});

// Covers: 没有一期管着现在分四种说法；按期公布的金额在旺季之外是正常的，不说过期。
test('没有一期管着现在：过期、断档、还没开始、不在公布期内各说各的', () => {
  const before = { startsAt: '2026-11-01T00:00:00Z', endsAt: '2026-12-01T00:00:00Z', value: '1' };
  const after = { startsAt: '2027-01-01T00:00:00Z', value: '2' };
  const label = (over: Partial<ReferenceSeriesCoverageRecord>) => valueStandingOf(coverage({ standing: 'OUT_OF_PERIOD', ...over }), asOf).label;
  equal(label({ previousPeriod: before }), '已过期');
  equal(label({ previousPeriod: before, upcomingPeriod: after }), '中间断档');
  equal(label({ upcomingPeriod: after }), '还没开始');
  equal(label({ kind: 'PUBLISHED_AMOUNT', previousPeriod: before }), '不在公布期内');
});

// Covers: 旧的还新鲜，也先说新登的在等复核或被退回了。
test('先说欠着哪一步', () => {
  const none = (over: Partial<ReferenceSeriesCoverageRecord>) => valueStandingOf(coverage({ standing: 'NOT_IN_FORCE', ...over }), asOf).label;
  equal(none({ unreviewedVersionCount: 1, returnedVersionCount: 1 }), '等复核');
  equal(none({ returnedVersionCount: 1 }), '已退回');
  equal(none({}), '没有可用的数值');
  const using = (over: Partial<ReferenceSeriesCoverageRecord>) => valueStandingOf(coverage({ standing: 'CURRENT', currentPeriod: { startsAt: '2026-11-30T00:00:00Z', value: '20' }, ...over }), asOf).label;
  deepEqual([using({ unreviewedVersionCount: 1 }), using({ returnedVersionCount: 1 }), using({})], ['新数值等复核', '新登的被退回', '在用']);
});

// Covers: 漏了几期给几个起点，漏得太多只给最近一个，一期没漏给即将到来的那个；工作日跳过周末，月末夹住。
test('按公布周期排出漏登的起点', () => {
  const weekly = { cadence: 'WEEKLY', graceDays: 0, timeZone: 'Asia/Shanghai' };
  deepEqual(missedStarts('2026-11-30T00:00:00Z', weekly, asOf), ['2026-12-06T16:00:00Z', '2026-12-13T16:00:00Z', '2026-12-20T16:00:00Z']);
  deepEqual(missedStarts('2026-12-20T16:00:00Z', weekly, asOf), ['2026-12-27T16:00:00Z']);
  const utc = (cadence: string) => ({ cadence, graceDays: 0, timeZone: 'UTC' });
  deepEqual(missedStarts('2026-12-18T00:00:00Z', utc('WORKDAY'), '2026-12-20T00:00:00Z'), ['2026-12-21T00:00:00Z']);
  deepEqual(missedStarts('2026-10-01T00:00:00Z', utc('DAILY'), asOf), ['2026-12-21T00:00:00Z']);
  deepEqual(missedStarts('2027-01-31T00:00:00Z', utc('MONTHLY'), '2027-02-01T00:00:00Z'), ['2027-02-28T00:00:00Z']);
  deepEqual(missedStarts('2026-10-01T00:00:00Z', utc('IRREGULAR'), asOf), []);
  deepEqual(missedStarts('2026-10-01T00:00:00Z', undefined, asOf), []);
});

test('公布周期写成一句话', () => {
  equal(scheduleText(undefined), '没定');
  equal(scheduleText({ cadence: 'WEEKLY', graceDays: 0, timeZone: 'UTC' }), '每周');
  equal(scheduleText({ cadence: 'DAILY', graceDays: 1, timeZone: 'UTC' }), '每天，晚 1 天内不算漏');
  equal(scheduleText({ cadence: 'IRREGULAR', graceDays: 0, timeZone: 'UTC' }), '不定期，不提醒');
});

// Covers: 之后已有版本通过的旧版不给复核（此刻通过它会把旧数值顶回来）；通过过的版本只给更正；退回之后重登过的不再催。
test('一版还能做什么：被替代的什么都不给，通过的只给更正', () => {
  const of = (over: Partial<ReferenceSeriesRecord>) => {
    const { label, mayReview, mayCorrect } = versionStandingOf(version(over));
    return [label, mayReview, mayCorrect];
  };
  deepEqual(of({}), ['待复核', true, true]);
  deepEqual(of({ laterVersion: 'v2', laterApprovedVersion: 'v2' }), ['没复核过', false, false]);
  deepEqual(of({ reviewCount: 1, approvedReviewCount: 1, lastReviewDecision: 'APPROVED' }), ['已通过', false, true]);
  deepEqual(of({ reviewCount: 2, approvedReviewCount: 1, lastReviewDecision: 'RETURNED' }), ['已通过', false, true]);
  deepEqual(of({ reviewCount: 1, approvedReviewCount: 1, laterVersion: 'v2', laterApprovedVersion: 'v2' }), ['已通过', false, false]);
  deepEqual(of({ reviewCount: 1, lastReviewDecision: 'RETURNED' }), ['已退回', true, true]);
  deepEqual(of({ reviewCount: 1, lastReviewDecision: 'RETURNED', laterVersion: 'v2' }), ['已退回', false, false]);
});

// Covers: 去复核落在等复核里最新的一版，已被另登一版更正掉的不算；对照取它之前最近通过的一版，不取之后的，也不取没通过过的那一版——
// 哪怕这一版更正的就是它，不然没人点过头的数会被说成「一样」。
test('去复核看最新那版，对照它之前通过的那版', () => {
  const v1 = version({ reviewCount: 1, approvedReviewCount: 1 });
  const v2 = version({ seriesVersion: 'v2', registeredAt: '2026-11-09T00:00:00Z' });
  const v3 = version({ seriesVersion: 'v3', registeredAt: '2026-11-16T00:00:00Z', priorVersion: 'v2' });
  const v4 = version({ seriesVersion: 'v4', registeredAt: '2026-11-23T00:00:00Z', reviewCount: 1, approvedReviewCount: 1 });
  equal(versionToReview([v1, v2, v3])?.seriesVersion, 'v3');
  equal(versionToReview([v1]), undefined);
  equal(versionToCompare(v2, [v1, v2, v3, v4])?.seriesVersion, 'v1');
  equal(versionToCompare(v3, [v1, v2, v3, v4])?.seriesVersion, 'v1');
  equal(versionToReview([v1, v2, { ...v3, reviewCount: 1, lastReviewDecision: 'RETURNED' }]), undefined);
  equal(versionInForce([{ ...v1, laterApprovedVersion: 'v4' }, v2, v3, v4])?.seriesVersion, 'v4');
  equal(versionInForce([v2, v3]), undefined);
  equal(versionToCompare(v1, [v1, v4]), undefined);
});

// Covers: 逐期对照按起点配对：没变、改了数值、收住了止点、新加；对照版本里多出来的单列。
test('一版的每期与对照版本逐期比', () => {
  const base = [
    { startsAt: '2026-11-02T00:00:00Z', endsAt: '2026-11-09T00:00:00Z', value: '20' },
    { startsAt: '2026-11-09T00:00:00Z', value: '20.25' },
    { startsAt: '2026-10-01T00:00:00Z', value: '19' },
  ];
  const { rows, removed } = readPeriods(
    [
      { startsAt: '2026-11-02T00:00:00Z', endsAt: '2026-11-09T00:00:00.000Z', value: '20.0' },
      { startsAt: '2026-11-09T00:00:00Z', endsAt: '2026-11-16T00:00:00Z', value: '20.5' },
      { startsAt: '2026-11-16T00:00:00Z', value: '21' },
    ],
    base,
  );
  deepEqual(rows.map((row) => againstText(row, 'FUEL_RATE')), ['没变', '数值原来是 20.25%', '新加的一期']);
  deepEqual(rows.map((row) => row.previousValue), [undefined, '20.0', '20.5']);
  deepEqual(removed.map((period) => period.value), ['19']);
  equal(againstText(readPeriods(base).rows[0], 'FUEL_RATE'), '');
});

// Covers: 数值没动、只换了公告编号的也算改过；来源、币种、汇率口径换了单说。
test('公告编号和期次以外改了什么都说出来', () => {
  const was = [{ startsAt: '2026-11-02T00:00:00Z', value: '20', evidenceRef: 'SYN-A1' }];
  const said = (evidenceRef?: string) => againstText(readPeriods([{ ...was[0], evidenceRef }], was).rows[0], 'FUEL_RATE');
  deepEqual([said('SYN-A1'), said('SYN-B9'), said()], ['没变', '公告编号原来是 SYN-A1', '公告编号原来是 SYN-A1']);
  const base = version({ currency: 'USD', quoteBasisId: 'SYN-PP', quoteBasisVersion: 'v1' });
  deepEqual(headChanges(base, base), []);
  deepEqual(headChanges(version({ sourceIdentifier: 'SYN 另一家', currency: 'CNY', quoteBasisId: 'SYN-PP', quoteBasisVersion: 'v2' }), base), [
    `来源从「${base.sourceIdentifier}」改成「SYN 另一家」`,
    '币种从「USD」改成「CNY」',
    '汇率口径从「SYN-PP v1」改成「SYN-PP v2」',
  ]);
  deepEqual(headChanges(base, undefined), []);
});

test('零点起的只写日期，按页面的时区认零点', () => {
  configureDisplayTimeZone('Asia/Shanghai');
  try {
    equal(periodMomentText('2026-11-29T16:00:00Z'), '2026-11-30');
    equal(periodMomentText('2026-11-30T00:00:00Z'), '2026-11-30 08:00');
  } finally {
    configureDisplayTimeZone('UTC');
  }
});
