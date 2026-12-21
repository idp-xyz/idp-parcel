import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { DocumentNumberingReadBody, DocumentTypeRecord } from './api';
import {
  countRuleRows,
  dateZoneOf,
  documentTypeAreaOf,
  documentTypeNameOf,
  effectiveFromProblem,
  failureWords,
  filterRuleRows,
  contextNoteOf,
  nextMonthStartWallTime,
  numberingZoneStateOf,
  periodWords,
  previewViewOf,
  registrantWords,
  ruleExtrasWords,
  ruleHistoryOf,
  ruleRegistrationAnswerOf,
  ruleRowsOf,
  scrambleSecretGenerationAnswerOf,
  scrambleSecretRules,
  scrambleSecretShortWords,
  scrambleSecretStateOf,
  startSequenceFrom,
  startSequenceProblem,
  templateProblem,
  templateReading,
  templateSegmentsOf,
  timeZoneHistoryOf,
  timeZoneOptionsOf,
  timeZoneRegistrationAnswerOf,
  usageViewOf,
  wallTimeIn,
  zoneWords,
} from './rows';

// 本文件钉「设置 → 编号规则 → 单据编号」页的纯逻辑：格式读给人听、行与来源、日期时区那一句、历次版本的处境、表单的本地检查与
// 各口答复的话。答复形状取 docnumberhttp 包注释的契约。

const at = '2026-11-02T08:00:00Z';

function typeRecord(overrides: Partial<DocumentTypeRecord> = {}): DocumentTypeRecord {
  return {
    documentType: 'SHIPMENT',
    defaultTemplate: 'P{yyyy}{mm}{dd}{seq:6}',
    source: 'PRODUCT_DEFAULT',
    template: 'P{yyyy}{mm}{dd}{seq:6}',
    resetPeriod: 'DAILY',
    dateTimeZone: { source: 'TENANT_NUMBERING_TIME_ZONE', numberingTimeZoneStatus: 'CONFIGURED', numberingTimeZone: 'Asia/Shanghai' },
    sample: 'P20261102000001',
    versions: [],
    ...overrides,
  };
}

function readBody(overrides: Partial<DocumentNumberingReadBody> = {}): DocumentNumberingReadBody {
  return {
    outcome: 'DOCUMENT_NUMBERING_READ',
    at,
    numberingTimeZone: { status: 'CONFIGURED', timeZone: 'Asia/Shanghai', effectiveFrom: '2026-01-01T00:00:00Z' },
    numberingTimeZoneVersions: [],
    documentTypes: [typeRecord()],
    ...overrides,
  };
}

// Covers: 十一类单据都有业务叫法，委托的号叫「运单号」（ADR-0355 决定十一）；词典没有的类型如实露码、不冒充中文。
test('单据类型的叫法：十一类都有，查不到的如实标出', () => {
  for (const code of [
    'SHIPMENT',
    'CUSTOMER_STATEMENT',
    'STATEMENT_DISPUTE',
    'AUDITED_PAYABLE',
    'EXCEPTION_CASE',
    'CLAIM',
    'CUSTOMS_CASE',
    'DELIVERY_PRE_ADVICE',
    'DELIVERY_HANDOVER_NOTE',
    'BOOKING',
    'TRANSPORT_COMMISSION',
  ]) {
    const name = documentTypeNameOf(code);
    ok(name.known, `${code} 没有叫法`);
    equal(/[A-Za-z]/.test(name.name + name.numberName), false, `${code} 的叫法含英文`);
  }
  equal(documentTypeNameOf('SHIPMENT').numberName, '运单号');
  equal(documentTypeAreaOf('BOOKING'), '运输');
  equal(documentTypeAreaOf('NEW_KIND'), '');
  deepEqual(documentTypeNameOf('NEW_KIND'), { name: 'NEW_KIND', numberName: '单据号', known: false });
});

