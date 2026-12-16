import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ChannelProductRecord } from './api';
import {
  channelProductDeactivation,
  channelProductDirty,
  channelProductDraftFromRecord,
  channelProductGaps,
  channelProductOfferedAt,
  channelProductOptionsOf,
  channelProductPayload,
  channelStartProblem,
  emptyChannelProductDraft,
  futureStartCaution,
  startNotBeforeChannel,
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

test('停用：最新一笔原样带上结束时间与这次的依据，序号取下一笔', () => {
  const current = record('SYN-CH-A', 2, { carrierPartyId: 'SYN-PARTY-CARRIER-01' });
  deepEqual(channelProductDeactivation(current, { endsAt: '2026-03-01T00:00:00', basis: 'SYN-STOP-01' }, zone), {
    problem: null,
    payload: {
      channelProducts: [
        {
          channelProductId: 'SYN-CH-A',
          revision: 3,
          name: '合成渠道 A',
          provider: 'SYN-PARTY-PROVIDER-01',
          carrier: 'SYN-PARTY-CARRIER-01',
          basis: 'SYN-STOP-01',
          effectiveStartsAt: '2026-01-03T16:00:00Z',
          effectiveEndsAt: '2026-02-28T16:00:00Z',
        },
      ],
    },
  });
  for (const draft of [
    { endsAt: '', basis: 'SYN-STOP-01' },
    { endsAt: '2026-03-01T00:00:00', basis: ' ' },
    { endsAt: '2026-01-01T00:00:00', basis: 'SYN-STOP-01' },
  ]) {
    const answer = channelProductDeactivation(current, draft, zone);
    equal(answer.payload, null);
    ok(answer.problem);
  }
});

test('正在用的改成以后才开始要提醒；还没开始用的、开始时间没往后挪的不提', () => {
  const now = new Date('2026-03-01T00:00:00Z');
  ok(futureStartCaution('2026-04-01T00:00:00', zone, now, { inForce: true }, '这个渠道不参加比价')?.includes('之前这个渠道不参加比价'));
  equal(futureStartCaution('2026-04-01T00:00:00', zone, now, { inForce: false }, '这个渠道不参加比价'), null);
  equal(futureStartCaution('2026-01-04T00:00:00', zone, now, { inForce: true }, '这个渠道不参加比价'), null);
});

test('别的册开始那一刻渠道要在用：早了说从何时起，晚了说已停用；选进更晚的渠道时开始时间跟着挪', () => {
  const channel = record('SYN-CH-A', 1, { effectiveStartsAt: '2026-03-01T00:00:00Z', effectiveEndsAt: '2026-06-01T00:00:00Z' });
  ok(channelStartProblem(channel, '2026-01-04T00:00:00', zone)?.includes('才开始用'));
  ok(channelStartProblem(channel, '2026-06-01T08:00:00', zone)?.includes('已经停用'));
  equal(channelStartProblem(channel, '2026-03-01T08:00:00', zone), null, '恰好从它开始那一刻起可以');
  equal(channelStartProblem(channel, '', zone), null, '没填好的由那一格自己报');
  equal(startNotBeforeChannel('2026-01-04T00:00:00', channel, zone), '2026-03-01T08:00:00');
  equal(startNotBeforeChannel('2026-04-01T00:00:00', channel, zone), '2026-04-01T00:00:00');
  equal(startNotBeforeChannel('2026-01-04T00:00:00', undefined, zone), '2026-01-04T00:00:00', '册上没有的渠道不挪');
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
    { value: 'SYN-CH-C', label: '合成渠道 A · SYN-CH-C · 服务方 合成渠道商（未生效）' },
  ]);
  equal(channelProductOfferedAt({ effectiveStartsAt: '2026-01-01T00:00:00Z', effectiveEndsAt: '2026-03-01T00:00:00Z' }, at), false);
});

test('动过没有对着打开时那一份比：代填的开始时间与带出来的原内容都不算', () => {
  const opened = { ...emptyChannelProductDraft(), effectiveStartsAt: '2026-03-01T00:00:00' };
  equal(channelProductDirty(opened, opened), false);
  equal(channelProductDirty({ ...opened, provider: 'SYN-PARTY-PROVIDER-01' }, opened), true);
  const editing = channelProductDraftFromRecord(record('SYN-CH-A', 2), zone);
  equal(channelProductDirty(editing, editing), false);
  equal(channelProductDirty({ ...editing, name: '改过的名称' }, editing), true);
});
