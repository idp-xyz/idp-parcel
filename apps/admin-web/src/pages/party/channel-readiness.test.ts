import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ChannelSelectionSourcingRecord } from '../channel-selection/api';
import type { PriceCardRecord } from '../pricing/api';
import type { ChannelAccountUseRecord, ChannelProductRecord, ProductChannelMappingRecord, ServiceProductRecord, SupplierAgreementRecord } from './api';
import {
  accountUseInForce,
  channelDeactivationImpact,
  channelReadinessWords,
  channelStepsOf,
  revocationImpact,
  type ChannelRegisters,
} from './channel-readiness';

const now = new Date('2026-03-01T00:00:00Z');
const since = '2026-01-01T00:00:00Z';
const names = { serviceProducts: new Map([['SYN-PROD-01', '合成快递']]), scopes: new Map([['SYN-SCOPE-01', '合成主业务']]) };

const channel = (channelProductId = 'SYN-CH-A', change: Partial<ChannelProductRecord> = {}): ChannelProductRecord => ({
  tenantId: 'SYN-TENANT-01',
  channelProductId,
  revision: 1,
  name: '合成渠道 A',
  providerPartyId: 'SYN-PARTY-PROVIDER-01',
  basis: 'SYN-BASIS-01',
  effectiveStartsAt: since,
  registeredAt: since,
  ...change,
});
const product = (change: Partial<ServiceProductRecord> = {}): ServiceProductRecord => ({
  objectId: 'SYN-PROD-01',
  version: 'v1',
  scope: 'SYN-SCOPE-01',
  status: 'PUBLISHED',
  effectiveStartsAt: since,
  publishedAt: since,
  ...change,
});
const mapping = (channels: string[]): ProductChannelMappingRecord => ({
  tenantId: 'SYN-TENANT-01',
  mappingId: 'SYN-MAP-01',
  revision: 1,
  productObjectId: 'SYN-PROD-01',
  productVersionLabel: 'v1',
  channels,
  basis: 'SYN-BASIS-01',
  effectiveStartsAt: since,
  registeredAt: since,
});
const use = (change: Partial<ChannelAccountUseRecord> = {}): ChannelAccountUseRecord => ({
  tenantId: 'SYN-TENANT-01',
  authorizationId: 'SYN-CAU-01',
  revision: 1,
  account: 'SYN-ACCT-01',
  grantor: 'SYN-PARTY-PROVIDER-01',
  grantee: 'SYN-PARTY-OPERATOR-01',
  channel: 'SYN-CH-A',
  scope: 'SYN-SCOPE-01',
  status: 'PUBLISHED',
  effectiveStartsAt: since,
  publishedAt: since,
  registeredAt: since,
  ...change,
});
const agreement = (change: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord => ({
  objectId: 'SYN-AGR-01',
  version: 'v1',
  scope: 'SYN-SCOPE-01',
  status: 'PUBLISHED',
  effectiveStartsAt: since,
  publishedAt: since,
  contentRegistered: true,
  supplier: 'SYN-PARTY-PROVIDER-01',
  ...change,
});
const card = (change: Partial<PriceCardRecord> = {}) =>
  ({ planId: 'SYN-BUY-01', planVersion: 'v1', direction: 'BUY', scope: 'SYN-PRICING-01', effectiveFrom: since, ...change }) as PriceCardRecord;
const sourcing = (candidate: object = {}) =>
  ({
    scope: 'SYN-SCOPE-01',
    pricingScope: 'SYN-PRICING-01',
    candidates: [{ candidate: 'SYN-CH-A', authorization: 'SYN-CAU-01', agreement: 'SYN-AGR-01', buyPlan: 'SYN-BUY-01', ...candidate }],
  }) as unknown as ChannelSelectionSourcingRecord;

const complete = (change: Partial<ChannelRegisters> = {}): ChannelRegisters => ({
  channels: [channel()],
  products: [product()],
  mappings: [mapping(['SYN-CH-A'])],
  uses: [use()],
  agreements: [agreement()],
  cards: [card()],
  sourcings: [sourcing()],
  ...change,
});
const statesOf = (registers: ChannelRegisters, of = channel()) => channelStepsOf(of, registers, names, now).map((step) => step.state);
const words = (registers: ChannelRegisters) => channelReadinessWords(channelStepsOf(channel(), registers, names, now));

test('四样齐了可以出单，产品与范围写叫法', () => {
  const steps = channelStepsOf(channel(), complete(), names, now);
  deepEqual(
    steps.map((step) => [step.state, step.text]),
    [
      ['ready', '合成快递 v1'],
      ['ready', '账号 SYN-ACCT-01'],
      ['ready', 'SYN-AGR-01 v1'],
      ['ready', '已登记：合成主业务'],
    ],
  );
  deepEqual(channelReadinessWords(steps), { text: '可以出单', tone: 'good' });
});

test('一样都没有时逐样点名；有册没读到就说没核全，不当作缺', () => {
  const empty = complete({ mappings: [], uses: [], agreements: [], sourcings: [] });
  deepEqual(words(empty), { text: '还差产品渠道设置、账号授权、供应商协议、择优取数', tone: 'warn' });
  deepEqual(words(complete({ agreements: null })), { text: '没核全', tone: 'muted' });
  equal(words(complete({ agreements: null, uses: [] })).text, '还差账号授权、择优取数', '没读到的不混进缺的里面');
});

test('设置所钉的产品版本已经让位，就不算有产品能走它', () => {
  equal(statesOf(complete({ products: [product({ retiredAt: '2026-02-01T00:00:00Z' })] }))[0], 'missing');
});

test('取数指着哪笔就核哪笔：册上另有一笔有效的授权不算数', () => {
  const uses = [use({ effectiveEndsAt: '2026-02-01T00:00:00Z' }), use({ authorizationId: 'SYN-CAU-02', account: 'SYN-ACCT-02' })];
  const steps = channelStepsOf(channel(), complete({ uses }), names, now);
  deepEqual([steps[1].state, steps[3].state], ['ready', 'missing']);
  ok(steps[3].text.includes('SYN-CAU-01'));
});

test('取数锁着的协议版本不在用、或不是和这个服务方签的，都不算齐', () => {
  const locked = channelStepsOf(channel(), complete({ sourcings: [sourcing({ agreementVersion: 'v0' })] }), names, now)[3];
  equal(locked.state, 'missing');
  ok(locked.text.includes('SYN-AGR-01 v0 没有在用的版本'));
  const other = channelStepsOf(channel(), complete({ agreements: [agreement({ supplier: 'SYN-PARTY-PROVIDER-02' })] }), names, now);
  deepEqual([other[2].state, other[3].state], ['missing', 'missing']);
  ok(other[3].text.includes('不是和这个服务方签的'));
});

test('取数指着的价格表停了、锁着停了的一版、或不在登的计价范围里，都比不了价；没读到价格表说没核', () => {
  const step = (change: Partial<ChannelRegisters>) => channelStepsOf(channel(), complete(change), names, now)[3];
  const stopped = card({ selectionEndsAt: '2026-02-01T00:00:00Z' });
  ok(step({ cards: [stopped] }).text.includes('价格表 SYN-BUY-01 没有在用的版本'));
  const versions = [stopped, card({ planVersion: 'v2' })];
  equal(step({ cards: versions }).state, 'ready', '没锁版本的认在用的那一版');
  equal(step({ cards: versions, sourcings: [sourcing({ buyPlanVersion: 'v1' })] }).state, 'missing');
  equal(step({ cards: [card({ scope: 'SYN-PRICING-02' })] }).state, 'missing');
  equal(step({ cards: null }).state, 'unread');
  equal(words(complete({ cards: null })).text, '没核全');
});

test('还没开始的渠道看它开始那一刻：授权也从那时起就算齐', () => {
  const start = '2026-04-01T00:00:00Z';
  const upcoming = channel('SYN-CH-A', { effectiveStartsAt: start });
  equal(statesOf(complete({ channels: [upcoming], uses: [use({ effectiveStartsAt: start })] }), upcoming)[1], 'ready');
});

test('授权用不用得了：撤销的时刻到了就不行，约在以后撤销的现在还行', () => {
  equal(accountUseInForce(use(), now), true);
  equal(accountUseInForce(use({ status: 'REVOKED', revokedAt: '2026-03-01T00:00:00Z' }), now), false);
  equal(accountUseInForce(use({ status: 'REVOKED', revokedAt: '2026-03-02T00:00:00Z' }), now), true);
  equal(accountUseInForce(use({ effectiveEndsAt: '2026-03-01T00:00:00Z' }), now), false);
});

test('停用会碰到谁：只剩它的产品点名出不了面单，另有渠道的只数在用的', () => {
  ok(channelDeactivationImpact(channel(), complete(), names, now)[0].includes('合成快递 v1 只有这一个渠道能走'));
  const channels = [channel(), channel('SYN-CH-B'), channel('SYN-CH-C', { effectiveEndsAt: '2026-02-01T00:00:00Z' })];
  const shared = complete({ channels, mappings: [mapping(['SYN-CH-A', 'SYN-CH-B', 'SYN-CH-C'])] });
  ok(channelDeactivationImpact(channel(), shared, names, now)[0].includes('还有 1 个渠道可选'));
  deepEqual(channelDeactivationImpact(channel(), complete({ mappings: [] }), names, now), ['现在没有产品在走这个渠道。']);
});

test('撤销会碰到谁：点名正指着它的取数范围；没读到就说没核', () => {
  ok(revocationImpact(use(), [sourcing()], names)[0].startsWith('「合成主业务」的择优取数正用着它'));
  deepEqual(revocationImpact(use(), [sourcing({ authorization: 'SYN-CAU-02' })], names), ['没有择优取数在用这笔授权。']);
  ok(revocationImpact(use(), null, names)[0].includes('没有核对'));
});