// Covers: 格式拆成字面与部件读给人听；相邻日期部件并成一组；没写位数的加扰流水按平台的 6 位读；认不出的部件原样露出、不判错。
test('格式读给人听', () => {
  equal(templateReading('P{yyyy}{mm}{dd}{seq:6}'), 'P · 年 月 日 · 6 位流水');
  equal(templateReading('STMT-{yyyy}{mm}-{seq:5}'), 'STMT- · 年 月 · - · 5 位流水');
  equal(templateReading('S{yy}{mm}{seqx}'), 'S · 年（两位） 月 · 6 位加扰流水');
  equal(templateReading('Q{q}-{seq}'), 'Q · 季 · - · 流水');
  const segments = templateSegmentsOf('A{nope}{seq:3}');
  deepEqual(segments[1], { kind: 'token', raw: '{nope}', label: '{nope}', date: false, known: false });
  deepEqual(templateSegmentsOf(''), []);
  // 随开立方取值的部件：知道是哪类单据就说准是谁的代码，不知道时用通用叫法。
  equal(templateReading('IN-{site}-{owner}-{seq:4}{check}', 'INBOUND_PRE_ADVICE'), 'IN- · 仓代码 · - · 货主代码 · - · 4 位流水 · 校验位');
  equal(templateReading('HN-{site}-{seq:4}', 'DELIVERY_HANDOVER_NOTE'), 'HN- · 网点代码 · - · 4 位流水');
  equal(templateReading('HN-{site}-{seq:4}'), 'HN- · 网点或仓代码 · - · 4 位流水');
});

// Covers: 用量——周期键读成人话；本期的行标出并给下一个流水（不到起始流水就从起始流水起）；列表那一格的短话。
test('用到哪儿了', () => {
  equal(periodWords('20261102'), '2026-11-02');
  equal(periodWords('202611'), '2026-11');
  equal(periodWords('2026Q4'), '2026 年第 4 季');
  equal(periodWords('2026'), '2026 年');
  equal(periodWords(''), '不分周期');

  const none = usageViewOf(typeRecord({ currentPeriod: '20261102', usage: [] }));
  equal(none.short, '本期未出号');
  deepEqual(none.rows, []);
  equal(none.idleNote, '本期（2026-11-02）还没出号，第一个号用流水 1。');
  equal(usageViewOf(typeRecord({ currentPeriod: '', startSequence: 800, usage: [] })).idleNote, '还没出过号，第一个号用流水 800。');

  const single = usageViewOf(
    typeRecord({
      currentPeriod: '20261102',
      usage: [
        { period: '20261102', series: [], lastSequence: 17, lastNumber: 'P20261102000017', lastIssuedAt: '2026-11-02T07:00:00Z' },
        { period: '20261101', series: [], lastSequence: 40, lastIssuedAt: '2026-11-01T09:00:00Z' },
      ],
    }),
  );
  equal(single.short, '本期到 17');
  equal(single.idleNote, '');
  deepEqual(
    single.rows.map((row) => [row.periodWords, row.current, row.lastSequence, row.nextSequence, row.lastNumber]),
    [
      ['2026-11-02', true, 17, 18, 'P20261102000017'],
      ['2026-11-01', false, 40, undefined, undefined],
    ],
  );

  // 起始流水比已到的流水大：下一个从起始流水起。
  const jumped = usageViewOf(
    typeRecord({ currentPeriod: '20261102', startSequence: 5000, usage: [{ period: '20261102', series: [], lastSequence: 17, lastIssuedAt: at }] }),
  );
  equal(jumped.rows[0].nextSequence, 5000);

  const split = usageViewOf(
    typeRecord({
      documentType: 'INBOUND_PRE_ADVICE',
      template:'SYN-{site}{owner}{yyyy}{mm}{seq:6}',
      currentPeriod: '202611',
      usage: [
        { period: '202611', series: [{ token: 'site', value: 'SYN-WH-A' }, { token: 'owner', value: 'SYN-OWNER-1' }], lastSequence: 3, lastIssuedAt: at },
        { period: '202611', series: [{ token: 'site', value: 'SYN-WH-B' }, { token: 'owner', value: 'SYN-OWNER-1' }], lastSequence: 9, lastIssuedAt: at },
      ],
    }),
  );
  equal(split.short, '本期 2 条号段');
  equal(split.rows[0].seriesWords, '仓 SYN-WH-A，货主 SYN-OWNER-1');

  // 单据编号时区未配置：读口答不出本期，行里都不标本期。
  const unknown = usageViewOf(typeRecord({ usage: [{ period: '20261102', series: [], lastSequence: 17, lastIssuedAt: at }] }));
  equal(unknown.periodKnown, false);
  equal(unknown.rows[0].current, false);
  equal(unknown.short, '最近到 17');
  equal(usageViewOf(typeRecord()).short, '—');
});

