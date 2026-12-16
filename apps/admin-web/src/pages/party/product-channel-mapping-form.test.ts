import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ProductChannelMappingRecord, ServiceProductRecord } from './api';
import {
  declaredChannels,
  draftContinuing,
  draftForProduct,
  emptyProductChannelMappingDraft,
  mappingsOfProduct,
  newMappingId,
  previousMappingOf,
  productChannelMappingDirty,
  productChannelMappingGaps,
  productChannelMappingPayload,
  productKeyOf,
  productOfKey,
  productOptionsOf,
  type ProductChannelMappingDraft,
} from './product-channel-mapping-form';

const zone = 'Asia/Shanghai';
const product = { productId: 'SYN-PROD-01', version: 'v1', scope: 'SYN-SCOPE-01' };
const now = new Date('2026-03-01T00:00:00Z');

const filled = (change: Partial<ProductChannelMappingDraft> = {}): ProductChannelMappingDraft => ({
  product: productKeyOf(product),
  mappingId: 'SYN-MAP-01',
  revision: '1',
  channels: ['SYN-CH-A', ' SYN-CH-B '],
  noChannels: false,
  basis: 'SYN-BASIS-01',
  effectiveStartsAt: '2026-01-04T00:00:00',
  effectiveEndsAt: '',
  ...change,
});

const mapping = (
  mappingId: string,
  revision: number,
  channels: string[] = ['SYN-CH-A'],
  change: Partial<ProductChannelMappingRecord> = {},
): ProductChannelMappingRecord => ({
  tenantId: 'SYN-TENANT-01',
  mappingId,
  revision,
  productObjectId: 'SYN-PROD-01',
  productVersionLabel: 'v1',
  channels,
  basis: 'SYN-BASIS-01',
  effectiveStartsAt: '2026-01-03T16:00:00Z',
  registeredAt: '2026-01-03T08:00:00Z',
  ...change,
});

const version = (label: string, change: Partial<ServiceProductRecord> = {}): ServiceProductRecord => ({
  objectId: 'SYN-PROD-01',
  version: label,
  scope: 'SYN-SCOPE-01',
  status: 'PUBLISHED',
  effectiveStartsAt: '2026-01-01T00:00:00Z',
  publishedAt: '2026-01-01T00:00:00Z',
  form: 'LABEL_CHANNEL_SERVICE',
  ...change,
});

test('产品版本的键拆得回原来的三格；候选显名称、编号、版本与范围叫法', () => {
  deepEqual(productOfKey(productKeyOf(product)), product);
  equal(productOfKey(''), null);
  const row = version('v1', { displayName: '合成快递', scopeName: '合成主业务' });
  deepEqual(productOptionsOf([row], now), [{ value: productKeyOf(product), label: '合成快递 · SYN-PROD-01 · v1（合成主业务）' }]);
  equal(productOptionsOf([version('v2', { objectId: 'SYN-PROD-02' })], now)[0].label, 'SYN-PROD-02 · v2（SYN-SCOPE-01）');
});

test('候选只列在用的版本，还没生效的也列；已经让位的不列，正在改它的除外', () => {
  const retired = version('v1', { retiredAt: '2026-02-01T00:00:00Z' });
  const upcoming = version('v2', { effectiveStartsAt: '2026-04-01T00:00:00Z' });
  deepEqual(
    productOptionsOf([retired, upcoming], now).map((option) => productOfKey(option.value)?.version),
    ['v2'],
  );
  equal(productOptionsOf([retired, upcoming], now, productKeyOf(product)).length, 2);
});

test('渠道去空白、去空行、去重，先后不变', () => {
  deepEqual(declaredChannels({ channels: [' SYN-CH-B ', '', 'SYN-CH-A', 'SYN-CH-B'] }), ['SYN-CH-B', 'SYN-CH-A']);
});

test('空表单逐格报问题；渠道要么写出来要么明说没有，两样都有也不行', () => {
  const paths = productChannelMappingGaps(emptyProductChannelMappingDraft(), zone).map((gap) => gap.path);
  deepEqual(paths, ['product', 'channels', 'basis', 'effectiveStartsAt']);
  equal(productChannelMappingGaps(filled(), zone).length, 0);
  equal(productChannelMappingGaps(filled({ channels: [''], noChannels: true }), zone).length, 0);
  deepEqual(
    productChannelMappingGaps(filled({ noChannels: true }), zone).map((gap) => gap.path),
    ['channels'],
  );
});

test('结束时间要晚于开始时间', () => {
  deepEqual(
    productChannelMappingGaps(filled({ effectiveEndsAt: '2026-01-04T00:00:00' }), zone).map((gap) => gap.path),
    ['effectiveEndsAt'],
  );
  equal(productChannelMappingGaps(filled({ effectiveEndsAt: '2026-02-01T00:00:00' }), zone).length, 0);
});

