import { test } from 'node:test';
import { deepEqual, equal, notEqual, ok } from 'node:assert/strict';
import { configureDisplayTimeZone } from '../moment';
import type { ReferenceSeriesRecord, SeriesRegistrationPayload } from './api';
import {
  correctionDraftOf,
  draftCautions,
  draftProblems,
  emptySeriesDraft,
  momentDraftOf,
  nextPeriodDraftOf,
  nextVersionOf,
  normalizeMoment,
  payloadKey,
  payloadOf,
  withPeriodAdded,
  withPeriodEnd,
  withPeriodRemoved,
  withPeriodStart,
  type SeriesDraft,
} from './series-form';

// 本文件钉的是表单纯逻辑的三条边界（票 pricing-reference-series-operations/08）：
//   1. 「更正此版本」预填**该版全部期次**并自动回指，版本号顺着排，更正依据留空强制人填；
//   2. 本地校验只拦「送上去必然被 400 拒」的结构缺格，**不重写领域规则**——期次重叠之类的
//      在这里是零命中，那是领域构造门的活，重写一遍就是两处口径；
//   3. 草稿 → 载荷时可缺的键**缺席而不是空串**：服务端按键在场与否分辨「没有」。

function record(over: Partial<ReferenceSeriesRecord> = {}): ReferenceSeriesRecord {
  return {
    seriesId: 'SYN-FX-USD',
    seriesVersion: 'v3',
    kind: 'EXCHANGE_RATE',
    sourceIdentifier: 'cfets-daily',
    registrant: 'ops-a',
    quoteBasisId: 'PP-FX',
    quoteBasisVersion: '2',
    effectiveFrom: '2026-08-01T00:00:00Z',
    effectiveTo: '2026-08-03T00:00:00Z',
    evidenceGrade: 'VERIFIABLE',
    canonicalization: 'c14n-1',
    contentDigest: 'sha256:content',
    referenceDigest: '',
    registeredAt: '2026-08-01T00:00:00Z',
    reviewCount: 1,
    approvedReviewCount: 1,
    periods: [
      { startsAt: '2026-08-01T00:00:00Z', endsAt: '2026-08-02T00:00:00Z', value: '7.10', evidenceRef: 'ev-1' },
      { startsAt: '2026-08-02T00:00:00Z', endsAt: '2026-08-03T00:00:00Z', value: '7.11' },
    ],
    ...over,
  };
}

function completeDraft(over: Partial<SeriesDraft> = {}): SeriesDraft {
  return {
    seriesId: 'SYN-PRC-FUEL',
    seriesVersion: 'v1',
    kind: 'FUEL_RATE',
    sourceIdentifier: 'src-a',
    quoteBasis: null,
    currency: '',
    periods: [{ startsAt: '2026-08-01', endsAt: '', value: '0.12', evidenceRef: '' }],
    correction: null,
    compareWithVersion: '',
    ...over,
  };
}

// Covers: ADR-0110 Decision 一——按期公布金额的序列必须带币种；币种只在这一种上进载荷，费率序列不带。
test('published amount series carries a currency and only then', () => {
  ok(draftProblems(completeDraft({ kind: 'PUBLISHED_AMOUNT' })).some((line) => line.includes('币种')));
  ok(draftProblems(completeDraft({ kind: 'PUBLISHED_AMOUNT', currency: 'usd' })).some((line) => line.includes('币种')));
  deepEqual(draftProblems(completeDraft({ kind: 'PUBLISHED_AMOUNT', currency: 'USD' })), []);

  const payload = payloadOf(completeDraft({ kind: 'PUBLISHED_AMOUNT', currency: ' USD ' }));
  equal(payload.currency, 'USD');
  equal(payloadOf(completeDraft({ kind: 'FUEL_RATE', currency: 'USD' })).currency, undefined);
  equal(correctionDraftOf(record({ kind: 'PUBLISHED_AMOUNT', currency: 'USD' }), []).currency, 'USD');
});

