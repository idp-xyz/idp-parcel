// Covers: 清关设置按国家与方向摆开时，这一侧过不过得了关、差哪一格
import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { customsBookOf, openPaths, type CustomsRecords, type NetworkSources } from './customs-book';

const at = Date.parse('2026-12-23T08:00:00Z');
const from = '2026-01-01T00:00:00Z';
const network = {
  nodes: [
    { code: 'SYN-CN', version: 1, displayName: '甲仓', effectiveFrom: from },
    { code: 'SYN-US', version: 1, displayName: '乙仓', effectiveFrom: from },
  ],
  connections: [{ code: 'SYN-C', version: 1, fromNode: 'SYN-CN', toNode: 'SYN-US', effectiveFrom: from }],
  lines: [{ code: 'SYN-L', version: 1, segments: ['SYN-C'], effectiveFrom: from }],
  areas: [
    { code: 'SYN-A1', version: 1, effectiveFrom: from, coverage: { country: 'CN', originNodes: ['SYN-CN'], destinationNodes: [] } },
    { code: 'SYN-A2', version: 1, effectiveFrom: from, coverage: { country: 'US', originNodes: [], destinationNodes: ['SYN-US'] } },
  ],
} as unknown as NetworkSources;
const none: CustomsRecords = { ports: [], paths: [], zones: [], rules: [], readings: [], coverages: [], gates: [], duty: [], weight: [] };
const bookOf = (records: Partial<CustomsRecords>, sources = network) => customsBookOf({ ...none, ...records }, sources, new Set(['CN', 'US', 'DE', 'FR']), at);
const side = (book: ReturnType<typeof bookOf>, key: string) => book.sides.find((s) => s.key === key)!;
const port = (code: string, country?: string, over = {}) => ({ port: code, displayName: code + '名', country, appliesFrom: from, ...over });
const path = (code: string, p: string, direction: string, over = {}) => ({ path: code, port: p, direction, declarationMode: 'M', appliesFrom: from, ...over });
const rule = (jurisdiction: string, direction: string, procedure: string, required = true) => ({ jurisdiction, direction, procedure, required, basis: 'B' });
const coverage = (jurisdiction: string, countries: string[], over = {}) => ({ jurisdiction, countries, basis: 'B', appliesFrom: from, inForce: true, registeredAt: from, ...over });
const gate = (action: string, boundary: string, notGuarded = false, scope = '*') => ({ scope, action, boundary, registeredAt: from, notGuarded, findings: [] });
const duty = (action: string, boundary: string, scope = '*') => ({ scope, action, boundary, registeredAt: from, notAPrecondition: true, acceptCoverage: [], acceptDelta: [], acceptValidity: [] });
const weight = (action: string, boundary: string, scope = '*') => ({ scope, action, boundary, registeredAt: from, notAPrecondition: true });
const reading = (layer: string, jurisdiction: string) => ({ layer, jurisdiction, rule: 'R', appliesFrom: from });

test('什么都没登时，线路跨境的两侧各列一行，都走不通', () => {
  const book = bookOf({});
  deepEqual(book.sides.map((s) => [s.key, s.standing, s.problems.map((p) => p.kind)]), [
    ['CN EXPORT', 'blocked', ['path', 'case']],
    ['US IMPORT', 'blocked', ['path', 'case']],
  ]);
});

test('口岸、路径、规则、放行、回执、网点都齐了才算齐', () => {
  const steps = ['OUTBOUND_RELEASE', 'LOADING_DEPARTURE', 'FINAL_DELIVERY'];
  const records: Partial<CustomsRecords> = {
    ports: [port('PU', 'US')],
    paths: [path('W', 'PU', 'IMPORT')],
    rules: [rule('JUS', 'IMPORT', 'P1')],
    coverages: [coverage('JUS', ['US'])],
    gates: steps.map((s) => gate(s, 'P1')),
    duty: steps.map((s) => duty(s, 'P1')),
    weight: steps.map((s) => weight(s, 'P1')),
    readings: [reading('RELEASE_RESULT', 'JUS')],
    zones: [{ node: 'SYN-CN', zone: 'CN', appliesFrom: from }, { node: 'SYN-US', zone: 'US', appliesFrom: from }],
  };
  equal(side(bookOf(records), 'US IMPORT').standing, 'ready');
  // 少一条毛重规则：那一步判不出来。
  const short = side(bookOf({ ...records, weight: records.weight!.slice(1) }), 'US IMPORT');
  deepEqual([short.standing, short.problems[0].say], ['short', '出库等放行，还没定毛重怎么看']);
  // 派送没定要不要等放行。
  equal(side(bookOf({ ...records, gates: records.gates!.slice(0, 2) }), 'US IMPORT').problems[0].say, '派送还没定要不要等放行');
  // 网点写的不是国家码，等于没归。
  equal(side(bookOf({ ...records, zones: [{ node: 'SYN-CN', zone: 'SYN-ZONE', appliesFrom: from }, ...records.zones!.slice(1)] }), 'US IMPORT').problems[0].kind, 'zone');
  equal(side(bookOf({ ...records, readings: [] }), 'US IMPORT').problems[0].kind, 'reading');
});

