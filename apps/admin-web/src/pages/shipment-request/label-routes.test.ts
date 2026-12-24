import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { ChannelCandidateSourcingRecord } from '../channel-selection/api';
import type { ChannelAccountUseRecord, ChannelProductRecord, ProductChannelMappingRecord, ResolutionKeyRecord, ServiceProductRecord, SupplierAgreementRecord } from '../party/api';
import type { PriceCardRecord } from '../pricing/api';
import type { ShipmentRequestDetail } from './api';
import { allowed, compareHash, legalEntityOf, mappingsInForceFor, productVersionAt, routeOf, type RouteBooks } from './label-routes';

const now = new Date('2026-08-05T00:00:00Z');
const from = '2026-01-01T00:00:00Z';
const channel = (extra: Partial<ChannelProductRecord> = {}) => ({ channelProductId: 'SYN-CH-A', revision: 1, name: '合成渠道甲', providerPartyId: 'SYN-SUP', effectiveStartsAt: from, ...extra }) as ChannelProductRecord;
const use = (extra: Partial<ChannelAccountUseRecord> = {}) => ({ authorizationId: 'SYN-CAU', revision: 1, account: 'SYN-ACCT', grantor: 'SYN-HOLDER', grantee: 'SYN-PTY', channel: 'SYN-CH-A', scope: 'SYN-SCOPE', status: 'PUBLISHED', effectiveStartsAt: from, ...extra }) as ChannelAccountUseRecord;
const agreement = (version = 'v1', extra: Partial<SupplierAgreementRecord> = {}) =>
  ({ objectId: 'SYN-AGR', version, scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: from, publishedAt: from, contentRegistered: true, supplier: 'SYN-SUP', legalEntity: 'SYN-LE', purchasePlan: 'SYN-PLAN', ...extra }) as SupplierAgreementRecord;
const card = (planVersion = 'v1', extra: Partial<PriceCardRecord> = {}) => ({ planId: 'SYN-PLAN', planVersion, direction: 'BUY', scope: 'SYN-PRICING', effectiveFrom: from, ...extra }) as PriceCardRecord;
const books = (extra: Partial<RouteBooks> = {}): RouteBooks => ({ channels: [channel()], uses: [use()], agreements: [agreement()], cards: [card()], entities: [{ legalEntityId: 'SYN-LE', partyId: 'SYN-PTY' }, { legalEntityId: 'SYN-LE-2', partyId: 'SYN-PTY-2' }], ...extra });
const candidate: ChannelCandidateSourcingRecord = { candidate: 'SYN-CH-A', authorization: 'SYN-CAU', agreement: 'SYN-AGR', buyPlan: 'SYN-PLAN' };
const sourcing = { scope: 'SYN-SCOPE', pricingScope: 'SYN-PRICING' };
const issues = (extra: Partial<RouteBooks>, row: Partial<ChannelCandidateSourcingRecord> = {}, entity?: string) => routeOf({ ...candidate, ...row }, sourcing, books(extra), now, entity).issues;

// Covers: 走得通的一家拼得出依据，几格与比价选中以后系统自己拼的一样：账号归授权方，服务方与结算对象是协议的供应商。
test('走得通的一家同时拼得出建立面单交易要的依据', () => {
  const route = routeOf(candidate, sourcing, books(), now, 'SYN-LE');
  deepEqual(route.issues, []);
  equal(route.name, '合成渠道甲');
  equal(route.card, 'SYN-PLAN@v1');
  deepEqual(route.basis, { candidate: 'SYN-CH-A', channelAccount: 'SYN-ACCT', accountHolder: 'SYN-HOLDER', channelServicer: 'SYN-SUP', settlementCounterparty: 'SYN-SUP', contract: 'SYN-AGR/v1', rate: 'SYN-PLAN/v1' });
});