// Covers: 预填抄全部期次（缺席的 endsAt / evidenceRef 变成空串好让输入框绑定），更正回指带
// 版本号与前版内容摘要作指纹（ADR-0108），对照版本默认就是被更正的那一版；版本号由系统排，依据留空。
test('更正预填抄该版全部期次并自动回指，版本号顺着最近一版往下排，依据留空强制人填', () => {
  const draft = correctionDraftOf(record(), [record(), record({ seriesVersion: 'v4', registeredAt: '2027-01-01T00:00:00Z' })]);
  equal(draft.seriesId, 'SYN-FX-USD');
  equal(draft.seriesVersion, 'v5');
  equal(draft.kind, 'EXCHANGE_RATE');
  equal(draft.sourceIdentifier, 'cfets-daily');
  deepEqual(draft.quoteBasis, { policyId: 'PP-FX', policyVersion: '2' });
  deepEqual(draft.periods, [
    { startsAt: '2026-08-01', endsAt: '2026-08-02', value: '7.10', evidenceRef: 'ev-1' },
    { startsAt: '2026-08-02', endsAt: '2026-08-03', value: '7.11', evidenceRef: '' },
  ]);
  deepEqual(draft.correction, {
    priorVersion: 'v3',
    priorFingerprint: 'sha256:content',
    basis: '',
  });
  equal(draft.compareWithVersion, 'v3');
});

// Covers: 目录行的种类不在封闭两格时不硬塞——留空让人重选，而不是把一个未知种类原样送回去。
test('更正预填遇到不认识的种类时留空而不硬塞', () => {
  const draft = correctionDraftOf(record({ kind: 'SOMETHING_NEW', quoteBasisId: undefined, quoteBasisVersion: undefined }), []);
  equal(draft.kind, '');
  equal(draft.quoteBasis, null);
});

// Covers: 空草稿的结构缺格逐条点名；完整草稿零问题。
test('空草稿逐条点名结构缺格，完整草稿零问题', () => {
  const problems = draftProblems(emptySeriesDraft());
  ok(problems.includes('请填名称'));
  ok(problems.includes('请填版本号'));
  ok(problems.includes('请选种类'));
  ok(problems.includes('请填数据来源'));
  ok(problems.some((line) => line.startsWith('第 1 期起点')));
  ok(problems.some((line) => line.startsWith('第 1 期数值')));
  deepEqual(draftProblems(completeDraft()), []);
});

// Covers: 汇率必须选口径（领域硬句「不接受未声明口径的裸汇率」的必然 400 那半），燃油不要口径。
test('汇率缺口径是结构缺格，燃油不要口径', () => {
  ok(draftProblems(completeDraft({ kind: 'EXCHANGE_RATE' })).some((line) => line.startsWith('汇率要选')));
  deepEqual(
    draftProblems(completeDraft({ kind: 'EXCHANGE_RATE', quoteBasis: { policyId: 'PP-FX', policyVersion: '2' } })),
    [],
  );
  deepEqual(draftProblems(completeDraft({ kind: 'FUEL_RATE', quoteBasis: null })), []);
});

// Covers: 取值只认十进制文本；指数记法在服务端 ParseDecimal 入口会被拒，所以本地就拦。
test('取值拒指数记法与非数字，接受带符号与小数', () => {
  const bad = completeDraft({ periods: [{ startsAt: '2026-08-01', endsAt: '', value: '1e3', evidenceRef: '' }] });
  ok(draftProblems(bad).some((line) => line.includes('数值只能是数字')));
  const good = completeDraft({
    periods: [
      { startsAt: '2026-08-01', endsAt: '2026-08-02', value: '-0.5', evidenceRef: '' },
      { startsAt: '2026-08-02', endsAt: '', value: '.25', evidenceRef: '' },
    ],
  });
  deepEqual(draftProblems(good), []);
});

