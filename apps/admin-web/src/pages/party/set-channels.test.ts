// Covers: 「设渠道」变成要登的几笔——接着改原来那条、加减落在哪一条、晚开始的渠道跟着挪、停用的拦下；拖放与对照的改动归成一个产品一份。
import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ChannelProductRecord, ProductChannelMappingRecord, ServiceProductRecord } from './api';
import { channelCoverOf, type ChannelCover } from './channel-cover';
import { bookOf } from './party-network';
import { cellKey, channelVerdict, paintSpots, planChannels, rebaseChannels, spotIssue, spotsBetween, stepSpot, unpaint, wishesOf, wishWords, type MatrixSpot } from './set-channels';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2026-01-01T00:00:00Z';
const book = bookOf({ parties: [], relations: [], entities: [], accounts: null, contracts: null, keys: null, agreements: null, uses: null, contacts: null }, now);
const product = (version = 'v1', more: Partial<ServiceProductRecord> = {}): ServiceProductRecord => ({ objectId: 'SYN-P', version, scope: 'SYN-SCOPE', status: 'EFFECTIVE', form: 'LABEL_CHANNEL_SERVICE', displayName: '合成快递', effectiveStartsAt: since, publishedAt: since, ...more });
const channel = (id: string, more: Partial<ChannelProductRecord> = {}): ChannelProductRecord => ({ tenantId: 'SYN-T', channelProductId: id, revision: 1, name: id + ' 渠道', providerPartyId: 'SYN-S1', basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since, ...more });
const mapping = (channels: string[], more: Partial<ProductChannelMappingRecord> = {}): ProductChannelMappingRecord => ({ tenantId: 'SYN-T', mappingId: 'SYN-M1', revision: 3, productObjectId: 'SYN-P', productVersionLabel: 'v1', channels, basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since, ...more });
const cover = ({ products = [product()], channels = ['A', 'B', 'C'].map((id) => channel(id)), mappings = [mapping(['A', 'B'])] }: { products?: ServiceProductRecord[]; channels?: ChannelProductRecord[]; mappings?: ProductChannelMappingRecord[] } = {}): ChannelCover =>
  channelCoverOf({ registers: { products, channels, mappings, uses: [], agreements: [], cards: [], sourcings: [] }, drafts: [], book, scopes: new Map() });
const plan = (c: ChannelCover, want: string[], more: Partial<Parameters<typeof planChannels>[3]> = {}, key = 'SYN-P@v1') => planChannels(c.byProduct.get(key)!, want, c, { basis: ' SYN-DOC-2 ', ...more });
const sent = (p: ReturnType<typeof plan>) => p.snapshots.map(({ mappings: [m] }) => [m.mappingId, m.revision, m.channels, m.effectiveStartsAt, m.effectiveEndsAt]);

test('接着改原来那条：序号往下数，起点照原来，依据去掉首尾空格', () => {
  const p = plan(cover(), ['A', 'C']);
  deepEqual(sent(p), [['SYN-M1', 4, ['A', 'C'], since, undefined]]);
  deepEqual([p.added, p.dropped, p.caution, p.problems], [['C'], ['B'], '', []]);
  equal(p.snapshots[0].mappings[0].basis, 'SYN-DOC-2');
  equal(p.snapshots[0].scope, 'SYN-SCOPE');
});

test('没有改动就一笔都不登', () => {
  deepEqual(plan(cover(), ['A', 'B']).snapshots, []);
  deepEqual(plan(cover(), ['B', 'A']).snapshots, [], '只是先后不同也不算');
  deepEqual(plan(cover({ mappings: [mapping([])] }), []).snapshots, []);
});

test('没设过的新起一条，从此刻开始；还没生效的版本从它生效那一刻开始', () => {
  deepEqual(sent(plan(cover({ mappings: [] }), ['A'])), [['MAP-SYN-P-v1', 1, ['A'], '2026-03-01T00:00:00.000Z', undefined]]);
  const later = '2026-05-01T00:00:00.000Z';
  deepEqual(sent(plan(cover({ products: [product('v1', { effectiveStartsAt: later })], mappings: [] }), ['A']))[0][3], later);
});