// Covers: 四样各自对不上的，各说各的缘故，也就拼不出依据。
test('对不上的在按之前就说出来', () => {
  deepEqual(issues({ channels: [] }), ['渠道产品册上没有这个渠道']);
  deepEqual(issues({ channels: [channel(), channel({ revision: 2, effectiveEndsAt: '2026-08-01T00:00:00Z' })] }), ['渠道停用了，或还没到开始时间']);
  deepEqual(issues({ uses: [use(), use({ revision: 2, status: 'REVOKED' })] }), ['账号授权撤销了']);
  deepEqual(issues({ uses: [use({ scope: 'SYN-OTHER' })] }), ['账号授权管的是另一个业务范围']);
  deepEqual(issues({ uses: [use({ channel: 'SYN-CH-B' })] }), ['账号授权是别的渠道的']);
  deepEqual(issues({ agreements: [agreement('v1'), agreement('v2')] }), ['供应商协议有两版同时在用']);
  deepEqual(issues({ agreements: [agreement('v1', { supplier: 'SYN-SUP-2' })] }), ['供应商协议不是这个渠道的服务方签的']);
  deepEqual(issues({ cards: [card('v1', { scope: 'SYN-ELSE' })] }), ['采购价卡不在比价用的计价范围里']);
  deepEqual(issues({ cards: [card('v1'), card('v2')] }), ['采购价卡有两版同时在用']);
  deepEqual(issues({ agreements: [agreement('v1', { purchasePlan: 'SYN-PLAN@v2' })] }), ['采购价卡不是这份协议约定的']);
  deepEqual(issues({}, { agreementVersion: 'v9' }), ['锁定的协议 v9 已经不在用']);
  deepEqual(issues({}, { buyPlanVersion: 'v9' }), ['锁定的采购价卡 v9 已经不在用']);
  equal(routeOf(candidate, sourcing, books({ cards: [] }), now).basis, undefined);
});

// Covers: 看整个业务范围时不核跟公司有关的两样；针对一票时核签约公司。
test('给了签约公司才核授权给谁、协议谁签的', () => {
  deepEqual(issues({}, {}, 'SYN-LE-2'), ['账号授权没给这一票的签约公司', '供应商协议不是这一票的签约公司签的']);
  deepEqual(issues({}), []);
  // 公司主体册没读到、找不到它的参与方时，授权给谁这一样说不准，不说成没给。
  deepEqual(issues({ entities: [] }, {}, 'SYN-LE'), []);
});

test('客户点名只许走几家时，没点到的不收', () => {
  equal(allowed({ constraint: 'UNCONSTRAINED', allowedChannels: [] }, 'SYN-CH-A'), true);
  equal(allowed({ constraint: 'CONSTRAINED', allowedChannels: ['SYN-CH-A'] }, 'SYN-CH-A'), true);
  equal(allowed({ constraint: 'CONSTRAINED', allowedChannels: ['SYN-CH-A'] }, 'SYN-CH-B'), false);
});

// Covers: 换过签约公司的客户，旧的几票还是原来那一家；提交在后、但受理时新版还没登的，照受理那一刻册上有的。
test('签约公司照这一票提交那一刻的接单依据；业务范围对不上的不猜', () => {
  const change = '2026-06-01T00:00:00Z';
  const version = (n: number, scope: string, legalEntity: string, extra: object = {}) => ({ version: n, registeredAt: from, scope, legalEntity, requiredBases: [], ...extra });
  const keys: ResolutionKeyRecord[] = [{ customerAccountId: 'SYN-AC', currentVersion: 2, versions: [version(2, 'SYN-SCOPE', 'SYN-LE', { effectiveFrom: change, registeredAt: '2026-06-02T00:00:00Z' }), version(1, 'SYN-SCOPE', 'SYN-LE-OLD')] }];
  const shipment = (submittedAt: string, customerAccountId = 'SYN-AC', decidedAt = '2026-07-01T00:00:00Z') => ({ customerAccountId, submittedAt, decision: { decisionId: 'SYN-DEC', kind: 'ACCEPTED' as const, decidedAt } });
  equal(legalEntityOf(keys, shipment(change), 'SYN-SCOPE'), 'SYN-LE');
  equal(legalEntityOf(keys, shipment('2026-05-31T23:59:59Z'), 'SYN-SCOPE'), 'SYN-LE-OLD');
  equal(legalEntityOf(keys, shipment(change, 'SYN-AC', '2026-06-01T12:00:00Z'), 'SYN-SCOPE'), 'SYN-LE-OLD');
  equal(legalEntityOf(keys, shipment(change), 'SYN-OTHER'), '');
  equal(legalEntityOf(keys, shipment(change, 'SYN-AC-2'), 'SYN-SCOPE'), '');
});