// Covers: 更正的两条结构缺格——回指为空、依据为空、新版本号与被更正版本相同。
test('更正必须回指、写依据、且新版本号不同于被更正版本', () => {
  const draft = completeDraft({
    seriesVersion: 'v3',
    correction: { priorVersion: 'v3', priorFingerprint: '', basis: '' },
  });
  const problems = draftProblems(draft);
  ok(problems.some((line) => line.startsWith('请写更正理由')));
  ok(problems.includes('新版本号不能与被更正的版本相同'));
  const noPrior = completeDraft({ correction: { priorVersion: '', priorFingerprint: '', basis: 'x' } });
  ok(draftProblems(noPrior).includes('更正要指明是更正哪一版'));
});

// Covers: 领域规则**不在本地重写**——两期重叠、无上界不在末期，本地都是零命中；那是领域构造门
// 要答的，前端答了就是两处口径（票 04 红线）。
test('期次重叠与无上界不在末期不是本地问题——那是领域构造门的活', () => {
  const overlapping = completeDraft({
    periods: [
      { startsAt: '2026-08-01', endsAt: '', value: '0.12', evidenceRef: '' },
      { startsAt: '2026-08-01', endsAt: '2026-08-05', value: '0.13', evidenceRef: '' },
    ],
  });
  deepEqual(draftProblems(overlapping), []);
});

// Covers: 没写时区的日期与时刻按呈现时区算，写明时区的原样；册上的时刻写回表单再读出来是同一刻，带毫秒的不改写。
test('没写时区的按页面的时区算，写回表单不改变时刻', () => {
  equal(normalizeMoment(' 2026-08-01 '), '2026-08-01T00:00:00Z');
  configureDisplayTimeZone('Asia/Shanghai');
  try {
    equal(normalizeMoment('2026-08-01'), '2026-07-31T16:00:00Z');
    equal(normalizeMoment('2026-08-01 08:30'), '2026-08-01T00:30:00Z');
    equal(normalizeMoment('2026-08-01T08:00:00-05:00'), '2026-08-01T08:00:00-05:00');
    equal(momentDraftOf('2026-07-31T16:00:00Z'), '2026-08-01');
    equal(momentDraftOf('2026-08-01T00:00:00Z'), '2026-08-01 08:00');
    equal(momentDraftOf('2026-08-01T00:00:01.5Z'), '2026-08-01T00:00:01.5Z');
    equal(momentDraftOf(undefined), '');
  } finally {
    configureDisplayTimeZone('UTC');
  }
});

// Covers: 登下一期带上在用版本的全部期次，末期在新一期起点收住；漏了几期就排几行，数值都留空；不回指前版，对照取在用版。
test('登下一期接着在用的那一版，按公布周期排好漏登的几期', () => {
  const base = record({
    seriesId: 'SYN-FUEL', kind: 'FUEL_RATE', quoteBasisId: undefined, quoteBasisVersion: undefined, seriesVersion: 'v1',
    periods: [
      { startsAt: '2026-11-23T00:00:00Z', endsAt: '2026-11-30T00:00:00Z', value: '20.25' },
      { startsAt: '2026-11-30T00:00:00Z', value: '20.5', evidenceRef: 'ev-2' },
    ],
  });
  const weekly = { cadence: 'WEEKLY', graceDays: 0, timeZone: 'UTC' };
  const versions = [base, record({ seriesVersion: 'v2', registeredAt: '2026-08-05T00:00:00Z' })];
  const draft = nextPeriodDraftOf(base, versions, weekly, '2026-12-16T00:00:00Z');
  equal(draft.seriesVersion, 'v3');
  equal(draft.correction, null);
  deepEqual(draft.continues, { version: 'v1', carried: 2 });
  equal(draft.compareWithVersion, 'v1');
  deepEqual(draft.periods.map((period) => [period.startsAt, period.endsAt, period.value]), [
    ['2026-11-23', '2026-11-30', '20.25'],
    ['2026-11-30', '2026-12-07', '20.5'],
    ['2026-12-07', '2026-12-14', ''],
    ['2026-12-14', '', ''],
  ]);
  ok(!('correction' in payloadOf(draft)) && !('continues' in payloadOf(draft)));

  const unscheduled = nextPeriodDraftOf(base, [base], undefined, '2026-12-16T00:00:00Z');
  deepEqual(unscheduled.periods[2], { startsAt: '', endsAt: '', value: '', evidenceRef: '' });
  deepEqual(withPeriodStart(unscheduled.periods, 2, '2026-12-07').map((period) => period.endsAt), ['2026-11-30', '2026-12-07', '']);

  const bounded = nextPeriodDraftOf(record({ kind: 'PUBLISHED_AMOUNT', currency: 'USD' }), [], weekly, '2026-12-16T00:00:00Z');
  equal(bounded.periods[2].startsAt, '2026-08-03');
  // 上一段的止点是来源公布的，新一段改到明年才开始也不跟着走。
  equal(withPeriodStart(bounded.periods, 2, '2027-10-01')[1].endsAt, '2026-08-03');
  equal(bounded.currency, 'USD');
});

