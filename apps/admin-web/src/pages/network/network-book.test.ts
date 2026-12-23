import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { configureDisplayTimeZone } from '../moment';
import type { NetworkCatalogFamily, NetworkVersionRecord } from './api';
import { aboutText, lineTitle, networkBookOf, networkService, spanText, type CostCard, type NetworkRecords } from './network-book';
import { coversPostal, endedCount, networkRows, standingWords, taskCount, type NetworkRow } from './network-tree';

configureDisplayTimeZone('Asia/Shanghai');
const at = Date.parse('2026-12-20T00:00:00Z');
const since = '2026-12-01T00:00:00Z';
type Rows = Partial<Record<NetworkCatalogFamily, NetworkVersionRecord[]>>;
const row = (more: Partial<NetworkVersionRecord>): NetworkVersionRecord => ({ version: 1, effectiveFrom: since, ...more });
const calendar = (targetKind: string, targetCode: string, more: Partial<NetworkVersionRecord>) => row({ targetKind, targetCode, ...more });
// 甲仓收、乙站派：两个网点一条运输，两头都有服务区域，价卡、时长、选线规则齐全。
const whole = (): Required<Rows> => ({
  node: [row({ code: 'SYN-N1', displayName: '甲仓', businessTimezone: 'Asia/Shanghai' }), row({ code: 'SYN-N2', displayName: '乙站', businessTimezone: 'Asia/Singapore' })],
  connection: [row({ code: 'SYN-C1', fromNode: 'SYN-N1', toNode: 'SYN-N2' })],
  line: [row({ code: 'SYN-L1', segments: ['SYN-C1'], applicableScopes: [networkService], costBases: [{ segmentIndex: 0, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-BUY/v1' }] })],
  'service-area': [row({ code: 'SYN-A1', coverage: { country: 'CN', originNodes: ['SYN-N1'] } }), row({ code: 'SYN-A2', coverage: { country: 'SG', postalPrefixes: ['01'], destinationNodes: ['SYN-N2'] } })],
  'service-calendar': [calendar('NODE', 'SYN-N1', { processingMinutes: 240 }), calendar('NODE', 'SYN-N2', { processingMinutes: 60, deliveryMinutes: 600 }), calendar('CONNECTION', 'SYN-C1', { bufferMinutes: 1440 })],
  'availability-adjustment': [],
  'route-strategy': [row({ code: 'SYN-S1', applicableScopes: [networkService], rankingForm: 'COST_SINGLE_DIMENSION' })],
});
const good: CostCard = { trouble: '', zoned: true };
const book = (change: Rows = {}, card: CostCard = good, when = at) => networkBookOf({ ...whole(), ...change } as NetworkRecords, () => card, when);
const line = (change: Rows = {}, card: CostCard = good) => book(change, card).lines.get('SYN-L1')!;
const says = (change: Rows, card: CostCard = good) => line(change, card).problems.map((p) => [p.kind, p.at, p.say]);

// Covers: 样样齐全的线路能走，全程是各站处理、路上与派送相加；网点、服务区域看得到用它的线路。
test('齐了就能走', () => {
  const all = book();
  const own = all.lines.get('SYN-L1')!;
  equal(own.standing, 'ready');
  deepEqual(own.problems, []);
  equal(own.minutes, 240 + 1440 + 60 + 600);
  equal(lineTitle(all, own), '甲仓 → 乙站');
  deepEqual(own.parts.map((p) => p.kind), ['stop', 'leg', 'stop', 'delivery']);
  deepEqual(all.nodes.get('SYN-N1')!.lines.map((l) => l.code), ['SYN-L1']);
  deepEqual(all.areas.get('SYN-A2')!.lines.map((l) => l.code), ['SYN-L1']);
});

// Covers: 差哪一格说哪一格，并指得出在线路的哪一行；价卡让位给新版只是提醒，不算走不通。
test('差一格说一格', () => {
  deepEqual(says({ 'service-area': [whole()['service-area'][0]] }), [['area', 'stop:1', '没有哪个服务区域由「乙站」派送']]);
  deepEqual(says({ 'service-calendar': whole()['service-calendar'].slice(0, 2) }), [['time', 'leg:0', '甲仓 → 乙站 没写路上多久']]);
  deepEqual(says({}, { trouble: '已经到期' }), [['cost', 'leg:0', '甲仓 → 乙站 的成本价 SYN-BUY v1 已经到期']]);
  deepEqual(says({}, { trouble: '', zoned: false }), [['zone', 'leg:0', '甲仓 → 乙站 没写按价卡上的哪个分区算']]);
  deepEqual(says({ 'route-strategy': [] }), [['strategy', undefined, '还没定几条线路里怎么选']]);
  deepEqual(says({ connection: [row({ code: 'SYN-C1', fromNode: 'SYN-N1', toNode: 'SYN-N2', effectiveTo: '2026-12-10T00:00:00Z' })] }), [['broken', 'leg:0', '第 1 段的运输 SYN-C1 没有在用的版本']]);
  const stale = line({}, { trouble: '', zoned: true, successor: 'v2' });
  equal(stale.standing, 'ready');
  equal(stale.problems[0].kind, 'stale');
});

// Covers: 服务端把同一项服务的线路一起折：有一条的运输还没起用，别的线路也定不出路线，不能还写「能走」；整条停掉它就放行。只给别的产品
// 的线路接不上不相干；两头缺服务区域、中间才接不上的，服务端不会折到它。
test('一条接不上，别的线路也选不上', () => {
  const extra = (more: Partial<NetworkVersionRecord>, rest: Rows = {}): Rows => ({
    ...rest,
    connection: [...whole().connection, row({ code: 'SYN-C2', fromNode: 'SYN-N1', toNode: 'SYN-N2', effectiveFrom: '2027-02-01T00:00:00Z' })],
    line: [...whole().line, row({ code: 'SYN-L2', segments: ['SYN-C2'], applicableScopes: [networkService], ...more })],
  });
  const jammed = book(extra({}));
  deepEqual([...jammed.lines.values()].map((l) => [l.code, l.jams, l.standing, l.problems[0].kind]), [['SYN-L1', false, 'blocked', 'dragged'], ['SYN-L2', true, 'blocked', 'broken']]);
  deepEqual(jammed.lines.get('SYN-L1')!.problems[0].fix, { form: 'line', code: 'SYN-L2' });
  equal(jammed.lines.get('SYN-L2')!.problems[0].say, '第 1 段的运输 SYN-C2 2027-02-01 才起用');
  equal(standingWords(jammed.lines.get('SYN-L1')!, String).label, '定不出路线');
  equal(taskCount(jammed, 'blocked'), 1);
  const parked = book(extra({}, { 'availability-adjustment': [{ version: 1, code: 'SYN-H1', targetKind: 'LINE', targetCode: 'SYN-L2', kind: 'SUSPENSION', source: 'SYN-DESK', effectiveAt: since }] }));
  deepEqual([...parked.lines.values()].map((l) => [l.code, l.jams, l.standing]), [['SYN-L1', false, 'ready'], ['SYN-L2', false, 'halted']]);
  equal(book(extra({ applicableScopes: ['SYN-PRD'] })).lines.get('SYN-L1')!.standing, 'ready');
  equal(book(extra({ effectiveFrom: '2027-02-01T00:00:00Z' })).lines.get('SYN-L1')!.standing, 'ready');
  const inner = { segments: ['SYN-C1', 'SYN-C2', 'SYN-C1'] };
  equal(book({ ...extra(inner), 'service-area': [] }).lines.get('SYN-L2')!.jams, false);
});

// Covers: 定好了哪天让位的价卡今天还照它比，只先提一句；排着的新一版已经换好就不再催。排着的那一版差哪一格，今天就说。
test('排着的新一版也看得见差什么', () => {
  const next = '2027-01-01T00:00:00Z';
  const cards = (reference: string, _kind: string, when: number): CostCard =>
    reference.endsWith('v1') ? { trouble: '', zoned: true, ...(when < Date.parse(next) ? { yields: { to: 'v2', at: next } } : { successor: 'v2' }) } : { trouble: when < Date.parse(next) ? '还没到日子' : '', zoned: false };
  const see = (line: NetworkVersionRecord[]) => networkBookOf({ ...whole(), line } as NetworkRecords, cards, at).lines.get('SYN-L1')!;
  const [own] = whole().line;
  const planned = see([own]);
  deepEqual([planned.standing, planned.problems.map((p) => [p.kind, p.say])], ['ready', [['stale', '甲仓 → 乙站 的成本价 SYN-BUY v1 2027-01-01 起让位给 v2']]]);
  const queued = { ...own, version: 2, effectiveFrom: next, costBases: [{ segmentIndex: 0, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-BUY/v2' }] };
  const both = see([queued, { ...own, effectiveTo: next }]);
  deepEqual([both.standing, both.problems.map((p) => [p.kind, p.later, p.say])], ['ready', [['zone', next, '2027-01-01 起用的新一版：甲仓 → 乙站 没写按价卡上的哪个分区算']]]);
  equal(taskCount(networkBookOf({ ...whole(), line: [queued, { ...own, effectiveTo: next }] } as NetworkRecords, cards, at), 'cost'), 1);
  const bare = see([queued, { ...own, effectiveTo: next, costBases: [] }]);
  deepEqual([bare.standing, bare.problems[0].say, bare.problems[0].fix], ['blocked', '甲仓 → 乙站 没挂成本价；2027-01-01 起用的新一版补上了', null]);
});

// Covers: 停运只看最近登的那一版：登了恢复时刻的到点就不再挡；关着的线路单列成停运，不混进走不通。
test('停运与恢复', () => {
  const halt = (more: Partial<NetworkVersionRecord>) => ({ version: 1, code: 'SYN-H1', targetKind: 'CONNECTION', targetCode: 'SYN-C1', kind: 'SUSPENSION', source: 'SYN-DESK', effectiveAt: since, ...more });
  const stopped = line({ 'availability-adjustment': [halt({})] });
  equal(stopped.standing, 'halted');
  deepEqual(stopped.problems[0].fix, { form: 'resume', halt: 'SYN-H1' });
  equal(line({ 'availability-adjustment': [halt({}), halt({ version: 2, liftedAt: '2026-12-15T00:00:00Z' })] }).standing, 'ready');
  equal(line({ 'availability-adjustment': [halt({}), halt({ version: 2, kind: 'RESUMPTION' })] }).standing, 'ready');
  const coming = line({ 'availability-adjustment': [halt({ targetKind: 'LINE', targetCode: 'SYN-L1', effectiveAt: '2027-01-10T00:00:00Z' })] });
  deepEqual([coming.standing, coming.problems[0].say], ['ready', '这条线路 2027-01-10 起停运（SYN-DESK）']);
});

// Covers: 还没到日子的线路照起用那一刻看；同一天一起登的网点、运输不算缺。到期了的不催。
test('将来才起用的', () => {
  const later = '2027-01-01T00:00:00Z';
  const coming = Object.fromEntries(Object.entries(whole()).map(([family, rows]) => [family, rows.map((r) => ({ ...r, effectiveFrom: later }))])) as Rows;
  const own = line(coming);
  equal(own.standing, 'coming');
  deepEqual(own.problems, []);
  const over = line({ line: [{ ...whole().line[0], effectiveTo: '2026-12-10T00:00:00Z' }] }, { trouble: '已经到期' });
  equal(over.standing, 'ended');
  deepEqual(over.problems, []);
});

const names = { scope: (scope: string) => (scope === networkService ? '全部网络产品' : scope) };
const keys = (rows: readonly NetworkRow[]) => rows.map((r) => r.key);
const none = new Set<string>();
const all = { phrase: '', task: '', ended: false } as const;

// Covers: 线路起头收着，点开才列各站各段；按待办筛只留那几条；检索认网点名称、区域国家和价卡。
test('线路这棵树', () => {
  const b = book();
  deepEqual(keys(networkRows(b, 'lines', all, names, none)), ['service:NETWORK_SERVICE', 'line:NETWORK_SERVICE/SYN-L1']);
  equal(networkRows(b, 'lines', all, names, new Set(['line:NETWORK_SERVICE/SYN-L1'])).length, 6);
  for (const phrase of ['乙站', 'syn-buy', '全部网络 甲仓']) equal(networkRows(b, 'lines', { ...all, phrase }, names, none).length, 2, phrase);
  equal(networkRows(b, 'lines', { ...all, phrase: '丙' }, names, none).length, 0);
  const lame = book({ 'route-strategy': [] });
  equal(taskCount(lame, 'strategy'), 1);
  equal(taskCount(lame, 'cost'), 0);
  equal(networkRows(lame, 'lines', { ...all, task: 'strategy' }, names, none).length, 2);
  equal(networkRows(lame, 'lines', { ...all, task: 'halt' }, names, none).length, 0);
});

// Covers: 检索框里敲邮编，列出收它的区域：写了前缀的要对得上，敲一半也认；没写前缀的整个国家都收。
test('按邮编找服务区域', () => {
  const b = book();
  deepEqual(keys(networkRows(b, 'areas', { ...all, phrase: '018989' }, names, none)), ['country:CN', 'area:SYN-A1', 'country:SG', 'area:SYN-A2']);
  deepEqual(keys(networkRows(b, 'areas', { ...all, phrase: '99501' }, names, none)), ['country:CN', 'area:SYN-A1']);
  ok(coversPostal({ prefixes: ['SW1A'] }, 'sw1'));
  ok(!coversPostal({ prefixes: [] }, '上海'));
});

// Covers: 网点下面列从它出发的运输；截止了的运输平时不列、数得出来。
test('网点这棵树', () => {
  deepEqual(keys(networkRows(book(), 'nodes', all, names, none)), ['node:SYN-N1', 'connection:SYN-C1', 'node:SYN-N2']);
  const over = book({ connection: [{ ...whole().connection[0], effectiveTo: '2026-12-10T00:00:00Z' }] });
  deepEqual(keys(networkRows(over, 'nodes', all, names, none)), ['node:SYN-N1', 'node:SYN-N2']);
  equal(networkRows(over, 'nodes', { ...all, ended: true }, names, none).length, 3);
  equal(endedCount(over, 'nodes'), 1);
});

// Covers: 差成本价、差选线规则的货还走得了只是选不上；缺连接、缺区域的才说走不通。
test('走不走得通怎么说', () => {
  const day = (at: string) => at.slice(0, 10);
  equal(standingWords(line(), day).label, '能走');
  equal(standingWords(line({}, { trouble: '已经到期' }), day).label, '还选不上');
  const broken = standingWords(line({ 'service-area': [], 'route-strategy': [] }), day);
  equal(broken.label, '走不通');
  ok(broken.note.endsWith('，另有 2 处'));
});

test('时长怎么写', () => {
  equal(spanText(1530), '1 天 1 小时 30 分钟');
  equal(aboutText(1440), '约 24 小时');
  equal(aboutText(5000), '约 3.5 天');
});
