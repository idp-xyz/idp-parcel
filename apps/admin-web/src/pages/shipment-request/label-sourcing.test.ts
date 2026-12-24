import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { ChannelSelectionSourcingRecord } from '../channel-selection/api';
import type { ChannelAccountUseRecord, ChannelProductRecord, ResolutionKeyRecord, SupplierAgreementRecord } from '../party/api';
import type { PriceCardRecord } from '../pricing/api';
import type { RouteBooks } from './label-routes';
import { choicesFor, draftOfSourcing, emptyCandidate, hasIssue, pricingScopeOf, refill, scopeIssues, scopeRows, sourcingOf } from './label-sourcing';

const now = new Date('2026-08-05T00:00:00Z');
const from = '2026-01-01T00:00:00Z';
const channel = (channelProductId: string, providerPartyId: string) => ({ channelProductId, revision: 1, name: `名 ${channelProductId}`, providerPartyId, effectiveStartsAt: from }) as ChannelProductRecord;
const use = (authorizationId: string, channelId: string, extra: Partial<ChannelAccountUseRecord> = {}) => ({ authorizationId, revision: 1, account: `ACCT-${authorizationId}`, grantor: 'SYN-HOLDER', grantee: 'SYN-LE', channel: channelId, scope: 'SYN-SCOPE', status: 'PUBLISHED', effectiveStartsAt: from, ...extra }) as ChannelAccountUseRecord;
const agreement = (objectId: string, version: string, supplier: string, purchasePlan: string, extra: Partial<SupplierAgreementRecord> = {}) => ({ objectId, version, scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: from, publishedAt: from, contentRegistered: true, supplier, legalEntity: 'SYN-LE', purchasePlan, ...extra }) as SupplierAgreementRecord;
const card = (planId: string, planVersion: string, scope = 'SYN-PRICING') => ({ planId, planVersion, direction: 'BUY', scope, effectiveFrom: from }) as PriceCardRecord;
const books: RouteBooks = {
  entities: [],
  channels: [channel('SYN-CH-A', 'SYN-SUP-A'), channel('SYN-CH-B', 'SYN-SUP-B')],
  uses: [use('SYN-CAU-A', 'SYN-CH-A'), use('SYN-CAU-B', 'SYN-CH-B'), use('SYN-CAU-B2', 'SYN-CH-B'), use('SYN-CAU-OLD', 'SYN-CH-A', { status: 'REVOKED' }), use('SYN-CAU-ELSE', 'SYN-CH-A', { scope: 'SYN-OTHER' })],
  agreements: [agreement('SYN-AGR-A', 'v1', 'SYN-SUP-A', 'SYN-PLAN-A'), agreement('SYN-AGR-B', 'v1', 'SYN-SUP-B', 'SYN-PLAN-B@v2')],
  cards: [card('SYN-PLAN-A', 'v1'), card('SYN-PLAN-B', 'v2')],
};
const sourcing = (scope: string, extra: Partial<ChannelSelectionSourcingRecord> = {}): ChannelSelectionSourcingRecord => ({
  scope,
  constraint: 'UNCONSTRAINED',
  allowedChannels: [],
  pricingScope: 'SYN-PRICING',
  candidates: [
    { candidate: 'SYN-CH-A', authorization: 'SYN-CAU-A', agreement: 'SYN-AGR-A', buyPlan: 'SYN-PLAN-A' },
    { candidate: 'SYN-CH-B', authorization: 'SYN-CAU-B', agreement: 'SYN-AGR-B', agreementVersion: 'v1', buyPlan: 'SYN-PLAN-B', buyPlanVersion: 'v2' },
  ],
  revision: 1,
  registeredAt: from,
  registeredBy: 'OPERATOR/SYN',
  ...extra,
});
const key = (scope: string): ResolutionKeyRecord => ({ customerAccountId: `SYN-AC-${scope}`, currentVersion: 1, versions: [{ version: 1, registeredAt: from, scope, legalEntity: 'SYN-LE', requiredBases: [] }] });
const everything = { shut: new Set<string>(), matches: () => true };

// Covers: 客户已经能在里面下单、却没定从哪几家选的业务范围排最前；收起的只剩一行。
test('还没定渠道的业务范围排最前，收起的不摆下面几家', () => {
  const rows = scopeRows([sourcing('SYN-SCOPE')], [key('SYN-NEW'), key('SYN-SCOPE')], books, now, everything);
  deepEqual(rows.map((row) => row.key), ['scope|SYN-NEW', 'scope|SYN-SCOPE', 'route|SYN-SCOPE|SYN-CH-A', 'route|SYN-SCOPE|SYN-CH-B']);
  equal(rows[0].kind === 'scope' && rows[0].sourcing, null);
  equal(rows[0].open, undefined);
  deepEqual(scopeRows([sourcing('SYN-SCOPE')], [], books, now, { ...everything, shut: new Set(['SYN-SCOPE']) }).map((row) => row.key), ['scope|SYN-SCOPE']);
});