// Covers: 版本号只接「字母 + 数字」的写法，占用了的跳过；日期式的不猜。
test('版本号接着往下编，日期式的留空', () => {
  equal(nextVersionOf('v9', ['v9', 'v10']), 'v11');
  equal(nextVersionOf('r007', ['r007']), 'r008');
  equal(nextVersionOf('2026-12', ['2026-12']), '');
});

// Covers: 加一期从末期止点接；照下一期补上的止点跟着走，删掉那一期就空回去或改接再下一期；真止点与人改过的止点不动。
test('补上的止点跟着下一期走，真止点不动', () => {
  const at = (startsAt: string, endsAt: string) => ({ startsAt, endsAt, value: '1', evidenceRef: '' });
  equal(withPeriodAdded([at('2026-12-01', '2026-12-08')])[1].startsAt, '2026-12-08');
  deepEqual(withPeriodRemoved(withPeriodAdded([at('2026-10-01', '2027-01-15')]), 1), [at('2026-10-01', '2027-01-15')]);
  deepEqual(withPeriodRemoved([at('2026-12-01', '2026-12-08'), at('2026-12-08', '')], 0), [at('2026-12-08', '')]);
  equal(withPeriodStart([at('2026-12-01', '2026-12-08'), at('2026-12-08', '')], 1, '2026-12-09')[0].endsAt, '2026-12-08');

  const ends = (periods: ReturnType<typeof withPeriodAdded>) => periods.map((period) => period.endsAt);
  const two = withPeriodStart(withPeriodAdded([at('2026-12-01', '')]), 1, '2026-12-08');
  deepEqual(ends(two), ['2026-12-08', '']);
  deepEqual(ends(withPeriodStart(two, 1, '2026-12-09')), ['2026-12-09', '']);
  deepEqual(ends(withPeriodRemoved(two, 1)), ['']);
  deepEqual(ends(withPeriodStart(withPeriodEnd(two, 0, '2026-12-07'), 1, '2026-12-09')), ['2026-12-07', '']);
  const three = withPeriodStart(withPeriodAdded(two), 2, '2026-12-15');
  deepEqual(ends(withPeriodRemoved(three, 1)), ['2026-12-15', '']);
});

// Covers: 费率两期之间断开要提醒，按期公布的金额不用。
test('两期之间没有数值的那段提醒一句，旺季金额除外', () => {
  const periods = [
    { startsAt: '2026-08-01', endsAt: '2026-08-08', value: '20.25', evidenceRef: '' },
    { startsAt: '2026-08-10', endsAt: '', value: '20.5', evidenceRef: '' },
  ];
  const gap = draftCautions(completeDraft({ kind: 'FUEL_RATE', periods }));
  equal(gap.length, 1);
  ok(gap[0].includes('第 1 期到 2026-08-08 为止，第 2 期从 2026-08-10 才开始'));
  deepEqual(draftCautions(completeDraft({ kind: 'PUBLISHED_AMOUNT', periods })), []);
});