// Covers: 起始流水与校验位——读口没带这两格时按 1 与不带读；版本上凑成一句短话；起始流水框的本地检查。
test('起始流水与校验位', () => {
  const [plain] = ruleRowsOf(readBody());
  equal(plain.startSequence, 1);
  equal(plain.checkAlgorithm, 'NONE');
  deepEqual(plain.contextTokens, []);
  const [custom] = ruleRowsOf(
    readBody({ documentTypes: [typeRecord({ startSequence: 5000, checkAlgorithm: 'MOD10', context: [{ token: 'owner', sample: 'CUST01' }] })] }),
  );
  equal(custom.startSequence, 5000);
  equal(custom.checkAlgorithm, 'MOD10');
  deepEqual(custom.contextTokens, [{ token: 'owner', sample: 'CUST01' }]);

  equal(ruleExtrasWords(1, 'NONE'), '');
  equal(ruleExtrasWords(5000, 'NONE'), '流水从 5000 数起');
  equal(ruleExtrasWords(5000, 'MOD11'), '流水从 5000 数起，校验位 模 11');

  equal(startSequenceFrom(' 5000 '), 5000);
  equal(startSequenceFrom('0'), null);
  equal(startSequenceFrom('1.5'), null);
  equal(startSequenceFrom(''), null);
  equal(startSequenceFrom('1000000000000'), null);
  equal(startSequenceProblem('1'), null);
  equal(startSequenceProblem('-3'), '填 1 到 999999999999 之间的整数');

  // 起始流水不是 1 时，「流水重排」那一句照它说，不再说「从 1 起」。
  equal(custom.reset.sentence, '流水每天从 5000 起重新数');
  equal(plain.reset.sentence, '流水每天从 1 起重新数');
  const continuous = ruleRowsOf(readBody({ documentTypes: [typeRecord({ resetPeriod: 'CONTINUOUS', startSequence: 800 })] }))[0];
  equal(continuous.reset.sentence, '流水从 800 起一直往下数，不重排');
});

// Covers: 预览里关于开立方代码的话——占位是哪几个；服务端带回余量时说出真代码最长几个字符，两种代码说合计。
test('开立方代码的占位与余量', () => {
  equal(contextNoteOf([], 24), '');
  equal(contextNoteOf([{ word: '网点', sample: 'SITE01' }], undefined), '样例里的 SITE01 是占位，开立时换成这张单据的网点的代码。');
  equal(
    contextNoteOf([{ word: '客户账户', sample: 'CUST01' }], 22),
    '样例里的 CUST01 是占位，开立时换成这张单据的客户账户的代码。号有长度上限：按这个格式，客户账户代码最长能有 22 个字符；代码更长的那张单据开不出来，届时会提示回这里把格式改短。',
  );
  ok(
    contextNoteOf(
      [
        { word: '仓', sample: 'SITE01' },
        { word: '货主', sample: 'CUST01' },
      ],
      20,
    ).endsWith('仓代码与货主代码合计最长能有 20 个字符；代码更长的那张单据开不出来，届时会提示回这里把格式改短。'),
  );
  const rendered = previewViewOf(
    { kind: 'outcome', status: 200, body: { outcome: 'PREVIEW_RENDERED', sample: 'PA-SITE01-001', timeZone: 'Asia/Shanghai', at, resetPeriod: 'DAILY', overlaps: [], contextRoom: 33 } },
    300,
  );
  ok(rendered.kind === 'sample' && rendered.contextRoom === 33 && rendered.reset.sentence === '流水每天从 300 起重新数');
});

