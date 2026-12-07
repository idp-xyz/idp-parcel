import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ProductChannelMappingRecord, ServiceProductRecord } from './api';
import {
  declaredChannels,
  emptyProductChannelMappingDraft,
  mappingsOfProduct,
  nextRevisionOf,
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

const mapping = (mappingId: string, revision: number, channels: string[] = ['SYN-CH-A']): ProductChannelMappingRecord => ({
  tenantId: 'SYN-TENANT-01',
  mappingId,
  revision,
  productObjectId: 'SYN-PROD-01',
  productVersionLabel: 'v1',
  channels,
  basis: 'SYN-BASIS-01',
  effectiveStartsAt: '2026-01-03T16:00:00Z',
  registeredAt: '2026-12-03T08:00:00Z',
});

test('产品版本的键拆得回原来的三格；候选显名称、编号、版本与范围叫法', () => {
  deepEqual(productOfKey(productKeyOf(product)), product);
  equal(productOfKey(''), null);
  const row = {
    objectId: 'SYN-PROD-01',
    version: 'v1',
    scope: 'SYN-SCOPE-01',
    displayName: '合成快递',
    scopeName: '合成主业务',
  } as ServiceProductRecord;
  deepEqual(productOptionsOf([row]), [{ value: productKeyOf(product), label: '合成快递 · SYN-PROD-01 · v1（合成主业务）' }]);
  const bare = { objectId: 'SYN-PROD-02', version: 'v2', scope: 'SYN-SCOPE-01' } as ServiceProductRecord;
  equal(productOptionsOf([bare])[0].label, 'SYN-PROD-02 · v2（SYN-SCOPE-01）');
});

test('渠道去空白、去空行、去重，先后不变', () => {
  deepEqual(declaredChannels({ channels: [' SYN-CH-B ', '', 'SYN-CH-A', 'SYN-CH-B'] }), ['SYN-CH-B', 'SYN-CH-A']);
});

test('空表单逐格报问题；渠道要么写出来要么明说没有，两样都有也不行', () => {
  const paths = productChannelMappingGaps(emptyProductChannelMappingDraft(), zone).map((gap) => gap.path);
  deepEqual(paths, ['product', 'channels', 'mappingId', 'revision', 'basis', 'effectiveStartsAt']);
  equal(productChannelMappingGaps(filled(), zone).length, 0);
  equal(productChannelMappingGaps(filled({ channels: [''], noChannels: true }), zone).length, 0);
  deepEqual(
    productChannelMappingGaps(filled({ noChannels: true }), zone).map((gap) => gap.path),
    ['channels'],
  );
});

test('更新序号只收 1 起的整数；结束时间要晚于开始时间', () => {
  for (const revision of ['0', '-1', '1.5', 'x', '']) {
    deepEqual(
      productChannelMappingGaps(filled({ revision }), zone).map((gap) => gap.path),
      ['revision'],
      revision,
    );
  }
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

test('更新序号的建议：册上有这个编号取最新一笔加一，没有就是 1', () => {
  const register = [mapping('SYN-MAP-01', 1), mapping('SYN-MAP-01', 3), mapping('SYN-MAP-02', 7)];
  equal(nextRevisionOf(register, 'SYN-MAP-01'), 4);
  equal(nextRevisionOf(register, ' SYN-MAP-02 '), 8);
  equal(nextRevisionOf(register, 'SYN-MAP-NEW'), 1);
});

test('这个产品版本已有的设置只列它自己的；没选产品就不列', () => {
  const other = { ...mapping('SYN-MAP-09', 1), productObjectId: 'SYN-PROD-02' };
  deepEqual(
    mappingsOfProduct([mapping('SYN-MAP-01', 2), other], product).map((row) => row.mappingId),
    ['SYN-MAP-01'],
  );
  deepEqual(mappingsOfProduct([mapping('SYN-MAP-01', 2)], null), []);
});

test('有没提交的输入：空表单不算，动过任何一格都算', () => {
  equal(productChannelMappingDirty(emptyProductChannelMappingDraft()), false);
  equal(productChannelMappingDirty({ ...emptyProductChannelMappingDraft(), noChannels: true }), true);
  equal(productChannelMappingDirty({ ...emptyProductChannelMappingDraft(), channels: ['SYN-CH-A'] }), true);
  // 更新序号是算出来的建议，光有它不算人填过东西。
  equal(productChannelMappingDirty({ ...emptyProductChannelMappingDraft(), revision: '1' }), false);
});