// Covers: 燃油费率填成小数、与上一期差十倍都提醒而不拦；带过来的几期不再问。
test('像是填错的数值提醒核对，不挡登记', () => {
  const decimal = completeDraft({ periods: [{ startsAt: '2026-08-01', endsAt: '', value: '0.2025', evidenceRef: '' }] });
  ok(draftCautions(decimal)[0].includes('要填 20.25'));
  deepEqual(draftProblems(decimal), []);
  deepEqual(draftCautions({ ...decimal, continues: { version: 'v1', carried: 1 } }), []);
});

// Covers: 可缺的键缺席而不是空串——服务端按键在场与否分辨「没有」，空串会被当成填了空的值。
test('草稿到载荷时可缺的键缺席而不是空串', () => {
  const payload = payloadOf(completeDraft());
  deepEqual(payload, {
    seriesId: 'SYN-PRC-FUEL',
    seriesVersion: 'v1',
    kind: 'FUEL_RATE',
    sourceIdentifier: 'src-a',
    periods: [{ startsAt: '2026-08-01T00:00:00Z', value: '0.12' }],
  });
  ok(!('quoteBasis' in payload));
  ok(!('correction' in payload));
  ok(!('compareWithVersion' in payload));
  ok(!('endsAt' in payload.periods[0]));
  ok(!('evidenceRef' in payload.periods[0]));
});

// Covers: 更正载荷带回指与前版内容摘要作指纹（有则原样带回，服务端不铸任何令牌顶替）；
// 口径与对照版本按有无在场；各格两端空白去掉。
test('更正载荷带回指与前版摘要作指纹，口径与对照版本按有无在场', () => {
  const draft = correctionDraftOf(record(), []);
  draft.seriesVersion = ' v4 ';
  draft.correction!.basis = ' 8 月 2 日那期抄错了 ';
  const payload = payloadOf(draft);
  equal(payload.seriesVersion, 'v4');
  deepEqual(payload.quoteBasis, { policyId: 'PP-FX', policyVersion: '2' });
  deepEqual(payload.correction, {
    priorVersion: 'v3',
    priorFingerprint: 'sha256:content',
    basis: '8 月 2 日那期抄错了',
  });
  equal(payload.compareWithVersion, 'v3');

  const noDigest = payloadOf(
    completeDraft({ correction: { priorVersion: 'v1', priorFingerprint: '', basis: 'b' } }),
  );
  ok(!('priorFingerprint' in noDigest.correction!));
});

// Covers: 载荷键与键的书写顺序无关、与内容有关——预览之后改一格，键就变，登记按钮才收得回。
test('载荷键与书写顺序无关、与任何一格内容有关', () => {
  const a: SeriesRegistrationPayload = {
    seriesId: 'S',
    seriesVersion: 'v1',
    kind: 'FUEL_RATE',
    sourceIdentifier: 'src',
    periods: [{ startsAt: '2026-08-01T00:00:00Z', value: '0.1' }],
  };
  const reordered: SeriesRegistrationPayload = {
    periods: [{ value: '0.1', startsAt: '2026-08-01T00:00:00Z' }],
    sourceIdentifier: 'src',
    kind: 'FUEL_RATE',
    seriesVersion: 'v1',
    seriesId: 'S',
  };
  equal(payloadKey(a), payloadKey(reordered));
  const changed: SeriesRegistrationPayload = { ...a, periods: [{ startsAt: '2026-08-01T00:00:00Z', value: '0.2' }] };
  notEqual(payloadKey(a), payloadKey(changed));
});
