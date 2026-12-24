import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { NetworkVersionRecord } from './api';
import { networkBookOf, networkService, type NetworkRecords } from './network-book';
import { areaIssues, areaPlan, clockMinute, connectionPlan, haltPlan, lateParts, liftPlan, lineDraftOf, lineIssues, linePlan, nodeDraftOf, nodeIssues, nodePlan, overlapping, prefixesOf, spanMinutes, spanOf, startIssue, startNow, strategyDraftOf, strategyIssues, strategyPlan, versionsIn, withLegs, type Landed, type Plan } from './network-draft';
import { runPlan, type RunTools } from './network-run';

const since = '2026-12-01T00:00:00Z';
const now = Date.parse('2026-12-20T00:00:00Z');
const row = (more: Partial<NetworkVersionRecord>): NetworkVersionRecord => ({ version: 1, effectiveFrom: since, ...more });
const records = (more: Partial<NetworkRecords> = {}): NetworkRecords => ({
  node: ['SYN-N1', 'SYN-N2', 'SYN-N3'].map((code, i) => row({ code, displayName: ['甲仓', '乙站', '丙站'][i], businessTimezone: 'Asia/Shanghai' })),
  connection: [row({ code: 'SYN-C1', fromNode: 'SYN-N1', toNode: 'SYN-N2', businessTimezone: 'Asia/Shanghai' })],
  line: [row({ code: 'SYN-L1', segments: ['SYN-C1'], businessTimezone: 'Asia/Shanghai', applicableScopes: [networkService], costBases: [{ segmentIndex: 0, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-BUY/v1' }], legPricingZones: [{ segmentIndex: 0, zone: 'Z1', basis: 'SYN' }] })],
  'service-area': [row({ code: 'SYN-A1', coverage: { country: 'CN', postalPrefixes: ['51'], originNodes: ['SYN-N1'] } })],
  'service-calendar': [row({ targetKind: 'NODE', targetCode: 'SYN-N1', processingMinutes: 240, cutoffLocalMinute: 1080 })],
  'availability-adjustment': [{ version: 1, code: 'SYN-H1', targetKind: 'NODE', targetCode: 'SYN-N1', kind: 'SUSPENSION', source: 'SYN-DESK', effectiveAt: '2026-12-10T00:00:00Z' }],
  'route-strategy': [row({ code: 'SYN-S1', applicableScopes: [networkService], rankingForm: 'COST_SINGLE_DIMENSION', comparisonCurrency: 'CNY', freezeForm: 'REMAINING_SEGMENT_COUNT', freezeRemainingSegments: 1, autoRerouteForm: 'COST_IMPROVEMENT', autoRerouteImprovementThresholdMinor: 5000 })],
  ...more,
});
const book = networkBookOf(records(), () => undefined, now);
const families = (plan: Plan) => plan.records.map((s) => s.family);
const always = () => true;
const never = () => false;

test('时长能写半小时、一天半，落不到整分钟的不收', () => {
  equal(spanMinutes({ value: '1.5', unit: 'HOUR' }), 90);
  equal(spanMinutes({ value: '1.5', unit: 'DAY' }), 2160);
  equal(spanMinutes({ value: '0.33', unit: 'MINUTE' }), null);
  equal(spanMinutes({ value: ' ', unit: 'DAY' }), undefined);
  deepEqual([spanOf(0, 'HOUR'), spanOf(90, 'HOUR'), spanOf(2880, 'HOUR'), spanOf(45, 'HOUR')], [{ value: '0', unit: 'HOUR' }, { value: '1.5', unit: 'HOUR' }, { value: '2', unit: 'DAY' }, { value: '45', unit: 'MINUTE' }]);
});

// Covers: 只改处理时长就只登日历那一册，网点本身不多出一版；什么都没改就没有要登的。
test('网点只登改了的那一册', () => {
  const node = book.nodes.get('SYN-N1')!;
  const draft = nodeDraftOf(node, 'UTC');
  deepEqual(nodePlan(draft, node, node.code, now).records, []);
  const plan = nodePlan({ ...draft, processing: { value: '6', unit: 'HOUR' } }, node, node.code, now);
  deepEqual(families(plan), ['service-calendar']);
  deepEqual(plan.records[0].content, { target_kind: 'NODE', target_code: 'SYN-N1', cutoff_local_minute: 1080, processing_minutes: 360 });
  equal(plan.records[0].base, 1);
  // 不派送了：派送那两格一起拿掉。
  equal('delivery_minutes' in nodePlan({ ...draft, delivers: false, delivery: { value: '9', unit: 'HOUR' }, cutoff: '' }, node, node.code, now).records[0].content, false);
  deepEqual(Object.keys(nodeIssues({ ...nodeDraftOf(undefined, ''), delivers: true, departure: '25:00' })), ['name', 'zone', 'processing', 'delivery', 'departure']);
  deepEqual(['9：30', '18:00', '1930', '930', '', '24:00', '2460', '18'].map(clockMinute), [570, 1080, 1170, 570, undefined, null, null, null]);
});

// Covers: 两站之间有现成的运输就用它，没有的随线路一起登；换先后时两头没变的那一段填过的还在。
test('线路把没有的运输一起登', () => {
  const draft = withLegs({ ...lineDraftOf(book, undefined), stops: ['SYN-N1', 'SYN-N2', 'SYN-N3'] }, book);
  equal(draft.legs['SYN-N1>SYN-N2'].connection, 'SYN-C1');
  equal(draft.legs['SYN-N2>SYN-N3'].connection, 'new');
  equal(lineIssues(draft, never).count, 1);
  draft.legs['SYN-N2>SYN-N3'].transit = { value: '1', unit: 'DAY' };
  const plan = linePlan(draft, undefined, 'SYN-L9', { 'SYN-N2>SYN-N3': 'SYN-C9' }, book, now);
  deepEqual(families(plan), ['connection', 'service-calendar', 'line']);
  deepEqual(plan.records[2].content, { code: 'SYN-L9', segments: ['SYN-C1', 'SYN-C9'], business_timezone: 'Asia/Shanghai', applicable_scopes: [networkService] });
  deepEqual(linePlan(withLegs({ ...lineDraftOf(book, undefined), stops: ['SYN-N2'] }, book), undefined, 'SYN-L9', {}, book, now).records[0].content.sole_node, 'SYN-N2');
});

// Covers: 分区写在线路的那一版上、写了不能改：别处改了要出新版，分区跟着重写；只改分区也要出新版；只补没写的不用。
test('分区跟着线路的版本走', () => {
  const line = book.lines.get('SYN-L1')!;
  const draft = lineDraftOf(book, line);
  deepEqual(linePlan(draft, line, line.code, {}, book, now), { records: [] });
  const swapped = linePlan({ ...draft, scopes: ['SYN-PRD'] }, line, line.code, {}, book, now);
  deepEqual([families(swapped), swapped.zones?.zones], [['line'], [{ index: 0, zone: 'Z1' }]]);
  const rezoned = linePlan({ ...draft, legs: { 'SYN-N1>SYN-N2': { ...draft.legs['SYN-N1>SYN-N2'], zone: 'Z2' } } }, line, line.code, {}, book, now);
  deepEqual([families(rezoned), rezoned.zones?.zones], [['line'], [{ index: 0, zone: 'Z2' }]]);
  const bare = networkBookOf(records({ line: [{ ...records().line[0], legPricingZones: [] }] }), () => undefined, now);
  const open = lineDraftOf(bare, bare.lines.get('SYN-L1'));
  equal(lineIssues(open, always).legs['SYN-N1>SYN-N2'].zone?.startsWith('这张价卡没绑分区表'), true);
  open.legs['SYN-N1>SYN-N2'].zone = 'Z3';
  const filled = linePlan(open, bare.lines.get('SYN-L1'), 'SYN-L1', {}, bare, now);
  deepEqual([families(filled), filled.zones?.zones], [[], [{ index: 0, zone: 'Z3' }]]);
});

// Covers: 表单上填着的分区一律跟着登，不看价卡绑没绑分区表读不读得到；中间插了一站段号往后移，分区跟着自己那一段走。
test('另登一条、加一站，分区都不丢', () => {
  const line = book.lines.get('SYN-L1')!;
  const own = lineDraftOf(book, line);
  deepEqual(linePlan({ ...own, code: '' }, undefined, 'SYN-L2', {}, book, now).zones?.zones, [{ index: 0, zone: 'Z1' }]);
  const longer = withLegs({ ...own, stops: ['SYN-N3', ...own.stops] }, book);
  longer.legs['SYN-N3>SYN-N1'].transit = { value: '1', unit: 'DAY' };
  deepEqual(linePlan(longer, line, line.code, { 'SYN-N3>SYN-N1': 'SYN-C9' }, book, now).zones?.zones, [{ index: 1, zone: 'Z1' }]);
});

// Covers: 到新的一版起用时旧的已经到期，内容没变也接着登；还没到期、定的时间又不够晚的，照旧算没改。
test('到期了的能重新起用', () => {
  const until = '2027-01-10T00:00:00Z';
  const ending = networkBookOf(records({ node: [row({ code: 'SYN-N1', displayName: '甲仓', businessTimezone: 'Asia/Shanghai', effectiveTo: until })], line: [{ ...records().line[0], effectiveTo: until }] }), () => undefined, now);
  const node = ending.nodes.get('SYN-N1')!;
  deepEqual(families(nodePlan(nodeDraftOf(node, ''), node, node.code, now)), []);
  const again = nodePlan(nodeDraftOf(node, ''), node, node.code, Date.parse(until));
  deepEqual([families(again), again.records[0].base], [['node'], 1]);
  const line = ending.lines.get('SYN-L1')!;
  const back = linePlan(lineDraftOf(ending, line), line, line.code, {}, ending, Date.parse(until) + 1);
  deepEqual([families(back), back.zones?.zones], [['line'], [{ index: 0, zone: 'Z1' }]]);
});

// Covers: 线路不能比它用到的网点、运输、价卡早起用；最晚的先说，已经不用了的最先说。
test('线路比用到的东西早起用就拦下', () => {
  const later = '2027-02-01T00:00:00Z';
  const soon = networkBookOf(
    records({
      node: [...records().node.slice(0, 2), row({ code: 'SYN-N3', displayName: '丙站', businessTimezone: 'Asia/Shanghai', effectiveFrom: '2027-01-15T00:00:00Z' })],
      connection: [...records().connection, row({ code: 'SYN-C2', fromNode: 'SYN-N2', toNode: 'SYN-N3', effectiveFrom: later })],
    }),
    () => undefined,
    now,
  );
  const draft = withLegs({ ...lineDraftOf(soon, undefined), stops: ['SYN-N1', 'SYN-N2', 'SYN-N3'] }, soon);
  draft.legs['SYN-N1>SYN-N2'].cost = 'SUPPLIER_BUY_PLAN|SYN-BUY/v2';
  const price = () => ({ name: '成本价', from: '2027-01-01T00:00:00Z' });
  const names = (at: number) => lateParts(draft, soon, at, price).map((p) => [p.name, p.from]);
  deepEqual(names(now), [['乙站 → 丙站 的运输', later], ['「丙站」', '2027-01-15T00:00:00Z'], ['成本价', '2027-01-01T00:00:00Z']]);
  deepEqual(names(Date.parse('2027-01-20T00:00:00Z')), [['乙站 → 丙站 的运输', later]]);
  deepEqual(names(Date.parse(later)), []);
  deepEqual(names(NaN), []);
  const gone = networkBookOf(records({ connection: [{ ...records().connection[0], effectiveTo: '2026-12-10T00:00:00Z' }] }), () => undefined, now);
  deepEqual(lateParts(lineDraftOf(gone, gone.lines.get('SYN-L1')), gone, now, () => undefined), [{ name: '甲仓 → 乙站 的运输', from: '' }]);
});

test('邮编开头怎么隔都行，和别的区域重着时认得出', () => {
  deepEqual(prefixesOf('510、511，51\n sw1a 510'), ['510', '511', '51', 'SW1A']);
  const draft = { code: '', country: 'CN', prefixes: '510', origins: ['SYN-N1'], destinations: [], start: startNow };
  deepEqual(overlapping(draft, book.areas.values()).map((a) => a.code), ['SYN-A1']);
  deepEqual(overlapping({ ...draft, prefixes: '60' }, book.areas.values()), []);
  deepEqual(areaIssues({ ...draft, prefixes: '51*' }), { prefixes: '「51*」不是邮编开头：只收数字、字母和连字符' });
  deepEqual(areaPlan(draft, undefined, 'SYN-A9', now).records[0].content, { code: 'SYN-A9', coverage: { country: 'CN', postal_prefixes: ['510'], origin_nodes: ['SYN-N1'] } });
});

// Covers: 恢复是同一条接着登一版；还没开始就取消的改登成「恢复」，不留一段没发生过的停运。
test('停运与恢复', () => {
  const halt = book.halts[0];
  deepEqual(liftPlan(halt, '甲仓', '2026-12-20T00:00:00Z').records[0].content, { code: 'SYN-H1', target_kind: 'NODE', target_code: 'SYN-N1', source: 'SYN-DESK', kind: 'SUSPENSION', effective_at: '2026-12-10T00:00:00Z', lifted_at: '2026-12-20T00:00:00Z' });
  equal(liftPlan(halt, '甲仓', '2026-12-05T00:00:00Z').records[0].content.kind, 'RESUMPTION');
  const draft = { target: { kind: 'LINE', code: 'SYN-L1' }, kind: 'CLOSURE', source: ' SYN-DESK ', start: startNow, ends: true, until: '2026-12-30T00:00' } as const;
  deepEqual(haltPlan(draft, '线路', 'SYN-H9', () => 'x', since).records[0].content, { code: 'SYN-H9', target_kind: 'LINE', target_code: 'SYN-L1', kind: 'CLOSURE', source: 'SYN-DESK', effective_at: since });
});

// Covers: 照旧版改选线规则，自动改道的方式与门槛都带得过来；同一项服务已有一份的不收。
test('选线规则', () => {
  const rule = book.rules.get('SYN-S1');
  const minor = (text: string) => (/^\d+$/.test(text) ? Number(text) * 100 : null);
  const draft = strategyDraftOf(rule, networkService, (n) => String(n / 100));
  deepEqual([draft.freeze, draft.auto, draft.threshold, draft.currency], ['1', true, '50', 'CNY']);
  deepEqual(strategyPlan(draft, rule, 'SYN-S1', minor, now).records, []);
  equal('auto_reroute_form' in strategyPlan({ ...draft, auto: false }, rule, 'SYN-S1', minor, now).records[0].content, false);
  deepEqual(Object.keys(strategyIssues(strategyDraftOf(undefined, networkService, String), ['网络产品'], minor)), ['scopes', 'currency', 'freeze']);
});

test('新的一版要晚于登好的那一版', () => {
  const versions = [row({ version: 2, effectiveFrom: '2027-01-01T00:00:00Z' }), row({})];
  const read = (wall: string) => (wall ? `${wall}:00Z` : null);
  equal(startIssue(startNow, versions, read, now, (at) => at.slice(0, 10)), '已经登好一版从 2027-01-01 起用，新的要晚于它');
  equal(startIssue({ mode: 'at', at: '2027-01-02T00:00' }, versions, read, now, String), '');
  equal(startIssue({ mode: 'at', at: '' }, [], read, now, String), '填从何时起用');
  equal(startIssue(startNow, [row({ effectiveTo: '2027-02-01T00:00:00Z' })], read, now, (at) => at.slice(0, 10)), '上一版写明用到 2027-02-01，新的从那时起用');
});

/** 记得住登过什么的一本假册子；`drop` 是第几次登记没等到答复（其实已经登上）。 */
function register(drop = -1) {
  const store: { family: string; code: string; row: NetworkVersionRecord }[] = [];
  let turn = 0;
  const tools = {
    versions: async ({ family, subject }: { family: string; subject: { code: string } }) => ({ kind: 'outcome', status: 200, body: store.filter((r) => r.family === family && r.code === subject.code).map((r) => r.row) }),
    register: async (family: string, snapshot: Record<string, never>) => {
      const s = snapshot as Record<string, unknown>;
      store.push({ family, code: String(s.code ?? s.target_code), row: { version: s.version as number, effectiveFrom: s.effective_from as string, code: s.code as string, displayName: s.display_name as string, businessTimezone: s.business_timezone as string, targetKind: s.target_kind as string, targetCode: s.target_code as string, processingMinutes: s.processing_minutes as number, bufferMinutes: s.buffer_minutes as number, fromNode: s.from_node as string, toNode: s.to_node as string } });
      return (turn += 1) - 1 === drop ? { kind: 'transport', message: 'down' } : { kind: 'outcome', status: 200, body: { outcome: 'REGISTERED' } };
    },
    zones: async () => ({ kind: 'outcome', status: 200, body: { outcome: 'REGISTERED' } }),
  } as unknown as RunTools;
  return { store, tools };
}

// Covers: 登到一半关了表单选「停下」，后面的几步不再登。
test('停下就真的停下', async () => {
  const { store, tools } = register();
  const plan = nodePlan({ ...nodeDraftOf(undefined, 'UTC'), name: '丁仓', processing: { value: '4', unit: 'HOUR' } }, undefined, 'SYN-N9', now);
  equal(await runPlan(plan, since, new Map(), tools, () => !store.length), '停下了');
  deepEqual(store.map((r) => r.family), ['node']);
});

// Covers: 登到一半断了，再按一次接着登没登的，登上了的不重复；中途改了内容，接着自己那一版往下排。
test('断了接着登', async () => {
  const { store, tools } = register(1);
  const landed: Landed = new Map();
  const plan = (hours: string, name = '丁仓') => nodePlan({ ...nodeDraftOf(undefined, 'UTC'), name, processing: { value: hours, unit: 'HOUR' } }, undefined, 'SYN-N9', now);
  equal((await runPlan(plan('4'), since, landed, tools)).includes('没有等到答复'), true);
  equal(await runPlan(plan('4'), since, landed, tools), '');
  deepEqual(store.map((r) => [r.family, r.row.version]), [['node', 1], ['service-calendar', 1]]);
  equal((await runPlan(plan('5'), since, landed, tools)).includes('往后挪一点再登'), true);
  equal(await runPlan(plan('5'), '2026-12-02T00:00:00Z', landed, tools), '');
  deepEqual(store.map((r) => [r.family, r.row.version]), [['node', 1], ['service-calendar', 1], ['service-calendar', 2]]);
});

// Covers: 定了将来的时间、登到一半断了：重读册子以后，自己登上的那一版不算「已经登好一版」，照原样接着登得完；改过的才要另定时间。
test('定了将来的时间也接得上', async () => {
  const later = '2027-01-05T00:00:00Z';
  const node = book.nodes.get('SYN-N1')!;
  const draft = { ...nodeDraftOf(node, ''), name: '甲仓新名', processing: { value: '6', unit: 'HOUR' } } as const;
  const plan = nodePlan(draft, node, node.code, Date.parse(later));
  const landed: Landed = new Map([['node  SYN-N1', [{ version: 2, content: plan.records[0].content }]]]);
  const reread = networkBookOf(records({ node: [row({ code: 'SYN-N1', version: 2, displayName: '甲仓新名', businessTimezone: 'Asia/Shanghai', effectiveFrom: later }), row({ ...records().node[0], effectiveTo: later }), ...records().node.slice(1)] }), () => undefined, now);
  const start = { mode: 'at', at: later } as const;
  const issue = (own: Plan, marks: Landed) => startIssue(start, versionsIn(own, reread, marks), (wall) => wall, now, (at) => at.slice(0, 10));
  equal(issue(plan, landed), '');
  equal(issue(plan, new Map()), '已经登好一版从 2027-01-05 起用，新的要晚于它');
  equal(issue(nodePlan({ ...draft, name: '又改了' }, node, node.code, Date.parse(later)), landed), '已经登好一版从 2027-01-05 起用，新的要晚于它');
});

// Covers: 答复丢了、其实已经登上，改了内容再登：认得出册上那一版是自己的，接着排第二版，不另取一个编号，也不说被人占了。
test('答复丢了改一个字再登', async () => {
  const { store, tools } = register(0);
  const landed: Landed = new Map();
  const plan = (name: string) => nodePlan({ ...nodeDraftOf(undefined, 'UTC'), name, processing: { value: '4', unit: 'HOUR' } }, undefined, 'SYN-N9', now);
  equal((await runPlan(plan('丁仓'), since, landed, tools)).includes('没有等到答复'), true);
  equal(await runPlan(plan('丁仓甲'), '2026-12-02T00:00:00Z', landed, tools), '');
  deepEqual(store.map((r) => [r.family, r.code, r.row.version, r.row.displayName]), [['node', 'SYN-N9', 1, '丁仓'], ['node', 'SYN-N9', 2, '丁仓甲'], ['service-calendar', 'SYN-N9', 1, undefined]]);
});

// Covers: 编码被别人用了、别人刚登了新的一版，都停下说明，不盖过去。
test('别人先登了就停下', async () => {
  const { store, tools } = register();
  store.push({ family: 'connection', code: 'SYN-C1', row: row({ code: 'SYN-C1', fromNode: 'SYN-N1', toNode: 'SYN-N3' }) });
  const draft = { code: '', from: 'SYN-N1', to: 'SYN-N2', transit: { value: '1', unit: 'DAY' }, start: startNow } as const;
  equal(await runPlan(connectionPlan(draft, undefined, 'SYN-C1', book, now), since, new Map(), tools), '编码 SYN-C1 已经有人用了，换一个再登。');
  store.push({ family: 'node', code: 'SYN-N1', row: row({ code: 'SYN-N1', version: 2, displayName: '别人改的' }) });
  const node = book.nodes.get('SYN-N1')!;
  equal(await runPlan(nodePlan({ ...nodeDraftOf(node, ''), name: '我改的' }, node, 'SYN-N1', now), since, new Map(), tools), '网点「我改的」刚有人改过。取消后重新打开，看过新的再改。');
  equal(store.length, 2);
});