test('网络没读到时不断言没有线路经过，差的照样列', () => {
  const book = customsBookOf({ ...none, ports: [port('PU', 'US')], paths: [path('W', 'PU', 'IMPORT')] }, null, new Set(['US']), at);
  deepEqual(book.sides.map((s) => [s.key, s.used, s.standing]), [['US IMPORT', true, 'short']]);
});

// Covers: 有一条走得通就过得了关：另外登到一半的口岸不把这一侧说成走不通，只在自己那一行提。
test('多一个没有路径的口岸不耽误这一侧', () => {
  const us = side(bookOf({ ports: [port('PU', 'US'), port('PX', 'US')], paths: [path('W', 'PU', 'IMPORT')], rules: [rule('JUS', 'IMPORT', 'P1', false)], coverages: [coverage('JUS', ['US'])] }), 'US IMPORT');
  equal(us.standing, 'ready');
  deepEqual(us.notes.map((p) => [p.at, p.fix?.form]), [['port:PX', 'path']]);
  const none = side(bookOf({ ports: [port('PX', 'US')] }), 'US IMPORT');
  deepEqual([none.standing, none.problems[0].say], ['blocked', '口岸「PX名」还没有申报路径']);
});

// Covers: 出口定成不用立清关单，货离境也不用等，算设好了；另一个没写管哪些国家的辖区要立单时，离境照样等它。
test('出口不用立清关单算设好了', () => {
  const records = { ports: [port('PC', 'CN')], paths: [path('W', 'PC', 'EXPORT')], rules: [rule('JCN', 'EXPORT', 'P1', false)], coverages: [coverage('JCN', ['CN'])] };
  const cn = side(bookOf(records), 'CN EXPORT');
  deepEqual([cn.standing, cn.problems], ['ready', []]);
  const held = side(bookOf({ ...records, rules: [...records.rules, rule('JANY', 'EXPORT', 'P2')] }), 'CN EXPORT');
  deepEqual(held.problems.map((p) => [p.kind, p.fix?.form]), [['country', 'coverage']]);
  match(held.problems[0].say, /离境也要等它的清关单/);
});

// Covers: 一个辖区管几国的进口，货在成员国之间转运那一步也归这张单管。
test('管几国的进口多一步转往他国', () => {
  const records = { rules: [rule('JEU', 'IMPORT', 'P1')], coverages: [coverage('JEU', ['DE', 'US'])] };
  const steps = (r: Partial<CustomsRecords>) => side(bookOf(r), 'US IMPORT').procedures[0].steps.filter((s) => s.due).map((s) => s.step);
  deepEqual(steps(records), ['OUTBOUND_RELEASE', 'LOADING_DEPARTURE', 'CROSS_CUSTOMS_MOVEMENT', 'FINAL_DELIVERY']);
  deepEqual(steps({ ...records, coverages: [coverage('JEU', ['US'])] }), ['OUTBOUND_RELEASE', 'LOADING_DEPARTURE', 'FINAL_DELIVERY']);
  match(side(bookOf(records), 'US IMPORT').problems.find((p) => p.kind === 'step')?.say ?? '', /转往他国/);
});

// Covers: 名单晚一步才起用的，这段时间各国进口的货都要等它的单；另一侧已经定了不用立的也一样。
test('名单还没起用时各国都说得清', () => {
  const later = coverage('JUS', ['US'], { appliesFrom: '2027-01-05T00:00:00Z', inForce: false });
  const book = bookOf({ ports: [port('PU', 'US')], paths: [path('W', 'PU', 'IMPORT')], rules: [rule('JUS', 'IMPORT', 'P1'), rule('JOLD', 'IMPORT', 'P2', false)], coverages: [later, coverage('JOLD', ['US'])] });
  match(side(book, '? IMPORT').problems[0].say, /2027-01-05 才算，进口的货到了哪一国都要等/);
  deepEqual(side(book, 'US IMPORT').problems.map((p) => [p.kind, p.fix?.form]), [['country', 'coverage']]);
});