test('产品走哪几家只看每份映射最新的一版，且要在有效期里', () => {
  const row = (mappingId: string, revision: number, extra: Partial<ProductChannelMappingRecord> = {}) => ({ mappingId, revision, productObjectId: 'SYN-PRD', productVersionLabel: 'v1', channels: ['SYN-CH-A'], effectiveStartsAt: from, ...extra }) as ProductChannelMappingRecord;
  const rows = [row('SYN-MAP-2', 1), row('SYN-MAP-1', 1), row('SYN-MAP-1', 2, { effectiveEndsAt: '2026-08-01T00:00:00Z' }), row('SYN-MAP-3', 1, { productObjectId: 'SYN-PRD-2' })];
  deepEqual(mappingsInForceFor('SYN-PRD', rows, now).map((each) => each.mappingId), ['SYN-MAP-2']);
});

// Covers: 产品换版以后两版的映射都还在册：照收到运单那一刻在用的那一版挑，不拿去问人；那一版没有自己的映射时照旧用在册的。
test('照接单时那一版产品挑渠道映射', () => {
  const change = '2026-06-01T00:00:00Z';
  const version = (label: string, extra: Partial<ServiceProductRecord> = {}) => ({ objectId: 'SYN-PRD', version: label, effectiveStartsAt: from, ...extra }) as ServiceProductRecord;
  const products = [version('v1', { selectionEndsAt: change }), version('v2', { effectiveStartsAt: change }), version('v9', { objectId: 'SYN-PRD-2' })];
  equal(productVersionAt('SYN-PRD', products, '2026-05-31T23:59:59Z'), 'v1');
  equal(productVersionAt('SYN-PRD', products, change), 'v2');
  equal(productVersionAt('SYN-PRD', [version('v1'), version('v2')], change), '');
  equal(productVersionAt('SYN-PRD', products, '2025-12-31T00:00:00Z'), '');
  const row = (mappingId: string, productVersionLabel: string) => ({ mappingId, revision: 1, productObjectId: 'SYN-PRD', productVersionLabel, channels: ['SYN-CH-A'], effectiveStartsAt: from }) as ProductChannelMappingRecord;
  const rows = [row('SYN-MAP-1', 'v1'), row('SYN-MAP-2', 'v2')];
  const ids = (label?: string) => mappingsInForceFor('SYN-PRD', rows, now, label).map((each) => each.mappingId);
  deepEqual(ids('v2'), ['SYN-MAP-2']);
  deepEqual(ids('v3'), ['SYN-MAP-1', 'SYN-MAP-2']);
  deepEqual(ids(), ['SYN-MAP-1', 'SYN-MAP-2']);
});

// Covers: 没报重量或没有价卡可比时不给链接；有的带着各家价卡与这件货的重量尺寸、邮编过去。
test('照这件货比各家的价', () => {
  const view = { declaredParcels: [{ parcelId: 'A', declaredWeightValue: '1.20', declaredWeightUnit: 'KG' }, { parcelId: 'B' }], destination: { postalCode: '90001' } } as unknown as Pick<ShipmentRequestDetail, 'declaredParcels' | 'origin' | 'destination'>;
  const route = routeOf(candidate, sourcing, books(), now);
  const hash = compareHash([route, route], view, 'A');
  ok(hash.startsWith('#/pricing-estimate?'), hash);
  equal(hash.split('SYN-PLAN').length, 2);
  equal(compareHash([route], view, 'B'), '');
  equal(compareHash([{ ...route, card: undefined }], view, 'A'), '');
});
