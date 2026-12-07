import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ChannelProductRecord } from './api';
import {
  channelProductDirty,
  channelProductDraftFromRecord,
  channelProductGaps,
  channelProductOfferedAt,
  channelProductOptionsOf,
  channelProductPayload,
  emptyChannelProductDraft,
  nextChannelProductRevisionOf,
  type ChannelProductDraft,
} from './channel-product-form';

const zone = 'Asia/Shanghai';

const filled = (change: Partial<ChannelProductDraft> = {}): ChannelProductDraft => ({
  channelProductId: ' SYN-CH-A ',
  revision: '1',
  name: '合成渠道 A',
  provider: 'SYN-PARTY-PROVIDER-01',
  carrier: '',
  basis: 'SYN-BASIS-01',
  effectiveStartsAt: '2026-01-04T00:00:00',
  effectiveEndsAt: '',
  ...change,
});

const record = (channelProductId: string, revision: number, change: Partial<ChannelProductRecord> = {}): ChannelProductRecord => ({
  tenantId: 'SYN-TENANT-01',
  channelProductId,
  revision,
  name: '合成渠道 A',
  providerPartyId: 'SYN-PARTY-PROVIDER-01',
  basis: 'SYN-BASIS-01',
  effectiveStartsAt: '2026-01-03T16:00:00Z',
  registeredAt: '2026-01-03T16:00:00Z',
  ...change,
});

test('空表单逐格报问题；承运商与结束时间可空', () => {
  deepEqual(
    channelProductGaps(emptyChannelProductDraft(), zone).map((gap) => gap.path),
    ['channelProductId', 'revision', 'name', 'provider', 'basis', 'effectiveStartsAt'],
  );
  equal(channelProductGaps(filled(), zone).length, 0);
  deepEqual(
    channelProductGaps(filled({ effectiveEndsAt: '2026-01-04T00:00:00' }), zone).map((gap) => gap.path),
    ['effectiveEndsAt'],
  );
});

test('载荷装在 channelProducts 里，时刻换成 UTC；没声明承运商就不带这个键', () => {
  deepEqual(channelProductPayload(filled(), zone), {
    channelProducts: [
      {
        channelProductId: 'SYN-CH-A',
        revision: 1,
        name: '合成渠道 A',
        provider: 'SYN-PARTY-PROVIDER-01',
        basis: 'SYN-BASIS-01',
        effectiveStartsAt: '2026-01-03T16:00:00Z',
      },
    ],
  });
  const withCarrier = channelProductPayload(filled({ carrier: 'SYN-PARTY-CARRIER-01', effectiveEndsAt: '2026-02-01T00:00:00' }), zone);
  equal(withCarrier?.channelProducts[0].carrier, 'SYN-PARTY-CARRIER-01');
  equal(withCarrier?.channelProducts[0].effectiveEndsAt, '2026-01-31T16:00:00Z');
  equal(channelProductPayload(emptyChannelProductDraft(), zone), null);
});

test('接着改一条：内容照最新一笔带出、序号取下一笔、依据留空', () => {
  const draft = channelProductDraftFromRecord(
    record('SYN-CH-A', 2, { carrierPartyId: 'SYN-PARTY-CARRIER-01', effectiveEndsAt: '2026-06-30T16:00:00Z' }),
    zone,
  );
  deepEqual(draft, {
    channelProductId: 'SYN-CH-A',
    revision: '3',
    name: '合成渠道 A',
    provider: 'SYN-PARTY-PROVIDER-01',
    carrier: 'SYN-PARTY-CARRIER-01',
    basis: '',
    effectiveStartsAt: '2026-01-04T00:00:00',
    effectiveEndsAt: '2026-07-01T00:00:00',
  });
});

test('更新序号的建议：册上最新一笔加一，没有就是 1', () => {
  const register = [record('SYN-CH-A', 1), record('SYN-CH-A', 3), record('SYN-CH-B', 7)];
  equal(nextChannelProductRevisionOf(register, ' SYN-CH-A '), 4);
  equal(nextChannelProductRevisionOf(register, 'SYN-CH-NEW'), 1);
});

test('候选显名称、编号与服务方名称；不在用的括注出来，不筛掉', () => {
  const at = new Date('2026-03-01T00:00:00Z');
  const names = new Map([['SYN-PARTY-PROVIDER-01', '合成渠道商']]);
  const options = channelProductOptionsOf(
    [
      record('SYN-CH-A', 1),
      record('SYN-CH-B', 2, { providerPartyId: 'SYN-PARTY-UNKNOWN', effectiveEndsAt: '2026-02-01T00:00:00Z' }),
      record('SYN-CH-C', 1, { effectiveStartsAt: '2026-04-01T00:00:00Z' }),
    ],
    names,
    at,
  );
  deepEqual(options, [
    { value: 'SYN-CH-A', label: '合成渠道 A · SYN-CH-A · 服务方 合成渠道商' },
    { value: 'SYN-CH-B', label: '合成渠道 A · SYN-CH-B · 服务方 SYN-PARTY-UNKNOWN（已停用）' },
    { value: 'SYN-CH-C', label: '合成渠道 A · SYN-CH-C · 服务方 合成渠道商（还没开始）' },
  ]);
  equal(channelProductOfferedAt({ effectiveStartsAt: '2026-01-01T00:00:00Z', effectiveEndsAt: '2026-03-01T00:00:00Z' }, at), false);
});

test('有没提交的输入：空表单不算，光有序号不算，动过别的格算', () => {
  equal(channelProductDirty(emptyChannelProductDraft()), false);
  equal(channelProductDirty({ ...emptyChannelProductDraft(), revision: '1' }), false);
  equal(channelProductDirty({ ...emptyChannelProductDraft(), provider: 'SYN-PARTY-PROVIDER-01' }), true);
});
