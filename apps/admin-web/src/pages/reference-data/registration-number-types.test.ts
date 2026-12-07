import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { RegistrationNumberTypeReferenceRecord } from '../party/api';
import {
  adoptionCandidatesOf,
  adoptionPayloads,
  customTypePayload,
  customTypeProblem,
  deactivationPayload,
  effectiveTimePayload,
  layerShortWords,
  referenceCountriesOf,
  trialMatch,
  typeKeyOf,
  typeKeyParts,
  typeSourceOf,
  typeWriteAnswerOf,
  yearStartWallTime,
  type CustomTypeDraft,
} from './registration-number-types';

// 本文件钉「基础数据 › 注册号类型」的纯逻辑。参考配置与目录行的形状取后端 registrationNumberTypeReferenceBody 与
// registrationNumberTypeBody；全是合成国家码与合成格式。

const references: RegistrationNumberTypeReferenceRecord[] = [
  {
    reference: 'party-commercial/registration-number-types/XA@1',
    countryCode: 'XA',
    version: 1,
    title: '合成国家甲 第 1 版',
    source: '合成出处',
    types: [{ typeCode: 'SYN-ID', name: '合成注册号（旧名）', layer: 'IDENTITY', format: 'A[0-9]{4}', samples: ['A0001'] }],
  },
  {
    reference: 'party-commercial/registration-number-types/XA@2',
    countryCode: 'XA',
    version: 2,
    title: '合成国家甲 第 2 版',
    source: '合成出处',
    types: [
      { typeCode: 'SYN-TAX', name: '合成税号', layer: 'PROFILE', format: 'T[0-9]{4}', samples: [] },
      { typeCode: 'SYN-ID', name: '合成注册号', layer: 'IDENTITY', format: 'A[0-9]{4}', samples: ['A0002', 'A0003'] },
    ],
  },
  {
    reference: 'party-commercial/registration-number-types/XB@1',
    countryCode: 'XB',
    version: 1,
    title: '合成国家乙',
    source: '合成出处',
    types: [{ typeCode: 'SYN-B', name: '合成乙号', layer: 'IDENTITY', format: 'B[0-9]{2}', samples: ['B01'] }],
  },
];

// Covers: 两层在页面上的叫法；集外的层原样显。
test('两层的叫法', () => {
  equal(layerShortWords('IDENTITY'), '公司注册号');
  equal(layerShortWords('PROFILE'), '税号等登记号');
  equal(layerShortWords('SOMETHING_ELSE'), 'SOMETHING_ELSE');
});

// Covers: 一类是采用的还是自己登的，看依据格是不是参考配置的引用串；采用的带出是第几版，自己登的原样带出来源单据。
test('来源的判读', () => {
  deepEqual(typeSourceOf('REFCFG-1:party-commercial/registration-number-types/CN@2'), {
    adopted: true,
    words: '产品参考表（第 2 版）',
    detail: 'party-commercial/registration-number-types/CN@2',
  });
  deepEqual(typeSourceOf('SYN-BASIS-REGNO-01'), { adopted: false, words: '本公司自己登记', detail: 'SYN-BASIS-REGNO-01' });
});

// Covers: 参考表里的候选——只取选中的国家；同一类几版都有时取最高版（名称与引用串都随那一版）；公司注册号排在税号前面；
// 没带样例的类型样例缺席。覆盖的国家去重、按码排。
test('采用候选取最新一版', () => {
  const candidates = adoptionCandidatesOf(references, 'XA');
  deepEqual(
    candidates.map((candidate) => [candidate.typeCode, candidate.name, candidate.reference, candidate.sample]),
    [
      ['SYN-ID', '合成注册号', 'party-commercial/registration-number-types/XA@2', 'A0002'],
      ['SYN-TAX', '合成税号', 'party-commercial/registration-number-types/XA@2', undefined],
    ],
  );
  deepEqual(adoptionCandidatesOf(references, 'XC'), []);
  deepEqual(referenceCountriesOf(references), ['XA', 'XB']);
});

// Covers: 采用的载荷——勾中的各登一笔修订 1，只带国家、类型代码、引用串与生效时间，名称、层、格式、依据一格都不带
// （带了服务端拒）；目录里已有的即使被勾上也不登。
test('采用的载荷', () => {
  const candidates = adoptionCandidatesOf(references, 'XA');
  const effectiveFrom = '2026-12-03T00:00:00Z';
  const payloads = adoptionPayloads(candidates, new Set(['SYN-ID', 'SYN-TAX']), new Set([typeKeyOf('XA', 'SYN-TAX')]), effectiveFrom);
  deepEqual(payloads, [
    { countryCode: 'XA', typeCode: 'SYN-ID', revision: 1, adopt: 'party-commercial/registration-number-types/XA@2', effectiveFrom },
  ]);
  deepEqual(adoptionPayloads(candidates, new Set(), new Set(), effectiveFrom), []);
  deepEqual(typeKeyParts(typeKeyOf('XA', 'SYN-ID')), { countryCode: 'XA', typeCode: 'SYN-ID' });
});

const draft: CustomTypeDraft = { countryCode: 'XA', typeCode: 'SYN-BIZ', name: '合成商业登记号', layer: 'IDENTITY', format: '[0-9]{8}', basis: 'SYN-BASIS-01' };