// Covers: 读口答复成行；来源、重置与样例照搬；筛选按来源与检索词（检索认单据名、号名、样例与格式读法）。
test('行与筛选', () => {
  const body = readBody({
    documentTypes: [
      typeRecord(),
      typeRecord({
        documentType: 'CUSTOMER_STATEMENT',
        source: 'TENANT_RULE',
        template: 'ST{yyyy}{mm}{seq:4}',
        effectiveFrom: '2026-10-01T00:00:00Z',
        resetPeriod: 'MONTHLY',
        dateTimeZone: { source: 'ISSUER_BUSINESS_TIME_ZONE', numberingTimeZoneStatus: 'CONFIGURED', numberingTimeZone: 'Asia/Shanghai' },
        sample: 'ST2026110001',
      }),
    ],
  });
  const rows = ruleRowsOf(body);
  equal(rows[0].type.name, '运单');
  equal(rows[0].reset.short, '按日');
  equal(rows[1].reset.short, '按月');
  equal(filterRuleRows(rows, { search: '', source: 'TENANT_RULE' }).length, 1);
  equal(filterRuleRows(rows, { search: '对账单号', source: 'ALL' })[0].code, 'CUSTOMER_STATEMENT');
  equal(filterRuleRows(rows, { search: 'p2026', source: 'ALL' })[0].code, 'SHIPMENT');
  equal(filterRuleRows(rows, { search: '流水', source: 'PRODUCT_DEFAULT' }).length, 1);
  deepEqual(countRuleRows(rows), { total: 2, tenantRule: 1, productDefault: 1, withoutNumber: 0 });
});

// Covers: 日期所用时区——开立方没有业务时区的类型在单据编号时区未配置时「不带号」（ADR-0355 决定七）；开立方有业务时区的
// 说清是网点还是结算账户，未配置时不算整类不带号。
test('日期所用时区那一句', () => {
  const tenantMissing = dateZoneOf(typeRecord({ dateTimeZone: { source: 'TENANT_NUMBERING_TIME_ZONE', numberingTimeZoneStatus: 'NOT_CONFIGURED' } }));
  equal(tenantMissing.withoutNumber, true);
  equal(tenantMissing.short, '单据编号时区未配置');
  ok(tenantMissing.sentence.includes('不带单据号'));

  const issuer = dateZoneOf(
    typeRecord({
      documentType: 'DELIVERY_PRE_ADVICE',
      dateTimeZone: { source: 'ISSUER_BUSINESS_TIME_ZONE', numberingTimeZoneStatus: 'NOT_CONFIGURED' },
    }),
  );
  equal(issuer.withoutNumber, false);
  equal(issuer.short, '网点的业务时区');
  equal(dateZoneOf(typeRecord({ documentType: 'CUSTOMER_STATEMENT', dateTimeZone: { source: 'ISSUER_BUSINESS_TIME_ZONE', numberingTimeZoneStatus: 'CONFIGURED', numberingTimeZone: 'UTC' } })).short, '结算账户的业务时区');
  for (const settled of ['STATEMENT_DISPUTE', 'AUDITED_PAYABLE']) {
    equal(dateZoneOf(typeRecord({ documentType: settled, dateTimeZone: { source: 'ISSUER_BUSINESS_TIME_ZONE', numberingTimeZoneStatus: 'CONFIGURED', numberingTimeZone: 'UTC' } })).short, '结算账户的业务时区');
  }
  equal(dateZoneOf(typeRecord({ documentType: 'LATER_KIND', dateTimeZone: { source: 'ISSUER_BUSINESS_TIME_ZONE', numberingTimeZoneStatus: 'CONFIGURED', numberingTimeZone: 'UTC' } })).short, '开立方的业务时区');

  const rows = ruleRowsOf(
    readBody({
      numberingTimeZone: { status: 'NOT_CONFIGURED' },
      documentTypes: [typeRecord({ sample: undefined, dateTimeZone: { source: 'TENANT_NUMBERING_TIME_ZONE', numberingTimeZoneStatus: 'NOT_CONFIGURED' } })],
    }),
  );
  equal(countRuleRows(rows).withoutNumber, 1);
});