test('加一个登记得更晚的渠道：起点挪到它开始那一刻，已经开始了的不算断', () => {
  const channels = [channel('A'), channel('B'), channel('C', { effectiveStartsAt: '2026-02-10T02:30:00Z' })];
  const p = plan(cover({ channels }), ['A', 'B', 'C']);
  deepEqual([sent(p)[0][3], p.caution], ['2026-02-10T02:30:00.000Z', '']);
  const future = plan(cover({ channels: [channel('A'), channel('B'), channel('C', { effectiveStartsAt: '2026-04-01T00:00:00Z' })] }), ['A', 'B', 'C']);
  equal(sent(future)[0][3], '2026-04-01T00:00:00.000Z');
  ok(future.caution.includes('「C 渠道」2026-04-01 才开始用') && future.caution.includes('没有渠道可走'), future.caution);
  // 头一回设也一样：A 今天就能用，被 C 拖到四月。
  const first = plan(cover({ channels: [channel('A'), channel('C', { effectiveStartsAt: '2026-04-01T00:00:00Z' })], mappings: [] }), ['A', 'C']);
  ok(first.caution.includes('没有渠道可走'), first.caution);
  equal(plan(cover({ channels: [channel('C', { effectiveStartsAt: '2026-04-01T00:00:00Z' })], mappings: [] }), ['C']).caution, '', '本来就没有能用的，不算断');
});

test('停用了的留着：起点在它停用以前还收得下，挪过去了就要去掉', () => {
  const stopped = channel('B', { effectiveEndsAt: '2026-02-05T00:00:00Z' });
  deepEqual(plan(cover({ channels: [channel('A'), stopped, channel('C')] }), ['A', 'B', 'C']).problems, []);
  const p = plan(cover({ channels: [channel('A'), stopped, channel('C', { effectiveStartsAt: '2026-02-10T00:00:00Z' })] }), ['A', 'B', 'C']);
  deepEqual(p.problems, [{ channelId: 'B', text: '「B 渠道」已经停用，去掉它才能保存' }]);
  equal(plan(cover({ channels: [channel('A')] }), ['A', 'B']).problems[0].channelId, 'B', '册上查不到的也要去掉');
});

test('原来那条已经结束：重新用起来，不照搬过去的结束时间', () => {
  deepEqual(sent(plan(cover({ mappings: [mapping(['A'], { effectiveEndsAt: '2026-02-01T00:00:00Z' })] }), ['A', 'B'])), [['SYN-M1', 4, ['A', 'B'], since, undefined]]);
});

test('同一版本有几条：加的进此刻有效的那条，减的从每条里减；减空的那条就此结束', () => {
  const mappings = [mapping(['A']), mapping(['A', 'B'], { mappingId: 'SYN-M2', revision: 1, registeredAt: '2025-12-01T00:00:00Z' }), mapping(['B'], { mappingId: 'SYN-M3', revision: 1, registeredAt: '2025-11-01T00:00:00Z' })];
  deepEqual(sent(plan(cover({ mappings }), ['A', 'C'])), [
    ['SYN-M1', 4, ['A', 'C'], since, undefined],
    ['SYN-M2', 2, ['A'], since, undefined],
    ['SYN-M3', 2, ['B'], since, '2026-03-01T00:00:00.000Z'],
  ]);
  // 只减别的几条里有的，主要的那条不添一笔一模一样的。
  deepEqual(sent(plan(cover({ mappings }), ['A'])).map(([id]) => id), ['SYN-M2', 'SYN-M3']);
  const upcoming = [mapping(['A']), mapping(['B'], { mappingId: 'SYN-M2', revision: 1, effectiveStartsAt: '2026-06-01T00:00:00Z' })];
  deepEqual(sent(plan(cover({ mappings: upcoming }), ['A'])), [['SYN-M2', 2, [], '2026-06-01T00:00:00Z', undefined]]);
  // 点名只改一条时，别的几条不动。
  deepEqual(sent(plan(cover({ mappings }), ['B'], { only: 'SYN-M2' })), [['SYN-M2', 2, ['B'], since, undefined]]);
});

test('填着的时候同事先改了：我加的、减的挪到他改完的上面，他改的留着', () => {
  const before = cover();
  const after = (channels: string[]) => cover({ mappings: [mapping(channels, { revision: 4 })] });
  deepEqual(rebaseChannels(before, after(['A', 'B', 'D']), 'SYN-P@v1', ['A', 'C']), { channels: ['A', 'D', 'C'], added: ['D'], dropped: [] }, '我加 C 去 B，他加 D');
  deepEqual(rebaseChannels(before, after(['B']), 'SYN-P@v1', ['A', 'B', 'C']), { channels: ['B', 'C'], added: [], dropped: ['A'] }, '他去掉的不给他加回来');
  deepEqual(rebaseChannels(before, after(['A', 'B', 'C']), 'SYN-P@v1', ['A', 'B', 'C']), { channels: ['A', 'B', 'C'], added: ['C'], dropped: [] }, '两个人加了同一个');
  const retired = cover({ products: [product('v1', { status: 'RETIRED', retiredAt: '2026-02-01T00:00:00Z' })] });
  equal(rebaseChannels(before, retired, 'SYN-P@v1', ['A']), null, '那一版收了尾，设不了了');
});