// Covers: 自己登记的草稿检查——缺哪一格说哪一格；类型代码不许有空格；格式写不成正则当场说；都行交回 null。
test('自己登记的草稿检查', () => {
  equal(customTypeProblem(draft), null);
  ok(customTypeProblem({ ...draft, countryCode: '' })?.includes('国家'));
  ok(customTypeProblem({ ...draft, typeCode: ' ' })?.includes('类型代码'));
  ok(customTypeProblem({ ...draft, typeCode: 'SYN BIZ' })?.includes('空格'));
  ok(customTypeProblem({ ...draft, name: '' })?.includes('名称'));
  ok(customTypeProblem({ ...draft, layer: '' })?.includes('用在哪'));
  ok(customTypeProblem({ ...draft, format: '' })?.includes('格式'));
  ok(customTypeProblem({ ...draft, format: '[0-9' })?.includes('正则'));
  ok(customTypeProblem({ ...draft, basis: ' ' })?.includes('来源单据'));
});

// Covers: 试号按整串匹配——多一位少一位都不合；号或格式空着、格式写不成正则时不下结论。
test('拿一个号试格式', () => {
  equal(trialMatch('[0-9]{8}', '12345678'), 'matches');
  equal(trialMatch('[0-9]{8}', '123456789'), 'differs');
  equal(trialMatch('[0-9]{8}', 'X12345678'), 'differs');
  equal(trialMatch('A|B[0-9]', 'B7'), 'matches');
  equal(trialMatch('A|B[0-9]', 'AB7'), 'differs');
  equal(trialMatch('[0-9]{8}', ''), 'untested');
  equal(trialMatch('', '12345678'), 'untested');
  equal(trialMatch('[0-9', '12345678'), 'untested');
});

// Covers: 自己登记与更正的载荷——各格去首尾空白，修订号由调用方给（登记是 1，更正是册上最新加一），不带 adopt；
// 停用的修订号是册上最新加一。
test('自己登记、更正与停用的载荷', () => {
  const effectiveFrom = '2026-12-03T00:00:00Z';
  deepEqual(customTypePayload({ ...draft, name: ' 合成商业登记号 ', format: ' [0-9]{8} ' }, 1, effectiveFrom), {
    countryCode: 'XA',
    typeCode: 'SYN-BIZ',
    revision: 1,
    name: '合成商业登记号',
    layer: 'IDENTITY',
    format: '[0-9]{8}',
    basis: 'SYN-BASIS-01',
    effectiveFrom,
  });
  equal(customTypePayload(draft, 3, effectiveFrom).revision, 3);
  deepEqual(deactivationPayload({ countryCode: 'XA', typeCode: 'SYN-BIZ', revision: 2 }, ' SYN-BASIS-RETIRE ', effectiveFrom), {
    countryCode: 'XA',
    typeCode: 'SYN-BIZ',
    revision: 3,
    basis: 'SYN-BASIS-RETIRE',
    at: effectiveFrom,
  });
});

// Covers: 只改生效时间——采用的那一类照原来那一版参考配置再采用一次，名称、层、格式、依据一格不带；自己登的把册上四格
// 原样带上、来源单据另给；两种都是册上最新修订加一。「今年 1 月 1 日」取墙钟的年。
test('只改生效时间的载荷', () => {
  const effectiveFrom = '2026-01-01T00:00:00Z';
  const adopted = {
    countryCode: 'XA', typeCode: 'SYN-ID', revision: 1, typeName: '合成注册号', layer: 'IDENTITY', formatPattern: 'A[0-9]{4}',
    basis: 'REFCFG-1:party-commercial/registration-number-types/XA@2',
  };
  deepEqual(effectiveTimePayload(adopted, effectiveFrom, '不该带上的依据'), {
    countryCode: 'XA', typeCode: 'SYN-ID', revision: 2, effectiveFrom, adopt: 'party-commercial/registration-number-types/XA@2',
  });
  const custom = { ...adopted, typeCode: 'SYN-BIZ', revision: 3, basis: 'SYN-BASIS-01' };
  deepEqual(effectiveTimePayload(custom, effectiveFrom, ' SYN-BASIS-02 '), {
    countryCode: 'XA', typeCode: 'SYN-BIZ', revision: 4, effectiveFrom, name: '合成注册号', layer: 'IDENTITY', format: 'A[0-9]{4}', basis: 'SYN-BASIS-02',
  });
  equal(yearStartWallTime('2026-12-03T01:57'), '2026-01-01T00:00');
});

// Covers: 写口答复的话——登记、停用、原样重放算落定；冲突、未找到、未受理不算，未受理把服务端那句原因带上；无权、没形成
// 答案、请求没到各说各的；不认识的结果如实说。
test('写口答复的话', () => {
  const outcome = (name: string, cause?: string) =>
    typeWriteAnswerOf({ kind: 'outcome', status: 200, body: { outcome: name, ...(cause ? { cause } : {}) } }, '登记');
  equal(outcome('REGISTERED').landed, true);
  equal(outcome('DEACTIVATED').landed, true);
  equal(outcome('ALREADY_REGISTERED').landed, true);
  equal(outcome('ALREADY_REGISTERED').tone, 'info');
  equal(outcome('CONTENT_CONFLICT').landed, false);
  equal(outcome('NOT_FOUND').landed, false);
  const refused = outcome('NOT_ACCEPTED', '修订必须连续：册上最新为 2，收到 5');
  equal(refused.landed, false);
  ok(refused.words.includes('修订必须连续'));
  ok(outcome('SOMETHING_ELSE').words.includes('SOMETHING_ELSE'));

  ok(typeWriteAnswerOf({ kind: 'notGranted' }, '采用').words.startsWith('采用：没有授予'));
  equal(typeWriteAnswerOf({ kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' }, '停用').words.includes('NO_ANSWER_FORMED'), false);
  ok(typeWriteAnswerOf({ kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST', detail: '未知层' }, '登记').words.includes('未知层'));
  ok(typeWriteAnswerOf({ kind: 'transport', message: 'ECONNREFUSED' }, '登记').words.includes('没有到达'));
});
