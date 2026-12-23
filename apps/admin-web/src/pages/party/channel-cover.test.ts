// Covers: 「产品与渠道」的归法——每个产品版本出不出得了单、差哪一样、下一步办什么；两边的要办的、筛选、层级与对照各排得对。
import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ChannelSelectionSourcingRecord } from '../channel-selection/api';
import type { PriceCardRecord } from '../pricing/api';
import type { BusinessPartyRecord, ChannelAccountUseRecord, ChannelProductRecord, ProductChannelMappingRecord, ServiceProductRecord, SupplierAgreementRecord } from './api';
import {
  accountUseRows,
  besideWords,
  channelCount,
  channelCoverOf,
  channelProductRows,
  channelTasks,
  channelWork,
  idleKey,
  lineHolding,
  linkPill,
  linkWhy,
  mappingRows,
  matrixOf,
  placeIn,
  productDraftOf,
  productPill,
  productRows,
  productWhy,
  productWork,
  providerRows,
  providerWork,
  shownProducts,
  shownProviders,
  spareStanding,
  accountPill,
  accountWork,
  versionRows,
  type ChannelCover,
  type ChannelSources,
  type ProductDraft,
} from './channel-cover';
import { bookOf } from './party-network';
import type { PublicationDraftRecord } from './publication-draft-api';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2026-01-01T00:00:00Z';
const later = '2026-04-01T00:00:00Z';
const label = 'LABEL_CHANNEL_SERVICE';
const party = (partyId: string) => ({ partyId, partyName: partyId + ' 合成单位', effectiveFrom: since, registeredAt: since, status: 'EFFECTIVE', categories: [], serviceCategories: [], directory: { commonName: partyId, issues: [], numbers: [], companyIds: [] } }) as unknown as BusinessPartyRecord;
const book = bookOf({ parties: ['SYN-S1', 'SYN-S2', 'SYN-LA'].map(party), relations: [], entities: [], accounts: null, contracts: null, keys: null, agreements: null, uses: null, contacts: null }, now);