test('起止由人改：照改的来，长期有效是空串', () => {
  const c = cover({ mappings: [mapping(['A'], { effectiveEndsAt: '2026-03-10T00:00:00Z' })] });
  equal(sent(plan(c, ['A', 'B']))[0][4], '2026-03-10T00:00:00Z');
  deepEqual(sent(plan(c, ['A'], { endsAt: '' })), [['SYN-M1', 4, ['A'], since, undefined]]);
  const moved = plan(c, ['A'], { startsAt: '2026-04-01T00:00:00Z', endsAt: '' });
  equal(sent(moved)[0][3], '2026-04-01T00:00:00.000Z');
  ok(moved.caution.startsWith('改成从 2026-04-01 算起'), moved.caution);
});

test('拖放：放到产品上是加，放回空着的那一组是去掉；放不得的说为什么', () => {
  const products = [product(), { ...product(), objectId: 'SYN-Q', displayName: '合成专线' }, product('v0', { status: 'EXPIRED', selectionEndsAt: '2026-02-01T00:00:00Z', effectiveStartsAt: '2025-12-01T00:00:00Z' })];
  const c = cover({ products, channels: [channel('A'), channel('B'), channel('Z', { effectiveEndsAt: '2026-02-01T00:00:00Z' })] });
  deepEqual(channelVerdict(c, { channelId: 'A', from: 'SYN-P@v1' }, 'SYN-Q@v1')?.wish, { productKey: 'SYN-Q@v1', channels: ['A'] });
  deepEqual(channelVerdict(c, { channelId: 'A', from: 'SYN-P@v1' }, null)?.wish, { productKey: 'SYN-P@v1', channels: ['B'] });
  equal(channelVerdict(c, { channelId: 'A', from: 'SYN-P@v1' }, 'SYN-P@v1'), null);
  equal(channelVerdict(c, { channelId: 'A' }, null), null);
  equal(channelVerdict(c, { channelId: 'A' }, 'SYN-P@v1')?.text, '合成快递 已经能走它');
  equal(channelVerdict(c, { channelId: 'Z' }, 'SYN-P@v1')?.text, '这个渠道已经停用');
  equal(channelVerdict(c, { channelId: 'A' }, 'SYN-P@v0')?.text, '这一版已经结束');
});

test('对照里涂过的格子归成一个产品一份，涂回来的不算', () => {
  const c = cover();
  const painted = (cells: [string, boolean][]) => new Map(cells.map(([id, on]) => [cellKey('SYN-P@v1', id), on]));
  deepEqual(wishesOf(c, painted([['C', true], ['A', false]])), [{ productKey: 'SYN-P@v1', channels: ['B', 'C'] }]);
  deepEqual(wishesOf(c, painted([['A', true], ['C', false]])), []);
});

// Covers: 对照里点格、按住拖过几格、方向键走格——改不了的跳过，涂回原样不算改动，存下的产品只清自己的记号。
test('格子改不改得了：停用的渠道只能去掉，让位的旧版、没在册的都改不了', () => {
  const stopped = channel('C', { effectiveEndsAt: '2026-02-05T00:00:00Z' });
  const c = cover({ products: [product('v1'), product('v2', { effectiveStartsAt: '2026-02-01T00:00:00Z' })], channels: [channel('A'), channel('B'), stopped], mappings: [mapping(['A']), mapping(['C'], { mappingId: 'SYN-M2', productVersionLabel: 'v2' })] });
  const at = (product: string, channel: string) => spotIssue(c, { product, channel });
  ok(at('SYN-P@v1', 'A').includes('v2 已经接替它'));
  deepEqual([at('SYN-P@v2', 'A'), at('SYN-P@v2', 'C'), at('SYN-P@v2', 'NOPE')], ['', '', '册上查不到它']);
  const other = cover({ channels: [channel('A'), stopped], mappings: [mapping(['A'])] });
  equal(spotIssue(other, { product: 'SYN-P@v1', channel: 'C' }), '这个渠道已经停用');
});

