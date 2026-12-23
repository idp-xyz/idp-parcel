import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ProductChannelMappingRecord } from './api';
import { latestMappings, mappingCovers, mappingsOfProduct, newMappingId, versionsNeedingChannels, versionsWithoutChannels } from './product-channel-coverage';

const now = new Date('2026-03-01T00:00:00Z');
const label = (version: string, effectiveStartsAt = '2026-01-01T00:00:00Z') => ({
  objectId: 'SYN-PROD-01',
  version,
  form: 'LABEL_CHANNEL_SERVICE',
  effectiveStartsAt,
});
const mapping = (productVersionLabel: string, channels: string[] = ['SYN-CH-A'], window: { effectiveStartsAt?: string; effectiveEndsAt?: string } = {}) => ({
  productObjectId: 'SYN-PROD-01',
  productVersionLabel,
  channels,
  effectiveStartsAt: '2026-01-01T00:00:00Z',
  ...window,
});

test('同一条设置只有最新一笔起作用', () => {
  const rows = [
    { mappingId: 'SYN-MAP-01', revision: 2 },
    { mappingId: 'SYN-MAP-01', revision: 1 },
    { mappingId: 'SYN-MAP-02', revision: 1 },
  ];
  deepEqual(latestMappings(rows), [rows[0], rows[2]]);
});

const registered = (mappingId: string, revision: number, change: Partial<ProductChannelMappingRecord> = {}): ProductChannelMappingRecord => ({
  tenantId: 'SYN-TENANT-01',
  mappingId,
  revision,
  productObjectId: 'SYN-PROD-01',
  productVersionLabel: 'v1',
  channels: ['SYN-CH-A'],
  basis: 'SYN-BASIS-01',
  effectiveStartsAt: '2026-01-03T16:00:00Z',
  registeredAt: '2026-01-03T08:00:00Z',
  ...change,
});
const v1 = { productId: 'SYN-PROD-01', version: 'v1' };

test('这一版已有的设置只列它自己的，各取最新一笔，此刻有效的在前', () => {
  const other = registered('SYN-MAP-09', 1, { productVersionLabel: 'v2' });
  const ended = registered('SYN-MAP-03', 1, { effectiveEndsAt: '2026-02-01T00:00:00Z', registeredAt: '2026-01-09T00:00:00Z' });
  deepEqual(
    mappingsOfProduct([ended, registered('SYN-MAP-01', 1), registered('SYN-MAP-01', 2), other], v1, now).map((row) => [row.mappingId, row.revision]),
    [
      ['SYN-MAP-01', 2],
      ['SYN-MAP-03', 1],
    ],
  );
});

test('新起一条的编号带着产品与版本，册上有了就往后数', () => {
  equal(newMappingId(v1, []), 'MAP-SYN-PROD-01-v1');
  equal(newMappingId(v1, [registered('MAP-SYN-PROD-01-v1', 1), registered('MAP-SYN-PROD-01-v1-2', 1)]), 'MAP-SYN-PROD-01-v1-3');
});

test('有效期含起点、不含终点', () => {
  const window = { effectiveStartsAt: '2026-01-01T00:00:00Z', effectiveEndsAt: '2026-02-01T00:00:00Z' };
  equal(mappingCovers(window, Date.parse('2026-01-01T00:00:00Z')), true);
  equal(mappingCovers(window, Date.parse('2026-02-01T00:00:00Z')), false);
});

test('按版本判：旧版设过不代新版；空渠道与已经结束的都算没有', () => {
  const missing = (products: ReturnType<typeof label>[], mappings: ReturnType<typeof mapping>[]) =>
    versionsWithoutChannels(products, mappings, now).map((product) => product.version);
  deepEqual(missing([label('v1'), label('v2')], [mapping('v1')]), ['v2']);
  deepEqual(missing([label('v1')], [mapping('v1', [])]), ['v1']);
  deepEqual(missing([label('v1')], [mapping('v1', ['SYN-CH-A'], { effectiveEndsAt: '2026-02-01T00:00:00Z' })]), ['v1']);
});

test('网络服务产品按租户自己的登记判：别的版本设过渠道，新版就也要；从没设过、已经结束的不要；明说没有渠道的算答过', () => {
  const network = (version: string) => ({ ...label(version), form: 'NETWORK_SERVICE' });
  deepEqual(versionsWithoutChannels([network('v1')], [], now), []);
  deepEqual(versionsWithoutChannels([network('v2')], [mapping('v1')], now), [network('v2')]);
  deepEqual(versionsWithoutChannels([network('v2')], [mapping('v1'), mapping('v2', [])], now), []);
  deepEqual(versionsNeedingChannels([network('v2'), { ...network('v1'), objectId: 'SYN-PROD-02' }], [mapping('v1')], now), [network('v2')]);
  deepEqual(versionsWithoutChannels([network('v2')], [mapping('v1', ['SYN-CH-A'], { effectiveEndsAt: '2026-02-01T00:00:00Z' })], now), [], '设置结束了就是不再走渠道');
});

test('还没生效的版本看它生效那一刻：设置也从那时起就算齐', () => {
  const upcoming = label('v2', '2026-04-01T00:00:00Z');
  deepEqual(versionsWithoutChannels([upcoming], [mapping('v2', ['SYN-CH-A'], { effectiveStartsAt: '2026-04-01T00:00:00Z' })], now), []);
  deepEqual(versionsWithoutChannels([upcoming], [mapping('v2', ['SYN-CH-A'], { effectiveStartsAt: '2026-04-02T00:00:00Z' })], now), [upcoming]);
});