test('读法排在后头的只能等，不给没用的按钮', () => {
  const us = side(bookOf({ rules: [rule('JUS', 'IMPORT', 'P1')], coverages: [coverage('JUS', ['US'])], readings: [{ ...reading('RELEASE_RESULT', 'JUS'), appliesFrom: '2027-01-05T00:00:00Z' }] }), 'US IMPORT');
  equal(us.problems.find((p) => p.kind === 'reading')?.fix, null);
});

test('走不到的那一步登了一半不催', () => {
  const book = bookOf({ rules: [rule('JCN', 'EXPORT', 'P1')], coverages: [coverage('JCN', ['CN'])], gates: ['OUTBOUND_RELEASE', 'LOADING_DEPARTURE', 'CROSS_CUSTOMS_MOVEMENT'].map((s) => gate(s, 'P1', true)).concat(gate('FINAL_DELIVERY', 'P1')) });
  equal(side(book, 'CN EXPORT').problems.some((p) => p.kind === 'step'), false);
});

test('不用立清关单的程序不催放行和回执', () => {
  const us = side(bookOf({ ports: [port('PU', 'US')], paths: [path('W', 'PU', 'IMPORT')], rules: [rule('JUS', 'IMPORT', 'P1', false)], coverages: [coverage('JUS', ['US'])] }), 'US IMPORT');
  equal(us.standing, 'ready');
});

test('路径到期、方向对不上、口岸没写国家都不算走得通', () => {
  equal(openPaths(side(bookOf({ ports: [port('PU', 'US')], paths: [path('W', 'PU', 'IMPORT', { appliesUntil: '2026-02-01T00:00:00Z' })] }), 'US IMPORT')).length, 0);
  const wrongWay = bookOf({ ports: [port('PU', 'US')], paths: [path('W', 'PU', 'EXPORT')] });
  equal(side(wrongWay, 'US IMPORT').standing, 'blocked');
  equal(side(wrongWay, 'US EXPORT').used, false);
  const bare = bookOf({ ports: [port('PU')], paths: [path('W', 'PU', 'IMPORT')] });
  deepEqual(side(bare, '? IMPORT').problems.map((p) => p.say), ['口岸「PU名」没写在哪国']);
});

test('没写管哪些国家的辖区自成一行，这一侧就不再说没有规则', () => {
  const book = bookOf({ rules: [rule('JUS', 'IMPORT', 'P1')] });
  equal(side(book, '? IMPORT').problems[0].fix?.form, 'coverage');
  equal(side(book, 'US IMPORT').problems.some((p) => p.kind === 'case'), false);
  equal(side(book, 'CN EXPORT').problems.some((p) => p.kind === 'case'), true);
});

test('一个辖区管几十国时只摆到用得着的那几国，一国都用不着就自成一行', () => {
  const eu = [rule('JEU', 'IMPORT', 'P1')];
  deepEqual(bookOf({ rules: eu, coverages: [coverage('JEU', ['DE', 'US'])] }).sides.filter((s) => s.procedures.length).map((s) => s.key), ['US IMPORT']);
  deepEqual(bookOf({ rules: eu, coverages: [coverage('JEU', ['DE', 'FR'])] }).sides.filter((s) => s.procedures.length).map((s) => s.key), ['DE FR IMPORT']);
});

test('个别批次另定的整份单列，不混进这个程序的', () => {
  const book = bookOf({ rules: [rule('JCN', 'EXPORT', 'P1')], coverages: [coverage('JCN', ['CN'])], gates: [gate('OUTBOUND_RELEASE', 'P1', true, 'DU-1')], duty: [], weight: [] });
  const [entry] = side(book, 'CN EXPORT').procedures;
  equal(entry.steps[0].state, 'unset');
  deepEqual(entry.batches.map((b) => [b.batch, b.steps.map((s) => s.state)]), [['DU-1', ['open']]]);
});

// Covers: 另定的那一批只登上放行、税费和毛重没登上时，那一批的货走到那里判不出来，得说出是哪一批。
test('另定的一批登了一半算差一格', () => {
  const steps = ['OUTBOUND_RELEASE', 'LOADING_DEPARTURE', 'CROSS_CUSTOMS_MOVEMENT'];
  const cn = side(bookOf({ rules: [rule('JCN', 'EXPORT', 'P1')], coverages: [coverage('JCN', ['CN'])], readings: [reading('RELEASE_RESULT', 'JCN')], gates: [...steps.map((s) => gate(s, 'P1', true)), gate('OUTBOUND_RELEASE', 'P1', false, 'DU-1')] }), 'CN EXPORT');
  const half = cn.problems.find((p) => p.kind === 'step')!;
  deepEqual([half.say, half.fix], ['DU-1 这一批的出库等放行，还没定税费和毛重怎么看', { form: 'step', procedure: cn.procedures[0].key, batch: 'DU-1' }]);
});
