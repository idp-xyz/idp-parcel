import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ApiResult } from '../catalogue-api';
import type {
  CustomerAccountListResponseBody,
  CustomerAccountRecord,
  PartyRelationshipListResponseBody,
  PartyRelationshipRecord,
} from './api';
import {
  deactivationLeftoverShown,
  deactivationLeftoversOf,
  leftoverCountText,
  liveCustomerAccountConditionsOf,
  nothingLeftBehind,
} from './party-deactivation-leftovers';

// 本文件钉的是停用对话框上方那一块列什么：停用只停单位自己，名下没停的客户账户照常能下单、在用的合作关系不跟着结束，
// 按下之前要看得见是哪些。读不到不当作没有。

const PARTY = 'SYN-PARTY-01';

function account(accountId: string): CustomerAccountRecord {
  return {
    tenantId: 'SYN-TENANT-01',
    accountId,
    customerPartyId: PARTY,
    customerPartyNameKnown: true,
    status: 'EFFECTIVE',
    revision: 1,
    basis: 'SYN-BASIS-01',
    effectiveFrom: '2026-01-01T00:00:00Z',
    registeredAt: '2026-01-01T00:00:00Z',
  };
}

function relationship(over: Partial<PartyRelationshipRecord>): PartyRelationshipRecord {
  return {
    tenantId: 'SYN-TENANT-01',
    relationshipId: 'SYN-REL-01',
    revision: 1,
    holderId: PARTY,
    holderName: '合成客户甲',
    holderNameKnown: true,
    counterpartyId: 'SYN-OURS-01',
    counterpartyName: '合成我方公司',
    counterpartyNameKnown: true,
    role: 'CUSTOMER',
    scope: '',
    basis: 'SYN-BASIS-01',
    status: 'EFFECTIVE',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    registeredAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

function accountsAnswer(ids: string[], next: string | null = null): ApiResult<CustomerAccountListResponseBody> {
  return {
    kind: 'outcome',
    status: 200,
    body: { outcome: 'CUSTOMER_ACCOUNTS_LISTED', accounts: ids.map(account), page: { size: 200, next, total: null } },
  };
}

function relationshipsAnswer(rows: PartyRelationshipRecord[]): ApiResult<PartyRelationshipListResponseBody> {
  return {
    kind: 'outcome',
    status: 200,
    body: { outcome: 'PARTY_RELATIONSHIPS_LISTED', relationships: rows, page: { size: 50, next: null, total: null } },
  };
}

const failed = { kind: 'noAnswer', status: 503, code: 'UNAVAILABLE' } as ApiResult<never>;

// Covers: 账户那一问按所属单位筛，只要没停用的——还没生效的到点也会接单，一并算。
test('the account question asks for the party’s accounts that are not deactivated', () => {
  deepEqual(liveCustomerAccountConditionsOf(PARTY), {
    pageSize: 200,
    filters: { customerPartyId: [PARTY], status: ['REGISTERED', 'EFFECTIVE'] },
  });
});

// Covers: 在用的关系才列，结束了的不列；每条说清它站哪一侧。
test('live relationships are named with the side the party stands on', () => {
  const leftovers = deactivationLeftoversOf(
    PARTY,
    accountsAnswer(['SYN-ACC-01', 'SYN-ACC-02']),
    relationshipsAnswer([
      relationship({}),
      relationship({
        relationshipId: 'SYN-REL-02',
        holderId: 'SYN-SUP-01',
        holderName: '合成供应商乙',
        counterpartyId: PARTY,
        role: 'SUPPLIER',
      }),
      relationship({ relationshipId: 'SYN-REL-03', status: 'ENDED' }),
    ]),
  );
  deepEqual(leftovers, {
    accounts: { shown: ['SYN-ACC-01', 'SYN-ACC-02'], count: 2, more: false },
    deliveries: { shown: [], count: 0, more: false },
    relationships: { shown: ['对 合成我方公司 担任客户', '合成供应商乙 对它担任供应商'], count: 2, more: false },
  });
});

// Covers: 还在读就什么都不交；读不到的那一类是 unknown，不折成「没有」。
test('an unanswered register is unknown, never empty', () => {
  equal(deactivationLeftoversOf(PARTY, null, relationshipsAnswer([])), null);
  const leftovers = deactivationLeftoversOf(PARTY, failed, relationshipsAnswer([]));
  equal(leftovers?.accounts, 'unknown');
  equal(leftovers === null ? true : nothingLeftBehind(leftovers), false);
});

// Covers: 两册都答出来且都空，才说「不需要另外处理」。
test('nothing is left behind only when both registers answer empty', () => {
  const leftovers = deactivationLeftoversOf(PARTY, accountsAnswer([]), relationshipsAnswer([relationship({ status: 'ENDED' })]));
  equal(leftovers !== null && nothingLeftBehind(leftovers), true);
});

// Covers: 点名的条数有上限，数照实报；读口还有下一页时数只是下限。
test('the count stays honest when rows are capped or the page is not the last', () => {
  const ids = Array.from({ length: deactivationLeftoverShown + 2 }, (_, index) => `SYN-ACC-${index + 1}`);
  const leftovers = deactivationLeftoversOf(PARTY, accountsAnswer(ids, 'cursor'), relationshipsAnswer([]));
  const accounts = leftovers?.accounts;
  if (accounts === undefined || accounts === 'unknown') throw new Error('accounts should be answered');
  equal(accounts.shown.length, deactivationLeftoverShown);
  equal(leftoverCountText(accounts, '个'), `不止 ${ids.length} 个`);
  equal(leftoverCountText({ shown: [], count: 2, more: false }, '段'), '2 段');
});

test('仅有代送授权时停用仍提示单独处理，后续页未知时不能宣称没有授权', () => {
  const item = relationship({ role: 'AUTHORIZED_DELIVERING_PARTY', category: 'DELIVERY', status: 'EFFECTIVE' });
  const pending = deactivationLeftoversOf(PARTY, accountsAnswer([]), relationshipsAnswer([item]))!;
  equal(nothingLeftBehind(pending), false);
  deepEqual(pending.deliveries, { shown: ['替 合成我方公司 送货'], count: 1, more: false });
  const incomplete = relationshipsAnswer([]);
  if (incomplete.kind === 'outcome') incomplete.body.page.next = 'more';
  equal(nothingLeftBehind(deactivationLeftoversOf(PARTY, accountsAnswer([]), incomplete)!), false);
});