const product = (objectId: string, version: string, more: Partial<ServiceProductRecord> = {}): ServiceProductRecord => ({ objectId, version, scope: 'SYN-SCOPE', status: 'EFFECTIVE', form: label, displayName: objectId + ' 名', effectiveStartsAt: since, publishedAt: since, ...more });
const channel = (id: string, more: Partial<ChannelProductRecord> = {}): ChannelProductRecord => ({ tenantId: 'SYN-T', channelProductId: id, revision: 1, name: id + ' 渠道', providerPartyId: 'SYN-S1', basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since, ...more });
const mapping = (productObjectId: string, productVersionLabel: string, channels: string[], more: Partial<ProductChannelMappingRecord> = {}): ProductChannelMappingRecord => ({ tenantId: 'SYN-T', mappingId: `SYN-M-${productObjectId}-${productVersionLabel}`, revision: 1, productObjectId, productVersionLabel, channels, basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since, ...more });
const use = (id: string, on: string, more: Partial<ChannelAccountUseRecord> = {}): ChannelAccountUseRecord => ({ tenantId: 'SYN-T', authorizationId: id, revision: 1, account: id + '-ACCT', grantor: 'SYN-S1', grantee: 'SYN-LA', channel: on, scope: 'SYN-SCOPE', status: 'PUBLISHED', effectiveStartsAt: since, publishedAt: since, registeredAt: since, ...more });
const agreement = (supplier: string, more: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord => ({ objectId: 'SYN-AG-' + supplier, version: 'v1', scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: since, publishedAt: since, contentRegistered: true, supplier, ...more });
const card = { planId: 'SYN-BUY', planVersion: 'v1', direction: 'BUY', scope: 'SYN-PRICING', effectiveFrom: since } as PriceCardRecord;
const sourcing = (...on: [string, string, string?][]) =>
  ({ scope: 'SYN-SCOPE', pricingScope: 'SYN-PRICING', candidates: on.map(([candidate, authorization, supplier = 'SYN-S1']) => ({ candidate, authorization, agreement: 'SYN-AG-' + supplier, buyPlan: 'SYN-BUY' })) }) as unknown as ChannelSelectionSourcingRecord;
const draft = (objectId: string, version: string, more: Partial<ProductDraft> = {}): ProductDraft => ({ objectId, version, scope: 'SYN-SCOPE', status: 'PENDING_APPROVAL', startsAt: since, references: [], digests: { content: 'SYN-D', shell: 'SYN-S' }, readable: true, name: objectId + ' 稿', form: label, ...more });

/** 缺省是走得通的一套：一个面单渠道产品，两个渠道，四样都齐。 */
const cover = (more: Partial<ChannelSources['registers']> = {}, drafts: ProductDraft[] = []): ChannelCover =>
  channelCoverOf({
    registers: {
      products: [product('SYN-P1', 'v1')],
      channels: [channel('SYN-A'), channel('SYN-B')],
      mappings: [mapping('SYN-P1', 'v1', ['SYN-A', 'SYN-B'])],
      uses: [use('SYN-UA', 'SYN-A'), use('SYN-UB', 'SYN-B')],
      agreements: [agreement('SYN-S1')],
      cards: [card],
      sourcings: [sourcing(['SYN-A', 'SYN-UA'], ['SYN-B', 'SYN-UB'])],
      ...more,
    },
    drafts,
    book,
    scopes: new Map([['SYN-SCOPE', '合成业务']]),
  });
const line = (c: ChannelCover, key = 'SYN-P1@v1') => c.byProduct.get(key)!;
const all = { phrase: '', task: '', ended: false } as const;
const keysOf = (rows: readonly { key: string }[]) => rows.map((r) => r.key);

test('四样都齐：产品可以出单，没有要办的', () => {
  const c = cover();
  equal(line(c).state, 'ready');
  equal(productWhy(line(c)), '2 个渠道都能走');
  equal(productWork(line(c), now), null);
  deepEqual(line(c).links.map((l) => [l.channel.id, l.state]), [['SYN-A', 'ready'], ['SYN-B', 'ready']]);
  deepEqual([channelTasks(c, 'products'), channelTasks(c, 'providers')], [[], []]);
  deepEqual(c.providers.map((p) => [p.short, p.channels.length, p.agreement.text]), [['SYN-S1', 2, '协议长期有效']]);
});

test('渠道差的几样按办得了的先后提：先账号，再协议，取数放最后', () => {
  const bare = cover({ uses: [], agreements: [], sourcings: [] });
  const [link] = line(bare).links;
  equal(link.why, '还差账号授权、供应商协议、择优取数');
  equal(line(bare).state, 'stuck');
  equal(productWhy(line(bare)), '2 个渠道都还出不了单');
  equal(channelWork(link.channel, link)?.kind, 'grant');
  equal(providerWork(bare.providers[0])?.kind, 'agreement');
  const signed = cover({ sourcings: [] });
  equal(channelWork(line(signed).links[0].channel)?.kind, 'sourcing');
  // 账号登过、到期了的，续那一笔。
  const lapsed = cover({ uses: [use('SYN-UA', 'SYN-A', { effectiveEndsAt: '2026-02-01T00:00:00Z' }), use('SYN-UB', 'SYN-B')] });
  equal(channelWork(lapsed.byChannel.get('SYN-A')!)?.kind, 'renew');
  equal(line(lapsed).state, 'partly');
  equal(productWhy(line(lapsed)), '2 个渠道里 1 个能走');
});

test('没有产品走的渠道：从渠道那边提「设产品」，从产品那边列在一处', () => {
  const c = cover({ channels: [channel('SYN-A'), channel('SYN-B'), channel('SYN-C', { providerPartyId: 'SYN-S2' })], uses: [use('SYN-UA', 'SYN-A'), use('SYN-UB', 'SYN-B'), use('SYN-UC', 'SYN-C')], agreements: [agreement('SYN-S1'), agreement('SYN-S2')], sourcings: [sourcing(['SYN-A', 'SYN-UA'], ['SYN-B', 'SYN-UB'], ['SYN-C', 'SYN-UC', 'SYN-S2'])] });
  equal(channelWork(c.byChannel.get('SYN-C')!)?.kind, 'products');
  const rows = productRows(shownProducts(c, all), new Set());
  deepEqual(keysOf(rows), ['product:SYN-P1@v1', 'link:SYN-P1@v1/SYN-A', 'link:SYN-P1@v1/SYN-B', idleKey, 'spare:SYN-C']);
  deepEqual(rows.map((r) => [r.level, r.position, r.siblings, r.last]), [[0, 1, 2, false], [1, 1, 2, false], [1, 2, 2, true], [0, 2, 2, true], [1, 1, 1, true]]);
  deepEqual(keysOf(productRows(shownProducts(c, all), new Set(['product:SYN-P1@v1', idleKey]))), ['product:SYN-P1@v1', idleKey]);
});

test('没登服务形态的先登；名称也没有的一并补，平时借上一版的名称', () => {
  const c = cover({ products: [product('SYN-P1', 'v1', { form: undefined })] });
  deepEqual([line(c).state, productWork(line(c), now)?.label], ['formless', '登形态']);
  const both = cover({ products: [product('SYN-P1', 'v1', { form: undefined, displayName: undefined })] });
  deepEqual([line(both).name, line(both).named, productWork(line(both), now)?.label], ['SYN-P1', false, '补名称和形态']);
  const next = cover({ products: [product('SYN-P1', 'v1', { status: 'EXPIRED', selectionEndsAt: '2026-02-01T00:00:00Z' }), product('SYN-P1', 'v2', { displayName: undefined, effectiveStartsAt: '2026-02-01T00:00:00Z' })] });
  deepEqual([line(next, 'SYN-P1@v2').name, line(next, 'SYN-P1@v2').named], ['SYN-P1 名', false]);
});

test('新版没设渠道：提出照前一版设，前一版里停用了的不带', () => {
  const c = cover({
    products: [product('SYN-P1', 'v1', { status: 'EXPIRED', selectionEndsAt: '2026-02-01T00:00:00Z' }), product('SYN-P1', 'v2', { effectiveStartsAt: '2026-02-01T00:00:00Z' })],
    channels: [channel('SYN-A'), channel('SYN-B', { effectiveEndsAt: '2026-02-15T00:00:00Z' })],
  });
  const v2 = line(c, 'SYN-P1@v2');
  deepEqual([v2.state, v2.carry, productWork(v2, now)?.label], ['bare', { version: 'v1', channels: ['SYN-A'] }, '照 v1 设']);
  equal(v2.previous?.version, 'v1');
  const fresh = cover({ mappings: [] });
  deepEqual([line(fresh).state, line(fresh).carry, productWork(line(fresh), now)?.label], ['bare', undefined, '设渠道']);
  equal(line(cover({ mappings: [mapping('SYN-P1', 'v1', [])] })).why, '登的是「暂时没有可走的渠道」');
});

test('自营网络的产品不设渠道也算齐；明说没有渠道同样', () => {
  const network = [product('SYN-P1', 'v1', { form: 'NETWORK_SERVICE' })];
  equal(line(cover({ products: network, mappings: [] })).state, 'own');
  equal(line(cover({ products: network, mappings: [mapping('SYN-P1', 'v1', [])] })).state, 'own');
  equal(line(cover({ products: network })).state, 'ready');
});

test('两版同时在用：旧的那行提让位，新的照自己的算', () => {
  const c = cover({ products: [product('SYN-P1', 'v1'), product('SYN-P1', 'v2', { effectiveStartsAt: '2026-02-01T00:00:00Z' })], mappings: [mapping('SYN-P1', 'v1', ['SYN-A']), mapping('SYN-P1', 'v2', ['SYN-A'])] });
  deepEqual(c.products.map((p) => [p.version, p.state]), [['v2', 'ready'], ['v1', 'double']]);
  equal(productWork(line(c), now)?.kind, 'yield');
  deepEqual(channelTasks(c, 'products').map((t) => t.text), ['1 个旧版还没让位']);
  deepEqual(matrixOf(c, all).columns.map((p) => p.key), ['SYN-P1@v2'], '等着让位的旧版不进对照');
});

test('让不让位只在同一业务范围里比：别处新出的一版盖不住这里的两版', () => {
  const on = (version: string, effectiveStartsAt: string, scope = 'SYN-SCOPE') => product('SYN-P1', version, { effectiveStartsAt, scope });
  const c = cover({ products: [on('v1', since), on('v2', '2026-02-01T00:00:00Z'), on('v3', '2026-02-15T00:00:00Z', 'SYN-OTHER')], mappings: ['v1', 'v2', 'v3'].map((v) => mapping('SYN-P1', v, ['SYN-A'])) });
  deepEqual(['v1', 'v2', 'v3'].map((v) => [line(c, 'SYN-P1@' + v).state, line(c, 'SYN-P1@' + v).heir]), [['double', 'v2'], ['ready', undefined], ['ready', undefined]]);
});

test('渠道设好了、还没到开始那天：说哪天起能走，不说没设', () => {
  const soon = (id: string) => channel(id, { effectiveStartsAt: later });
  const both = line(cover({ channels: [soon('SYN-A'), soon('SYN-B')], mappings: [mapping('SYN-P1', 'v1', ['SYN-A', 'SYN-B'], { effectiveStartsAt: later })] }));
  deepEqual([both.state, both.carry], ['stuck', undefined]);
  ok(!both.why.includes('没有可走的渠道') && !both.why.includes('还没设'), both.why);
  const timed = line(cover({ mappings: [mapping('SYN-P1', 'v1', ['SYN-A', 'SYN-B'], { effectiveStartsAt: later })] }));
  equal(timed.why, '2 个渠道 2026-04-01 起能走');
  equal(line(cover({ uses: [use('SYN-UA', 'SYN-A')], mappings: [mapping('SYN-P1', 'v1', ['SYN-A', 'SYN-B'], { effectiveStartsAt: later })] })).why, '2 个渠道 2026-04-01 才开始，有的还差几样');
  equal(line(cover({ mappings: [mapping('SYN-P1', 'v1', ['SYN-A'], { effectiveStartsAt: later })] })).why, 'SYN-A 渠道：2026-04-01 起能走');
  // 前面有一版设过的也不劝人照着再设一遍。
  const next = cover({ products: [product('SYN-P1', 'v1'), product('SYN-P1', 'v2', { effectiveStartsAt: '2026-02-01T00:00:00Z' })], mappings: [mapping('SYN-P1', 'v1', ['SYN-A']), mapping('SYN-P1', 'v2', ['SYN-A'], { effectiveStartsAt: later })] });
  deepEqual([line(next, 'SYN-P1@v2').carry, line(next, 'SYN-P1@v2').why], [undefined, 'SYN-A 渠道：2026-04-01 起能走']);
  equal(line(cover({ mappings: [mapping('SYN-P1', 'v1', [])] })).why, '登的是「暂时没有可走的渠道」');
});

test('刚提交的一份稿摆在哪一行：在用的那一版上；只有稿的是自己那一行；没读到的没有', () => {
  const c = cover({}, [draft('SYN-P1', 'v2'), draft('SYN-P1', 'v3'), draft('SYN-P2', 'v1')]);
  deepEqual(['SYN-P1@v2', 'SYN-P1@v3', 'SYN-P2@v1', 'SYN-P1@v1', 'SYN-P9@v1'].map((key) => lineHolding(c, key)?.key), ['SYN-P1@v1', 'SYN-P1@v1', 'SYN-P2@v1', 'SYN-P1@v1', undefined]);
});

test('审批稿：只有稿的自己成一行；在用的旁边另有一份，写在那一行上', () => {
  const only = cover({ products: [], mappings: [] }, [draft('SYN-P2', 'v1')]);
  const [waiting] = only.products;
  deepEqual([waiting.state, waiting.name, productPill(waiting).label, productWork(waiting, now)?.kind], ['waiting', 'SYN-P2 稿', '待审批', 'approve']);
  const approved = cover({ products: [], mappings: [] }, [draft('SYN-P2', 'v1', { status: 'APPROVED' })]).products[0];
  deepEqual([productPill(approved).label, productWork(approved, now)?.kind], ['待发布', 'publish']);
  const early = cover({ products: [], mappings: [] }, [draft('SYN-P2', 'v1', { status: 'APPROVED', startsAt: later })]).products[0];
  deepEqual([productWhy(early), productWork(early, now)], ['2026-04-01 才能发布', null]);
  equal(cover({ products: [], mappings: [] }, [draft('SYN-P2', 'v1', { returnReason: '范围不对' })]).products[0].why, '退回：范围不对');

  const beside = cover({}, [draft('SYN-P1', 'v3'), draft('SYN-P1', 'v2', { status: 'APPROVED' })]);
  equal(beside.products.length, 1);
  equal(besideWords(line(beside)), '另有 v2 待发布、v3 待审批');
  equal(productWhy(line(beside)), '另有 v2 待发布、v3 待审批');
  equal(productWork(line(beside), now)?.kind, 'publish');
  // 已经发布出来的那一版，迟一步没从审批稿里消失，不当成另一份。
  equal(line(cover({}, [draft('SYN-P1', 'v1', { status: 'APPROVED' })])).draft, undefined);
});

test('读不出正文的稿照样列，名称借编号', () => {
  const record = { kind: 'SERVICE_PRODUCT', objectId: 'SYN-P9', version: 'v1', scope: 'SYN-SCOPE', effectiveStartsAt: since, references: [], contentDigest: 'c', shellDigest: 's', status: 'PENDING_APPROVAL', readable: false } as unknown as PublicationDraftRecord;
  const unreadable = productDraftOf(record, undefined);
  deepEqual([unreadable.readable, unreadable.name, unreadable.form], [false, '', '']);
  deepEqual(productDraftOf(record, { serviceProduct: { name: '合成快递', form: label } }).name, '合成快递');
  deepEqual([productDraftOf(record, {}).readable, productDraftOf(record, {}).form], [true, '']);
  equal(cover({ products: [], mappings: [] }, [unreadable]).products[0].name, 'SYN-P9');
});

test('停用了还挂在产品上的渠道要去掉；没有产品提到它就不用办', () => {
  const channels = [channel('SYN-A', { effectiveEndsAt: '2026-02-15T00:00:00Z' }), channel('SYN-B')];
  const c = cover({ channels, mappings: [mapping('SYN-P1', 'v1', ['SYN-A'])] });
  const [link] = line(c).links;
  deepEqual([link.state, linkPill(link).label, channelWork(link.channel, link)?.kind, channelWork(link.channel)], ['past', '已停用', 'drop', null]);
  equal(line(c).state, 'stuck');
  equal(cover({ channels: [channel('SYN-B')] }).byProduct.get('SYN-P1@v1')!.links[0].state, 'unlisted');
});

test('设置从以后才开始的渠道写哪天起，不算眼下能走的', () => {
  const c = cover({ mappings: [mapping('SYN-P1', 'v1', ['SYN-A']), mapping('SYN-P1', 'v1', ['SYN-B'], { mappingId: 'SYN-M-2', effectiveStartsAt: later })] });
  const [a, b] = line(c).links;
  deepEqual([a.from, linkPill(b).label, linkWhy(b)], [undefined, '还没开始', '2026-04-01 起能走']);
  equal(line(c).state, 'partly');
});

test('快到期：有接得上的不催；产品、渠道、授权各算一项', () => {
  const end = '2026-03-20T16:00:00Z';
  const c = cover({ products: [product('SYN-P1', 'v1', { effectiveEndsAt: end })], channels: [channel('SYN-A', { effectiveEndsAt: end }), channel('SYN-B')], uses: [use('SYN-UA', 'SYN-A'), use('SYN-UB', 'SYN-B', { effectiveEndsAt: end })] });
  equal(line(c).ending.startsWith('只卖到 2026-03-20'), true);
  deepEqual(channelTasks(c, 'products').map((t) => t.text), ['3 项 30 天内到期']);
  deepEqual(channelTasks(c, 'providers').map((t) => t.text), ['2 项 30 天内到期']);
  const [ending] = c.byChannel.get('SYN-B')!.uses;
  deepEqual([accountPill(ending).label, accountWork(ending)?.kind], ['快到期', 'renew']);
  const followed = cover({ uses: [use('SYN-UA', 'SYN-A', { effectiveEndsAt: end }), use('SYN-UA2', 'SYN-A', { effectiveStartsAt: end }), use('SYN-UB', 'SYN-B')] });
  deepEqual(channelTasks(followed, 'providers'), []);
  const short = cover({ mappings: [mapping('SYN-P1', 'v1', ['SYN-A'], { effectiveEndsAt: end })] });
  equal(productWhy(line(short)).startsWith('渠道只设到 2026-03-20'), true);
  deepEqual(channelTasks(cover({ products: [product('SYN-P1', 'v1', { effectiveEndsAt: end })] }, [draft('SYN-P1', 'v2')]), 'products').map((t) => t.task), ['approve']);
});

test('要办的点了就只看那几行', () => {
  const c = cover({ products: [product('SYN-P1', 'v1'), product('SYN-P2', 'v1', { form: undefined })], uses: [use('SYN-UA', 'SYN-A')] });
  deepEqual(channelTasks(c, 'products').map((t) => [t.task, t.text]), [['formless', '1 个产品没登服务形态'], ['stuck', '1 个渠道还出不了单']]);
  deepEqual(keysOf(productRows(shownProducts(c, { ...all, task: 'stuck' }), new Set())), ['product:SYN-P1@v1', 'link:SYN-P1@v1/SYN-B']);
  deepEqual(keysOf(productRows(shownProducts(c, { ...all, task: 'formless' }), new Set())), ['product:SYN-P2@v1']);
  deepEqual(keysOf(providerRows(shownProviders(c, { ...all, task: 'stuck' }), new Set())), ['provider:SYN-S1', 'channel:SYN-B']);
});

test('检索：产品对得上连渠道一起留，只有渠道对得上就只留那几个', () => {
  const c = cover();
  deepEqual(keysOf(productRows(shownProducts(c, { ...all, phrase: 'syn-p1 名' }), new Set())).length, 3);
  deepEqual(keysOf(productRows(shownProducts(c, { ...all, phrase: 'SYN-B' }), new Set())), ['product:SYN-P1@v1', 'link:SYN-P1@v1/SYN-B']);
  deepEqual(keysOf(productRows(shownProducts(c, { ...all, phrase: '合成业务' }), new Set())).length, 3);
  deepEqual(keysOf(providerRows(shownProviders(c, { ...all, phrase: 'SYN-UB-ACCT' }), new Set())), ['provider:SYN-S1', 'channel:SYN-B', 'use:SYN-UB']);
  deepEqual(shownProducts(c, { ...all, phrase: '没有这个' }), { lines: [], idle: [] });
});

test('检索：产品自己对得上的排前面，只因为底下的渠道才对上的跟在后面', () => {
  const c = cover({
    products: [product('SYN-P1', 'v1'), product('SYN-P2', 'v1', { displayName: 'SYN-Z 专走 SYN-B' })],
    mappings: [mapping('SYN-P1', 'v1', ['SYN-B']), mapping('SYN-P2', 'v1', ['SYN-A'])],
  });
  const tops = (phrase: string) => shownProducts(c, { ...all, phrase }).lines.map((l) => l.line.key);
  deepEqual(tops(''), ['SYN-P1@v1', 'SYN-P2@v1'], '不搜时还是原来的先后');
  deepEqual(tops('SYN-B'), ['SYN-P2@v1', 'SYN-P1@v1']);
});

test('已经结束的平时不列，要看时连旧版、停用的渠道、撤销的授权一起出来', () => {
  const c = cover({
    products: [product('SYN-P1', 'v1'), product('SYN-P0', 'v1', { status: 'RETIRED', retiredAt: '2026-02-01T00:00:00Z' })],
    channels: [channel('SYN-A'), channel('SYN-B'), channel('SYN-Z', { effectiveEndsAt: '2026-02-01T00:00:00Z' })],
    uses: [use('SYN-UA', 'SYN-A'), use('SYN-UB', 'SYN-B'), use('SYN-UX', 'SYN-A', { status: 'REVOKED', revokedAt: '2026-02-01T00:00:00Z' })],
  });
  deepEqual(keysOf(productRows(shownProducts(c, all), new Set())), ['product:SYN-P1@v1', 'link:SYN-P1@v1/SYN-A', 'link:SYN-P1@v1/SYN-B']);
  deepEqual(keysOf(productRows(shownProducts(c, { ...all, ended: true }), new Set())).slice(3), ['product:SYN-P0@v1', idleKey, 'spare:SYN-Z']);
  deepEqual(keysOf(providerRows(shownProviders(c, all), new Set())), ['provider:SYN-S1', 'channel:SYN-A', 'use:SYN-UA', 'channel:SYN-B', 'use:SYN-UB']);
  deepEqual(keysOf(providerRows(shownProviders(c, { ...all, ended: true }), new Set())), ['provider:SYN-S1', 'channel:SYN-A', 'use:SYN-UA', 'use:SYN-UX', 'channel:SYN-B', 'use:SYN-UB', 'channel:SYN-Z']);
});

test('列表的四本册：名称、单位、渠道都搜得到，先后跟着树；没读到的那本是 null', () => {
  const c = cover(
    {
      products: [product('SYN-P2', 'v1', { displayName: '乙产品' }), product('SYN-P1', 'v1', { displayName: '甲产品' }), product('SYN-P0', 'v1', { displayName: '丙产品', status: 'RETIRED', retiredAt: '2026-02-01T00:00:00Z' })],
      mappings: [mapping('SYN-P0', 'v1', ['SYN-A']), mapping('SYN-P2', 'v1', ['SYN-B']), mapping('SYN-P1', 'v1', ['SYN-A', 'SYN-GONE'])],
    },
    [draft('SYN-P9', 'v1')],
  );
  const mapped = (phrase: string) => mappingRows(c, phrase)!.map((m) => m.productObjectId);
  deepEqual(versionRows(c, '').map((v) => v.objectId), ['SYN-P1', 'SYN-P2', 'SYN-P0'], '在用的在前；审批稿不在册上');
  deepEqual(versionRows(c, '乙').map((v) => v.objectId), ['SYN-P2']);
  deepEqual(mapped(''), ['SYN-P1', 'SYN-P2', 'SYN-P0']);
  deepEqual(mapped('甲'), ['SYN-P1']);
  deepEqual(mapped('SYN-B 渠道'), ['SYN-P2']);
  deepEqual(mapped('SYN-GONE'), ['SYN-P1'], '册上查不到的渠道照编号搜');
  deepEqual(channelProductRows(c, 'SYN-S1 合成单位').map((r) => r.channelProductId), ['SYN-A', 'SYN-B']);
  deepEqual(accountUseRows(c, 'SYN-UA-ACCT')!.map((u) => u.authorizationId), ['SYN-UA'], '搜账号只出那一笔，同一个渠道上别的账号不跟着出来');
  deepEqual(accountUseRows(c, 'SYN-B 渠道')!.map((u) => u.authorizationId), ['SYN-UB']);
  deepEqual([mappingRows(cover({ mappings: null }), ''), accountUseRows(cover({ uses: null }), '')], [null, null]);
});

test('对照：面单渠道产品在前；停用了还有产品提到的渠道留着；检索落在哪边筛哪边', () => {
  const c = cover({
    products: [product('SYN-N', 'v1', { form: 'NETWORK_SERVICE' }), product('SYN-P1', 'v1')],
    channels: [channel('SYN-A', { effectiveEndsAt: '2026-02-15T00:00:00Z' }), channel('SYN-B'), channel('SYN-Z', { effectiveEndsAt: '2026-02-01T00:00:00Z' })],
  });
  const matrix = matrixOf(c, all);
  deepEqual(matrix.columns.map((p) => p.objectId), ['SYN-P1', 'SYN-N']);
  deepEqual(matrix.groups.map((g) => g.channels.map((ch) => ch.id)), [['SYN-B', 'SYN-A']]);
  deepEqual(matrixOf(c, { phrase: 'SYN-P1', ended: false }).columns.length, 1);
  deepEqual(matrixOf(c, { phrase: 'SYN-P1', ended: false }).groups[0].channels.length, 2);
  deepEqual([matrixOf(c, { phrase: 'SYN-B', ended: false }).columns.length, matrixOf(c, { phrase: 'SYN-B', ended: false }).groups[0].channels.length], [2, 1]);
  deepEqual(matrixOf(c, { phrase: '没有这个', ended: false }), { columns: [], groups: [] });
});

test('有册没读到：说没核全，不当成缺', () => {
  equal(line(cover({ mappings: null })).state, 'unread');
  const c = cover({ sourcings: null });
  deepEqual([line(c).state, line(c).links[0].state, channelWork(line(c).links[0].channel)], ['unread', 'unread', null]);
  equal(cover({ agreements: null }).providers[0].agreement.state, 'unread');
});

test('没有产品在走的渠道：别的都齐了只等设产品，还差别的照说差什么', () => {
  const channels = [channel('SYN-A'), channel('SYN-B'), channel('SYN-C')];
  const spare = (more: Partial<ChannelSources['registers']>) => spareStanding(cover({ channels, ...more }).byChannel.get('SYN-C')!);
  const ready = { uses: [use('SYN-UC', 'SYN-C')], sourcings: [sourcing(['SYN-C', 'SYN-UC'])] };
  deepEqual(spare(ready), { label: '等着设产品', tone: 'info', why: '别的都齐了，设给产品就能出单' });
  equal(spare({}).why, '还差账号授权、择优取数');
});

test('换个看法，光标落在同一个渠道上；上面收着它的那一行一并给', () => {
  const c = cover({ channels: [channel('SYN-A'), channel('SYN-B'), channel('SYN-C')] });
  deepEqual(placeIn(c, 'providers', { product: 'SYN-P1@v1', channel: 'SYN-B' }), { key: 'channel:SYN-B', above: 'provider:SYN-S1' });
  deepEqual(placeIn(c, 'providers', { product: 'SYN-P1@v1' }), { key: 'channel:SYN-A', above: 'provider:SYN-S1' }, '只有产品时落在它头一个渠道上');
  deepEqual(placeIn(c, 'products', { channel: 'SYN-B' }), { key: 'link:SYN-P1@v1/SYN-B', above: 'product:SYN-P1@v1' });
  deepEqual(placeIn(c, 'products', { product: 'SYN-P1@v1' }), { key: 'product:SYN-P1@v1', above: '' });
  deepEqual(placeIn(c, 'products', { channel: 'SYN-C' }), { key: 'spare:SYN-C', above: idleKey });
  deepEqual([placeIn(c, 'products', { product: '不在册' }), placeIn(c, 'providers', { channel: '不在册' }), placeIn(c, 'products', {})], [null, null, null]);
});

test('「已结束」旁边的数：连同结束的一起数，减去平时列着的', () => {
  const c = cover({
    products: [product('SYN-P1', 'v1'), product('SYN-P0', 'v1', { retiredAt: '2026-02-01T00:00:00Z' })],
    channels: [channel('SYN-A'), channel('SYN-B'), channel('SYN-OLD', { effectiveEndsAt: '2026-02-01T00:00:00Z' })],
    uses: [use('SYN-UA', 'SYN-A'), use('SYN-UB', 'SYN-B'), use('SYN-UX', 'SYN-A', { status: 'REVOKED', revokedAt: '2026-02-01T00:00:00Z' })],
  });
  const hidden = (view: 'products' | 'providers' | 'matrix', phrase = '') => channelCount(c, view, { phrase, ended: true }) - channelCount(c, view, { phrase, ended: false });
  // 让位的产品与停用的渠道；停用的渠道与撤销的账号；停用的渠道。
  deepEqual([hidden('products'), hidden('providers'), hidden('matrix')], [2, 2, 1]);
  deepEqual([hidden('products', 'SYN-P0'), hidden('providers', 'SYN-B')], [1, 0]);
});