test('涂几格：改不了的跳过，涂回原样就当没动过；存下的只清那几个产品的记号', () => {
  const c = cover();
  const spot = (channel: string): MatrixSpot => ({ product: 'SYN-P@v1', channel });
  const added = paintSpots(c, new Map(), [spot('B'), spot('C'), spot('NOPE')], true);
  deepEqual([...added], [[cellKey('SYN-P@v1', 'C'), true]], '本来就能走的 B 不算改动');
  const both = paintSpots(c, added, [spot('A')], false);
  deepEqual(wishesOf(c, both), [{ productKey: 'SYN-P@v1', channels: ['B', 'C'] }]);
  equal(wishWords(c, wishesOf(c, both)[0]), '合成快递 加「C 渠道」、去掉「A 渠道」');
  equal(wishWords(c, wishesOf(c, added)[0]), '合成快递 加「C 渠道」');
  equal(wishWords(c, { productKey: 'SYN-P@v1', channels: [] }), '合成快递 去掉 2 个', '不止一个的报个数');
  deepEqual([...paintSpots(c, both, [spot('A')], true)], [...added]);
  const others = new Map([...both, [cellKey('SYN-Q@v1', 'A'), true] as const]);
  deepEqual([...unpaint(others, [{ productKey: 'SYN-P@v1', from: ['A', 'B', 'C'].filter((id) => both.get(cellKey('SYN-P@v1', id)) !== false), channels: [] }])].map(([key]) => key), [cellKey('SYN-Q@v1', 'A')]);
});

test('从别的入口存下同一个产品：存进去的格子去掉记号，对照里另外涂的那几格留着', () => {
  const painted = new Map([[cellKey('SYN-P@v1', 'C'), true], [cellKey('SYN-P@v1', 'A'), false]]);
  // 拖一个 D 上去：表单里摆的是册上的 A、B 加 D，涂过的两格都没摆出来。
  deepEqual([...unpaint(painted, [{ productKey: 'SYN-P@v1', from: ['A', 'B', 'D'], channels: ['A', 'B', 'D'] }])], [...painted]);
  // 在那张表单里顺手把 C 也勾上了，就只剩去掉 A 的那一格。
  deepEqual([...unpaint(painted, [{ productKey: 'SYN-P@v1', from: ['A', 'B', 'D'], channels: ['A', 'B', 'C', 'D'] }])], [[cellKey('SYN-P@v1', 'A'), false]]);
  // 照对照里标的打开、又改了主意：看过才存的，记号都去掉。
  deepEqual([...unpaint(painted, [{ productKey: 'SYN-P@v1', from: ['B', 'C'], channels: ['A', 'B'] }])], []);
});

test('拖得快时中间的格补上；斜着跳过去只算落下那一格', () => {
  const [channels, products] = [['A', 'B', 'C'], ['P', 'Q', 'R']];
  const names = (from: MatrixSpot, to: MatrixSpot) => spotsBetween(channels, products, from, to).map((s) => s.product + s.channel);
  deepEqual(names({ product: 'P', channel: 'A' }, { product: 'P', channel: 'C' }), ['PA', 'PB', 'PC']);
  deepEqual(names({ product: 'R', channel: 'B' }, { product: 'P', channel: 'B' }), ['PB', 'QB', 'RB']);
  deepEqual(names({ product: 'P', channel: 'A' }, { product: 'Q', channel: 'C' }), ['QC']);
  deepEqual(names({ product: 'P', channel: '走开了' }, { product: 'P', channel: 'B' }), ['PB']);
});

test('方向键走格：没有光标先落头一格，到边上停住，别的键不管', () => {
  const [channels, products] = [['A', 'B'], ['P', 'Q', 'R']];
  const step = (at: MatrixSpot | null, key: string) => {
    const to = stepSpot(channels, products, at, key);
    return to && to.product + to.channel;
  };
  equal(step(null, 'ArrowDown'), 'PA');
  equal(step({ product: '不在了', channel: 'A' }, 'ArrowRight'), 'PA');
  const at = { product: 'Q', channel: 'A' };
  deepEqual(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].map((key) => step(at, key)), ['QB', 'QA', 'PA', 'RA', 'PA', 'RA']);
  deepEqual([step(at, 'Enter'), stepSpot([], products, at, 'ArrowDown')], [null, null]);
});