// Covers: 历次版本新的在上、最底下垫产品默认；此刻生效 / 未生效 / 已替代与服务端同一判法（生效时刻不晚于此刻的最后一版）。
test('历次规则版本的处境', () => {
  const record = typeRecord({
    source: 'TENANT_RULE',
    template: 'B{yyyy}{mm}{dd}{seq:5}',
    versions: [
      { template: 'A{yyyy}{mm}{dd}{seq:5}', effectiveFrom: '2026-09-01T00:00:00Z', registeredBy: 'OPERATOR/https://issuer.example#ops-1', registeredAt: '2026-08-30T00:00:00Z' },
      { template: 'B{yyyy}{mm}{dd}{seq:5}', effectiveFrom: '2026-10-01T00:00:00Z', registeredBy: 'OPERATOR/https://issuer.example#ops-1', registeredAt: '2026-09-30T00:00:00Z' },
      { template: 'C{yyyy}{mm}{dd}{seq:5}', effectiveFrom: '2026-12-01T00:00:00Z', registeredBy: 'OPERATOR/https://issuer.example#ops-2', registeredAt: '2026-11-01T00:00:00Z' },
    ],
  });
  const history = ruleHistoryOf(record, at);
  deepEqual(
    history.map((entry) => [entry.template[0], entry.standing]),
    [
      ['C', 'NOT_YET_EFFECTIVE'],
      ['B', 'IN_FORCE'],
      ['A', 'SUPERSEDED'],
      ['P', 'SUPERSEDED'],
    ],
  );
  equal(history[3].productDefault, true);
  equal(history[1].extras, '');
  const tuned = ruleHistoryOf(typeRecord({ versions: [{ ...record.versions[0], startSequence: 5000, checkAlgorithm: 'LUHN' }] }), at);
  equal(tuned[0].extras, '流水从 5000 数起，校验位 Luhn');

  // 本公司登的版本都还没到生效时刻：产品默认此刻生效。
  const future = ruleHistoryOf(typeRecord({ versions: [record.versions[2]] }), at);
  deepEqual(future.map((entry) => entry.standing), ['NOT_YET_EFFECTIVE', 'IN_FORCE']);
});

// Covers: 单据编号时区——已配置答中文名；未配置但已登了将来才生效的一版，如实说出那一版。
test('单据编号时区此刻的处境', () => {
  const configured = numberingZoneStateOf(readBody());
  equal(configured.configured, true);
  equal(configured.currentZone, 'Asia/Shanghai');
  ok(configured.current && configured.current !== '');

  const upcoming = numberingZoneStateOf(
    readBody({
      numberingTimeZone: { status: 'NOT_CONFIGURED' },
      numberingTimeZoneVersions: [{ timeZone: 'Asia/Shanghai', effectiveFrom: '2026-12-01T00:00:00Z', registeredBy: 'x', registeredAt: at }],
    }),
  );
  deepEqual(upcoming, { configured: false, upcoming: { zone: 'Asia/Shanghai', effectiveFrom: '2026-12-01T00:00:00Z' } });
  deepEqual(numberingZoneStateOf(readBody({ numberingTimeZone: { status: 'NOT_CONFIGURED' } })), { configured: false });

  const history = timeZoneHistoryOf(
    [
      { timeZone: 'UTC', effectiveFrom: '2026-01-01T00:00:00Z', registeredBy: 'x', registeredAt: at },
      { timeZone: 'Asia/Shanghai', effectiveFrom: '2026-06-01T00:00:00Z', registeredBy: 'x', registeredAt: at },
    ],
    at,
  );
  deepEqual(history.map((entry) => [entry.timeZone, entry.standing]), [
    ['Asia/Shanghai', 'IN_FORCE'],
    ['UTC', 'SUPERSEDED'],
  ]);
});

