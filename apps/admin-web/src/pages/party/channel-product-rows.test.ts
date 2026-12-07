import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ChannelProductRecord } from './api';
import { channelAccountUseStandingLabel, channelProductHistoryOf, channelProductStandingLabel } from './channel-product-rows';

const at = new Date('2026-03-01T00:00:00Z');

test('渠道产品在用与否按区间对时点现算', () => {
  equal(channelProductStandingLabel({ effectiveStartsAt: '2026-01-01T00:00:00Z' }, at), '在用');
  equal(channelProductStandingLabel({ effectiveStartsAt: '2026-04-01T00:00:00Z' }, at), '还没开始');
  equal(channelProductStandingLabel({ effectiveStartsAt: '2026-01-01T00:00:00Z', effectiveEndsAt: '2026-03-01T00:00:00Z' }, at), '已停用');
});

test('授权：撤销压过区间；没撤销按区间答', () => {
  const live = { status: 'PUBLISHED' as const, effectiveStartsAt: '2026-01-01T00:00:00Z' };
  equal(channelAccountUseStandingLabel(live, at), '有效');
  equal(channelAccountUseStandingLabel({ ...live, effectiveEndsAt: '2026-02-01T00:00:00Z' }, at), '已到期');
  equal(channelAccountUseStandingLabel({ ...live, effectiveStartsAt: '2026-05-01T00:00:00Z' }, at), '还没开始');
  equal(channelAccountUseStandingLabel({ ...live, status: 'REVOKED', effectiveStartsAt: '2026-05-01T00:00:00Z' }, at), '已撤销');
});

test('修订历史新的在前，承运商没声明就不写', () => {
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
  const history = channelProductHistoryOf([row(1), row(2, 'SYN-PARTY-CARRIER-01')]);
  deepEqual(
    history.map((entry) => entry.version),
    ['2', '1'],
  );
  equal(history[0].note?.includes('承运商：SYN-PARTY-CARRIER-01'), true);
  equal(history[1].note?.includes('承运商'), false);
});
