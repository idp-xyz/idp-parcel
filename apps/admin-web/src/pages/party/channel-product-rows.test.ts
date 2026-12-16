import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ChannelAccountUseRecord, ChannelProductRecord, ProductChannelMappingRecord } from './api';
import {
  channelAccountUseHistoryOf,
  channelAccountUseStandingLabel,
  channelProductHistoryOf,
  channelProductStandingLabel,
  mappingHistoryOf,
  mappingStandingLabel,
} from './channel-product-rows';
import { emptyNameDirectory } from './ref-links';

const at = new Date('2026-03-01T00:00:00Z');

test('在用与否按区间对时点现算；停用的渠道与结束的设置各有各的词', () => {
  equal(channelProductStandingLabel({ effectiveStartsAt: '2026-01-01T00:00:00Z' }, at), '在用');
  equal(channelProductStandingLabel({ effectiveStartsAt: '2026-04-01T00:00:00Z' }, at), '未生效');
  const over = { effectiveStartsAt: '2026-01-01T00:00:00Z', effectiveEndsAt: '2026-03-01T00:00:00Z' };
  equal(channelProductStandingLabel(over, at), '已停用');
  equal(mappingStandingLabel(over, at), '已结束');
});

test('授权：撤销压过区间；约在以后撤销的到那时之前还有效；没撤销按区间答', () => {
  const live = { status: 'PUBLISHED' as const, effectiveStartsAt: '2026-01-01T00:00:00Z' };
  equal(channelAccountUseStandingLabel(live, at), '有效');
  equal(channelAccountUseStandingLabel({ ...live, effectiveEndsAt: '2026-02-01T00:00:00Z' }, at), '已到期');
  equal(channelAccountUseStandingLabel({ ...live, effectiveStartsAt: '2026-05-01T00:00:00Z' }, at), '未生效');
  equal(channelAccountUseStandingLabel({ ...live, status: 'REVOKED', effectiveStartsAt: '2026-05-01T00:00:00Z' }, at), '已撤销');
  equal(channelAccountUseStandingLabel({ ...live, status: 'REVOKED', revokedAt: '2026-03-01T00:00:00Z' }, at), '已撤销');
  equal(channelAccountUseStandingLabel({ ...live, status: 'REVOKED', revokedAt: '2026-03-02T00:00:00Z' }, at), '有效');
});

test('渠道产品的修订历史：新的在前，单位写名称，承运商没声明就不写', () => {
  const row = (revision: number, carrierPartyId?: string): ChannelProductRecord => ({
    tenantId: 'SYN-TENANT-01',
    channelProductId: 'SYN-CH-A',
    revision,
    name: '合成渠道 A',
    providerPartyId: 'SYN-PARTY-PROVIDER-01',
    ...(carrierPartyId ? { carrierPartyId } : {}),
    basis: 'SYN-BASIS-01',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    registeredAt: '2026-01-01T00:00:00Z',
  });
  const directory = { ...emptyNameDirectory, parties: new Map([['SYN-PARTY-PROVIDER-01', '合成渠道商']]) };
  const history = channelProductHistoryOf([row(1), row(2, 'SYN-PARTY-CARRIER-01')], directory);
  deepEqual(
    history.map((entry) => [entry.version, entry.label]),
    [
      ['2', '第 2 版'],
      ['1', '第 1 版'],
    ],
  );
  ok(history[0].note?.includes('服务方：合成渠道商'));
  ok(history[0].note?.includes('承运商：SYN-PARTY-CARRIER-01'), '没读到名称就显编号');
  equal(history[1].note?.includes('承运商'), false);
});

test('产品渠道设置的修订历史写渠道名称；明说没有渠道的如实写', () => {
  const row = (revision: number, channels: string[]): ProductChannelMappingRecord => ({
    tenantId: 'SYN-TENANT-01',
    mappingId: 'SYN-MAP-01',
    revision,
    productObjectId: 'SYN-PROD-01',
    productVersionLabel: 'v1',
    channels,
    basis: 'SYN-BASIS-01',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    registeredAt: '2026-01-01T00:00:00Z',
  });
  const history = mappingHistoryOf([row(1, []), row(2, ['SYN-CH-A'])], (id) => (id === 'SYN-CH-A' ? '合成渠道 A' : id));
  ok(history[0].note?.startsWith('渠道：合成渠道 A'));
  ok(history[1].note?.startsWith('渠道：没有可走的渠道'));
});

test('授权的修订历史：撤销那一笔写出时刻与依据', () => {
  const row = (revision: number, change: Partial<ChannelAccountUseRecord> = {}) =>
    ({
      authorizationId: 'SYN-CAU-01',
      revision,
      status: 'PUBLISHED',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      publishedAt: '2026-01-01T00:00:00Z',
      registeredAt: '2026-01-01T00:00:00Z',
      ...change,
    }) as ChannelAccountUseRecord;
  const history = channelAccountUseHistoryOf([row(1), row(2, { status: 'REVOKED', revokedAt: '2026-02-01T00:00:00Z', revocationBasis: 'SYN-REVOKE-01' })]);
  ok(history[0].closure?.includes('SYN-REVOKE-01'));
  equal(history[1].closure, undefined);
});