// Covers: 登记人——受控登记命令不露命令名；操作者登了姓名示姓名，没登取短名。
test('登记人的叫法', () => {
  equal(registrantWords('CONTROLLED-CLI/parcel-document-numbering-register'), '受控登记命令');
  equal(registrantWords('OPERATOR/https://dex.example/dex#syn-operator-1'), 'syn-operator-1');
  const names = new Map([['https://dex.example/dex#syn-operator-1', '合成姓名甲']]);
  equal(registrantWords('OPERATOR/https://dex.example/dex#syn-operator-1', names), '合成姓名甲');
  equal(registrantWords('OPERATOR/https://dex.example/dex#syn-operator-2', names), 'syn-operator-2');
});

// Covers: 表单本地只拦「没填」「与此刻相同」「时刻写不成」三样；格式合不合法交给预览口。只改起始流水或校验位也算改了。
test('表单的本地检查', () => {
  const current = { template: 'P{seq}', startSequence: 1, checkAlgorithm: 'NONE' as const };
  equal(templateProblem({ ...current, template: '  ' }, current), '格式还是空的：至少要有一段流水号');
  equal(templateProblem({ ...current }, current), '格式、起始流水与校验位都和此刻用的一样，不用再登记');
  equal(templateProblem({ ...current, template: 'P{nope' }, current), null);
  equal(templateProblem({ ...current, startSequence: 5000 }, current), null);
  equal(effectiveFromProblem('', null), '填从什么时候起用');
  equal(effectiveFromProblem('2026-13-01T00:00', null), '时刻写法不对');
  equal(effectiveFromProblem('2026-12-01T00:00', '2026-11-30T16:00:00Z'), null);
});

// Covers: 墙钟按给定时区算，下月 1 日零点跨年进位。
test('墙钟与下月初', () => {
  const instant = new Date('2026-12-31T17:30:00Z');
  equal(wallTimeIn(instant, 'Asia/Shanghai'), '2027-01-01T01:30');
  equal(wallTimeIn(instant, 'UTC'), '2026-12-31T17:30');
  equal(nextMonthStartWallTime(instant, 'UTC'), '2027-01-01T00:00');
  equal(nextMonthStartWallTime(instant, 'Asia/Shanghai'), '2027-02-01T00:00');
});