test('载荷：范围取所选产品版本的范围，时刻换成 UTC；明说没有渠道就送空数组', () => {
  deepEqual(productChannelMappingPayload(filled(), zone), {
    scope: 'SYN-SCOPE-01',
    mappings: [
      {
        mappingId: 'SYN-MAP-01',
        revision: 1,
        productId: 'SYN-PROD-01',
        productVersion: 'v1',
        channels: ['SYN-CH-A', 'SYN-CH-B'],
        basis: 'SYN-BASIS-01',
        effectiveStartsAt: '2026-01-03T16:00:00Z',
      },
    ],
  });
  const none = productChannelMappingPayload(filled({ channels: [''], noChannels: true, effectiveEndsAt: '2026-02-01T00:00:00' }), zone);
  deepEqual(none?.mappings[0].channels, []);
  equal(none?.mappings[0].effectiveEndsAt, '2026-01-31T16:00:00Z');
  equal(productChannelMappingPayload(emptyProductChannelMappingDraft(), zone), null);
});

test('设置编号带着产品与版本，册上有了就往后数', () => {
  equal(newMappingId(product, []), 'MAP-SYN-PROD-01-v1');
  equal(newMappingId(product, [mapping('MAP-SYN-PROD-01-v1', 1), mapping('MAP-SYN-PROD-01-v1-2', 1)]), 'MAP-SYN-PROD-01-v1-3');
});

test('选定版本：设过的接着改，取最新一笔、序号加一，点过来的渠道加进去', () => {
  const { draft, origin } = draftForProduct(version('v1'), [mapping('SYN-MAP-01', 1), mapping('SYN-MAP-01', 3, ['SYN-CH-B'])], now, zone, 'SYN-CH-C');
  equal(origin.kind, 'continued');
  deepEqual([draft.mappingId, draft.revision, draft.channels, draft.basis], ['SYN-MAP-01', '4', ['SYN-CH-B', 'SYN-CH-C'], '']);
  equal(draft.effectiveStartsAt, '2026-01-04T00:00:00', '开始时间留原来的');
});

test('选定版本：原来那条已经结束的，带出时去掉那个过去的结束时间', () => {
  const ended = mapping('SYN-MAP-01', 2, ['SYN-CH-A'], { effectiveEndsAt: '2026-02-01T00:00:00Z' });
  const { draft, origin } = draftForProduct(version('v1'), [ended], now, zone);
  ok(origin.kind === 'continued' && origin.reopened);
  equal(draft.effectiveEndsAt, '');
  equal(draftContinuing(ended, productKeyOf(product), zone).effectiveEndsAt, '2026-02-01T08:00:00', '点「修改」进来的照原样带');
});

test('选定版本：没设过的照同一产品最近设过的版本带出渠道，从版本生效那一刻起', () => {
  const old = mapping('SYN-MAP-01', 1, ['SYN-CH-A', 'SYN-CH-B']);
  const emptied = mapping('SYN-MAP-02', 1, [], { productVersionLabel: 'v2', effectiveStartsAt: '2026-02-01T00:00:00Z' });
  const upcoming = version('v3', { effectiveStartsAt: '2026-04-01T00:00:00Z' });
  const { draft, origin } = draftForProduct(upcoming, [old, emptied], now, zone);
  ok(origin.kind === 'copied' && origin.from.productVersionLabel === 'v1', '空的那一条没有渠道可照');
  deepEqual([draft.mappingId, draft.revision, draft.channels], ['MAP-SYN-PROD-01-v3', '1', ['SYN-CH-A', 'SYN-CH-B']]);
  equal(draft.effectiveStartsAt, '2026-04-01T08:00:00');
  equal(previousMappingOf([emptied], { productId: 'SYN-PROD-01', version: 'v3' }), null);
  const blank = draftForProduct(version('v1'), [], now, zone);
  equal(blank.origin.kind, 'blank');
  deepEqual([blank.draft.channels, blank.draft.effectiveStartsAt], [[''], '2026-03-01T08:00:00']);
});

test('这个产品版本已有的设置只列它自己的；没选产品就不列', () => {
  const other = { ...mapping('SYN-MAP-09', 1), productObjectId: 'SYN-PROD-02' };
  deepEqual(
    mappingsOfProduct([mapping('SYN-MAP-01', 1), mapping('SYN-MAP-01', 2), other], product, now).map((row) => [row.mappingId, row.revision]),
    [['SYN-MAP-01', 2]],
  );
  deepEqual(mappingsOfProduct([mapping('SYN-MAP-01', 2)], null, now), []);
  const ended = mapping('SYN-MAP-02', 1, ['SYN-CH-A'], { effectiveEndsAt: '2026-02-01T00:00:00Z', registeredAt: '2026-02-01T00:00:00Z' });
  deepEqual(
    mappingsOfProduct([ended, mapping('SYN-MAP-01', 1)], product, now).map((row) => row.mappingId),
    ['SYN-MAP-01', 'SYN-MAP-02'],
    '有效的排在后登的前面',
  );
});

test('动过没有对着选定版本时带出来的那一份比：只选了版本不算', () => {
  const opened = filled({ basis: '' });
  equal(productChannelMappingDirty(opened, opened), false);
  equal(productChannelMappingDirty({ ...opened, channels: [...opened.channels, ''] }, opened), false, '多一行空的不算');
  equal(productChannelMappingDirty({ ...opened, channels: ['SYN-CH-A'] }, opened), true);
  equal(productChannelMappingDirty({ ...opened, noChannels: true }, opened), true);
  equal(productChannelMappingDirty({ ...opened, basis: 'SYN-BASIS-02' }, opened), true);
});