test('按渠道搜只留对得上的那一家，按业务范围搜整组都在', () => {
  const find = (word: string) => scopeRows([sourcing('SYN-SCOPE')], [], books, now, { ...everything, matches: (words) => words.some((each) => each.includes(word)) }).map((row) => row.key);
  deepEqual(find('SYN-CH-B'), ['scope|SYN-SCOPE', 'route|SYN-SCOPE|SYN-CH-B']);
  equal(find('SYN-SCOPE').length, 3);
  deepEqual(find('没有的词'), []);
});

// Covers: 册上的一份改也不改再登，送出去的还是那一份：随换版的不带版本，锁定的带着。
test('册上的一份读进表单再送出去不走样', () => {
  const { revision: _revision, registeredAt: _at, registeredBy: _by, ...held } = sourcing('SYN-SCOPE', { constraint: 'CONSTRAINED', allowedChannels: ['SYN-CH-A'] });
  deepEqual(sourcingOf(draftOfSourcing('SYN-SCOPE', sourcing('SYN-SCOPE', { constraint: 'CONSTRAINED', allowedChannels: ['SYN-CH-A'] }))), held);
  // 去掉一家以后，只许走的名单里也跟着没有它。
  const draft = draftOfSourcing('SYN-SCOPE', sourcing('SYN-SCOPE', { constraint: 'CONSTRAINED', allowedChannels: ['SYN-CH-A', 'SYN-CH-B'] }));
  deepEqual(sourcingOf({ ...draft, candidates: draft.candidates.slice(0, 1) }).allowedChannels, ['SYN-CH-A']);
});

// Covers: 撤销的、管别的业务范围的授权不列；协议锁着价卡版本的，只给锁定那一版，登过随价卡调价的不说成用不了；填着的现在用不了，也摆着并点明。
test('每一格只列选了走得通的，填着的不悄悄换掉', () => {
  const a = choicesFor({ ...emptyCandidate, candidate: 'SYN-CH-A', authorization: 'SYN-CAU-OLD' }, 'SYN-SCOPE', books, now, String);
  deepEqual(a.authorizations.map((option) => option.value), ['SYN-CAU-A', 'SYN-CAU-OLD']);
  equal(a.authorizations[1].label, 'SYN-CAU-OLD（现在用不了）');
  deepEqual(a.agreements.map((option) => option.value), ['SYN-AGR-A', 'SYN-AGR-A@v1']);
  deepEqual(a.plans, []);
  deepEqual(choicesFor({ ...emptyCandidate, candidate: 'SYN-CH-A', agreement: 'SYN-AGR-A' }, 'SYN-SCOPE', books, now, String).plans.map((option) => option.value), ['SYN-PLAN-A', 'SYN-PLAN-A@v1']);
  deepEqual(choicesFor({ ...emptyCandidate, candidate: 'SYN-CH-B', agreement: 'SYN-AGR-B' }, 'SYN-SCOPE', books, now, String).plans.map((option) => option.value), ['SYN-PLAN-B@v2']);
  deepEqual(choicesFor({ ...emptyCandidate, candidate: 'SYN-CH-B', agreement: 'SYN-AGR-B', plan: 'SYN-PLAN-B' }, 'SYN-SCOPE', books, now, String).plans.map((option) => option.label), ['SYN-PLAN-B（随价卡调价）', 'SYN-PLAN-B 锁定 v2']);
});

test('选了渠道，只有一种走法的几格直接带上；两个账号都行的由人挑', () => {
  deepEqual(refill({ ...emptyCandidate, candidate: 'SYN-CH-A' }, 'SYN-SCOPE', books, now), { candidate: 'SYN-CH-A', authorization: 'SYN-CAU-A', agreement: 'SYN-AGR-A', plan: 'SYN-PLAN-A' });
  deepEqual(refill({ ...emptyCandidate, candidate: 'SYN-CH-B' }, 'SYN-SCOPE', books, now), { candidate: 'SYN-CH-B', authorization: '', agreement: 'SYN-AGR-B', plan: 'SYN-PLAN-B@v2' });
  equal(pricingScopeOf([{ ...emptyCandidate, plan: 'SYN-PLAN-A' }], books), 'SYN-PRICING');
  equal(pricingScopeOf([emptyCandidate], books), '');
});

test('缺哪一格点名哪一格，同一家不能加两回', () => {
  const draft = draftOfSourcing('SYN-SCOPE', sourcing('SYN-SCOPE'));
  equal(hasIssue(scopeIssues(draft)), false);
  const twice = scopeIssues({ ...draft, only: [], candidates: [draft.candidates[0], { ...draft.candidates[0], plan: '' }] });
  equal(twice.rows[1].candidate, '这个渠道上面已经有了');
  equal(twice.rows[1].plan, '选采购价卡');
  equal(twice.only, '至少勾一家');
  equal(scopeIssues({ ...draft, candidates: [] }).candidates, '至少加一家渠道');
});