// Covers: 预览三种答复各说各的话；拒因经词典译中文（含跨周期自撞），重叠照搬；没形成答案时不露码。
test('预览答复的话', () => {
  const sample = previewViewOf({
    kind: 'outcome',
    status: 200,
    body: {
      outcome: 'PREVIEW_RENDERED',
      sample: 'X202612000001',
      timeZone: 'Asia/Shanghai',
      at: '2026-12-01T00:00:00+08:00',
      resetPeriod: 'MONTHLY',
      overlaps: [{ source: 'PRODUCT_DEFAULT', template: 'P{yyyy}{mm}{dd}{seq:6}' }],
    },
  });
  equal(sample.kind, 'sample');
  if (sample.kind === 'sample') {
    equal(sample.reset.short, '按月');
    equal(sample.overlaps.length, 1);
  }

  const rejected = previewViewOf({ kind: 'outcome', status: 200, body: { outcome: 'PREVIEW_REJECTED', reason: 'TEMPLATE_REPEATS_ACROSS_PERIODS' } });
  equal(rejected.kind, 'rejected');
  if (rejected.kind === 'rejected') {
    ok(rejected.words.includes('不同周期'));
    equal(/[A-Z]{3,}/.test(rejected.words), false);
  }

  const noZone = previewViewOf({ kind: 'outcome', status: 200, body: { outcome: 'NUMBERING_TIME_ZONE_NOT_CONFIGURED', resetPeriod: 'DAILY' } });
  deepEqual(noZone, { kind: 'noZone', reset: { short: '按日', sentence: '流水每天从 1 起重新数' } });

  const failed = previewViewOf({ kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' });
  equal(failed.kind, 'failed');
  if (failed.kind === 'failed') {
    equal(failed.words.includes('NO_ANSWER_FORMED'), false);
    deepEqual(failed.technical, [
      { label: 'HTTP 状态', value: '500' },
      { label: '问题码', value: 'NO_ANSWER_FORMED' },
    ]);
  }
});

// Covers: 登记口答复——新登、已在册、生效时刻被占三种业务答案，与 400 拒因、无权、未配置的话；码不进句子。
test('登记答复的话', () => {
  const shipment = documentTypeNameOf('SHIPMENT');
  const version = { documentType: 'SHIPMENT', template: 'W{yyyy}{mm}{dd}{seq:6}', effectiveFrom: '2026-12-01T00:00:00Z', registeredBy: 'x', registeredAt: at };
  const registered = ruleRegistrationAnswerOf({ kind: 'outcome', status: 201, body: { outcome: 'VERSION_REGISTERED', version } }, shipment);
  equal(registered.landed, true);
  ok(registered.words.includes('新开立的运单按新格式出运单号'));
  equal(ruleRegistrationAnswerOf({ kind: 'outcome', status: 200, body: { outcome: 'VERSION_EXISTING', version } }, shipment).landed, true);
  const taken = ruleRegistrationAnswerOf({ kind: 'outcome', status: 200, body: { outcome: 'EFFECTIVE_FROM_TAKEN', version } }, shipment);
  equal(taken.landed, false);
  ok(taken.words.includes('换一个生效时刻'));

  const refused = ruleRegistrationAnswerOf({ kind: 'callerProblem', status: 400, code: 'SCRAMBLE_SECRET_NOT_CONFIGURED' }, shipment);
  equal(refused.landed, false);
  ok(refused.words.includes('加扰密钥'));
  deepEqual(refused.technical[1], { label: '问题码', value: 'SCRAMBLE_SECRET_NOT_CONFIGURED' });

  ok(failureWords({ kind: 'notGranted' }, '登记新格式').startsWith('登记新格式：没有授予'));
  ok(failureWords({ kind: 'unconfigured' }, '读取').includes('接入渠道尚未配置'));

  const zone = timeZoneRegistrationAnswerOf({
    kind: 'outcome',
    status: 201,
    body: { outcome: 'VERSION_REGISTERED', version: { timeZone: 'Asia/Shanghai', effectiveFrom: '2026-01-01T00:00:00Z', registeredBy: 'x', registeredAt: at } },
  });
  equal(zone.landed, true);
  ok(zone.words.includes('不补号'));
  ok(timeZoneRegistrationAnswerOf({ kind: 'callerProblem', status: 400, code: 'TIME_ZONE_NOT_RECOGNIZED' }).words.includes('认不出这个时区名'));
});

// Covers: 加扰密钥的状态——读口带了这一格才算知道：没生成、已生成（带登记人与时刻）各一态；读口没带（老后端）是不知道，
// 不当成没生成，免得摆出一个那样的后端上并不存在的「生成」入口。页头短词三态各一句。
test('加扰密钥的状态', () => {
  deepEqual(scrambleSecretStateOf(readBody()), { known: false, configured: false });
  deepEqual(scrambleSecretStateOf(readBody({ scrambleSecret: { status: 'NOT_CONFIGURED' } })), { known: true, configured: false });
  const generated = scrambleSecretStateOf(
    readBody({ scrambleSecret: { status: 'CONFIGURED', registeredBy: 'OPERATOR/https://dex.example/dex#syn-operator-1', registeredAt: at } }),
  );
  deepEqual(generated, { known: true, configured: true, registeredBy: 'OPERATOR/https://dex.example/dex#syn-operator-1', registeredAt: at });
  equal(scrambleSecretShortWords({ known: false, configured: false }), '读不到');
  equal(scrambleSecretShortWords({ known: true, configured: false }), '未生成');
  equal(scrambleSecretShortWords(generated), '已生成');
});

// Covers: 生成加扰密钥的答复——首次生成与「已经有一把」都算落定（页面重读），后者明说没有重新生成；无权、没形成答案各说各的，
// 码不进句子。生成之前要让人看到的三件事里写明不能自己填、不能更换、页面不显示。
test('生成加扰密钥的答复', () => {
  const secret = { status: 'CONFIGURED' as const, registeredBy: 'x', registeredAt: at };
  const generated = scrambleSecretGenerationAnswerOf({ kind: 'outcome', status: 201, body: { outcome: 'SCRAMBLE_SECRET_GENERATED', scrambleSecret: secret } });
  equal(generated.landed, true);
  equal(generated.tone, 'success');
  const existing = scrambleSecretGenerationAnswerOf({ kind: 'outcome', status: 200, body: { outcome: 'SCRAMBLE_SECRET_EXISTING', scrambleSecret: secret } });
  equal(existing.landed, true);
  equal(existing.tone, 'info');
  ok(existing.words.includes('没有重新生成'));

  const refused = scrambleSecretGenerationAnswerOf({ kind: 'notGranted' });
  equal(refused.landed, false);
  ok(refused.words.startsWith('生成加扰密钥：没有授予'));
  const failed = scrambleSecretGenerationAnswerOf({ kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' });
  equal(failed.landed, false);
  equal(failed.words.includes('NO_ANSWER_FORMED'), false);
  deepEqual(failed.technical[1], { label: '问题码', value: 'NO_ANSWER_FORMED' });

  const rules = scrambleSecretRules.join('');
  ok(rules.includes('不能自己填'));
  ok(rules.includes('不能更换'));
  ok(rules.includes('不显示'));
});

// Covers: 时区候选按偏移再按名排、补上裸 UTC、不预选；每项留着 IANA 名以分开同名时区。
test('时区候选', () => {
  const offsets: Record<string, number> = { 'Asia/Shanghai': 480, 'Europe/London': 0, 'America/New_York': -300, UTC: 0 };
  const options = timeZoneOptionsOf(['Asia/Shanghai', 'Europe/London', 'America/New_York'], (zone) => `偏移${offsets[zone]}`, (zone) => offsets[zone]);
  deepEqual(
    options.map((option) => option.zone),
    ['America/New_York', 'Europe/London', 'UTC', 'Asia/Shanghai'],
  );
  ok(options.every((option) => option.label.includes(option.zone)));
});

// Covers: 时区的中文叫法按此刻取；认不出的区名与 ICU 只给得出偏移串的区原样交回 IANA 名，不把「GMT-11:00」当名字。
test('时区的中文叫法', () => {
  equal(zoneWords('Asia/Shanghai', new Date('2026-11-02T00:00:00Z')), '中国标准时间');
  equal(zoneWords('Not/AZone'), 'Not/AZone');
  equal(zoneWords(undefined), '—');
  for (const zone of ['Pacific/Midway', 'America/Nome', 'Etc/GMT+5']) {
    const words = zoneWords(zone);
    ok(words === zone || !/^(GMT|UTC)[+-]/.test(words), `${zone} 答了偏移串「${words}」`);
  }
});
