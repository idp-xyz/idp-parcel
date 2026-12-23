// Covers: 登接单依据时带出来的几格——只有一种可能才替人定；照别的账户登时哪几格照它的、哪几格还是自己的。
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { BusinessPartyRecord, CreditPolicyRecord, CustomerAccountRecord, CustomerContractRecord, GroupLegalEntityRecord, PartyRelationshipRecord, ResolutionKeyRecord, SettlementPolicyRecord } from './api';
import { basisMoved, basisStart, chosenSettlement, creditChoices, settleChoices } from './basis-start';
import { customerCoverOf, liftVerdict, type CustomerCover } from './customer-cover';
import { bookOf, type Records } from './party-network';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const party = (partyId: string) => ({ partyId, partyName: partyId, effectiveFrom: since, registeredAt: since, status: 'EFFECTIVE', categories: [], serviceCategories: [], contactCount: 0, directory: { commonName: partyId, issues: [] } }) as unknown as BusinessPartyRecord;
const entity = (legalEntityId: string, partyId: string) => ({ legalEntityId, partyId, partyName: partyId, status: 'EFFECTIVE', effectiveFrom: since }) as GroupLegalEntityRecord;
const relation = (relationshipId: string, holderId: string) => ({ relationshipId, holderId, counterpartyId: 'SYN-LA', role: 'CUSTOMER', status: 'EFFECTIVE', category: 'DIRECT', scope: 'S', basis: 'B', effectiveStartsAt: since, registeredAt: since }) as PartyRelationshipRecord;
const account = (accountId: string, customerPartyId: string, status = 'EFFECTIVE') => ({ accountId, customerPartyId, status, effectiveFrom: since }) as CustomerAccountRecord;
const contract = (objectId: string, customerAccountId: string, scope: string) => ({ objectId, version: 'v1', customerAccountId, scope, status: 'EFFECTIVE', effectiveStartsAt: since, bindings: [] }) as unknown as CustomerContractRecord;
const settle = (objectId: string, contractLabel: string, chargeScope: string, more: Partial<SettlementPolicyRecord> = {}) =>
  ({ objectId, version: 'v1', contractLabel, method: 'TERMS', legalEntity: 'SYN-LE1', counterparty: 'SYN-P1', chargeScope, currency: 'CNY', effectiveStartsAt: since, registeredAt: since, status: 'EFFECTIVE', ...more }) as SettlementPolicyRecord;
const key = (customerAccountId: string, more: object = {}) =>
  ({
    customerAccountId,
    currentVersion: 1,
    versions: [{ version: 1, registeredAt: since, scope: 'SYN-S1', legalEntity: 'SYN-LE2', requiredBases: ['CUSTOMER_CONTRACT', 'SETTLEMENT_POLICY'], settlement: { counterparty: 'SYN-P1', chargeScope: 'SYN-FREIGHT', currency: 'CNY' }, ...more }],
  }) as unknown as ResolutionKeyRecord;
const cover = (keys: ResolutionKeyRecord[] = [], more: Partial<Records> = {}): CustomerCover =>
  customerCoverOf(
    bookOf(
      {
        parties: [party('SYN-LA'), party('SYN-LB'), party('SYN-P1'), party('SYN-P2')],
        relations: [relation('R1', 'SYN-P1'), relation('R2', 'SYN-P2')],
        entities: [entity('SYN-LE1', 'SYN-LA'), entity('SYN-LE2', 'SYN-LB')],
        accounts: [account('SYN-AC1', 'SYN-P1'), account('SYN-AC2', 'SYN-P2'), account('SYN-AC3', 'SYN-P2', 'DEACTIVATED')],
        contracts: [contract('SYN-CC1', 'SYN-AC1', 'SYN-S1'), contract('SYN-CC2', 'SYN-AC2', 'SYN-S2')],
        keys,
        agreements: [],
        uses: [],
        contacts: [],
        ...more,
      } as unknown as Records,
      now,
    ),
    { drafts: [], controls: new Map(), checks: null },
  );

test('没登过：范围取合同的，和客户自己结；怎么结只有一项时公司、费用、币种一起带，有几项就留给人选', () => {
  const one = basisStart(cover(), { accountId: 'SYN-AC1' }, [settle('SYN-ST1', 'SYN-CC1@v1', 'SYN-FREIGHT')]);
  deepEqual([one.scope, one.legalEntity, one.counterparty, one.chargeScope, one.currency, one.baseVersion], ['SYN-S1', 'SYN-LE1', 'SYN-P1', 'SYN-FREIGHT', 'CNY', 0]);
  deepEqual(one.requiredBases, [], '没有别的账户可照，要找哪几种由人勾');
  const two = basisStart(cover(), { accountId: 'SYN-AC1' }, [settle('SYN-ST1', 'SYN-CC1@v1', 'SYN-FREIGHT'), settle('SYN-ST2', 'SYN-CC1@v1', 'SYN-DUTY')]);
  deepEqual([two.legalEntity, two.chargeScope, two.currency], ['SYN-LE1', '', ''], '公司只有一家照带，费用有两项不替人选');
  const none = basisStart(cover(), { accountId: 'SYN-AC1', companyId: 'SYN-LE2' }, []);
  deepEqual([none.legalEntity, none.scope], ['SYN-LE2', 'SYN-S1']);
});

test('可选的结法：别的合同的、已经退役的不列，写成同样四格的只留一条', () => {
  const c = cover();
  const line = c.contracts.get('SYN-CC1');
  const found = settleChoices(c, line, [
    settle('SYN-ST1', 'SYN-CC1@v1', 'SYN-FREIGHT'),
    settle('SYN-ST2', 'SYN-CC1@v1', 'SYN-FREIGHT'),
    settle('SYN-ST3', 'SYN-CC2@v1', 'SYN-FREIGHT'),
    settle('SYN-ST4', 'SYN-CC1@v1', 'SYN-DUTY', { retiredAt: '2026-01-01T00:00:00Z' }),
  ]);
  deepEqual(found.map((f) => f.key), ['SYN-ST1@v1']);
  const start = basisStart(c, { accountId: 'SYN-AC1' }, [settle('SYN-ST1', 'SYN-CC1@v1', 'SYN-FREIGHT')]);
  equal(chosenSettlement(found, start)?.key, 'SYN-ST1@v1');
  equal(chosenSettlement(found, { ...start, currency: 'USD' }), undefined);
});

test('照别的账户登：公司、要找的几种、费用照它的，范围和客户还是自己的；登过的在自己最新一版上改', () => {
  const start = basisStart(cover([key('SYN-AC1')]), { accountId: 'SYN-AC2', like: 'SYN-AC1' }, []);
  deepEqual([start.customerAccountId, start.baseVersion, start.scope, start.legalEntity, start.counterparty, start.chargeScope], ['SYN-AC2', 0, 'SYN-S2', 'SYN-LE2', 'SYN-P2', 'SYN-FREIGHT']);
  deepEqual(start.requiredBases, ['CUSTOMER_CONTRACT', 'SETTLEMENT_POLICY']);
  const third = basisStart(cover([key('SYN-AC1', { settlement: { counterparty: 'SYN-LB', chargeScope: 'SYN-FREIGHT', currency: 'CNY' } })]), { accountId: 'SYN-AC2', like: 'SYN-AC1' }, []);
  equal(third.counterparty, 'SYN-LB', '和第三家结的照抄');
  const again = basisStart(cover([key('SYN-AC1'), key('SYN-AC2', { scope: 'SYN-S9', legalEntity: 'SYN-LE1' })]), { accountId: 'SYN-AC2', like: 'SYN-AC1' }, []);
  deepEqual([again.baseVersion, again.legalEntity], [1, 'SYN-LE2']);
  deepEqual(basisStart(cover([key('SYN-AC1')]), { accountId: 'SYN-AC2' }, []).requiredBases, ['CUSTOMER_CONTRACT', 'SETTLEMENT_POLICY'], '别的账户都勾这几种，照着先勾好');
});

test('信用额度只列这家公司、这个范围在用的；放到停用的账户上不接', () => {
  const credit = (objectId: string, more: Partial<CreditPolicyRecord>) => ({ objectId, version: 'v1', legalEntity: 'SYN-LE1', authorityLevel: 'SYN-L1', chargeType: 'SYN-FREIGHT', effectiveStartsAt: since, status: 'EFFECTIVE', versionScope: 'SYN-S1', ...more }) as unknown as CreditPolicyRecord;
  const rows = [credit('A', {}), credit('B', {}), credit('C', { legalEntity: 'SYN-LE2' }), credit('D', { versionScope: 'SYN-S2' } as never), credit('E', { authorityLevel: 'SYN-L2', retiredAt: '2026-01-01T00:00:00Z' })];
  deepEqual(creditChoices(now, { scope: 'SYN-S1', legalEntity: 'SYN-LE1' }, rows).map((c) => c.level + '/' + c.chargeType), ['SYN-L1/SYN-FREIGHT']);
  const c = cover([key('SYN-AC1')]);
  equal(liftVerdict(c, { contract: 'SYN-CC1' }, 'SYN-AC1'), null);
  equal(liftVerdict(c, { contract: 'SYN-CC1' }, 'SYN-AC2')?.tone, 'go');
  equal(liftVerdict(c, { contract: 'SYN-CC1' }, 'SYN-AC3')?.tone, 'no');
  equal(liftVerdict(c, { basis: 'SYN-AC1' }, 'SYN-AC2')?.text, '照 SYN-AC1 登接单依据');
});

test('合同上还没定怎么结：客户只和我们一家公司合作，就由那一家接；和几家都合作的留给人选', () => {
  const start = (more: Partial<Records> = {}) => basisStart(cover([], more), { accountId: 'SYN-AC1' }, []).legalEntity;
  equal(start(), 'SYN-LE1');
  const both = [relation('R1', 'SYN-P1'), { ...relation('R3', 'SYN-P1'), counterpartyId: 'SYN-LB' }];
  equal(start({ relations: both }), '');
  equal(start({ relations: [] }), '');
});

test('还没登过的换一个账户：替人带的跟着换，人改过的留着；从原合同上挑的那一项整个跟着合同走', () => {
  const policies = [settle('SYN-ST1', 'SYN-CC1@v1', 'SYN-FREIGHT'), settle('SYN-ST2', 'SYN-CC2@v1', 'SYN-DUTY', { legalEntity: 'SYN-LE2', counterparty: 'SYN-P2', currency: 'USD' })];
  const c = cover();
  const [before, next] = ['SYN-AC1', 'SYN-AC2'].map((accountId) => basisStart(c, { accountId }, policies));
  const four = (d: typeof before) => [d.customerAccountId, d.scope, d.legalEntity, d.counterparty, d.chargeScope, d.currency];
  deepEqual(four(basisMoved(before, before, next, true)), ['SYN-AC2', 'SYN-S2', 'SYN-LE2', 'SYN-P2', 'SYN-DUTY', 'USD']);
  const mine = { ...before, legalEntity: 'SYN-LE9', chargeScope: 'SYN-MINE', requiredBases: ['CUSTOMER_CONTRACT' as const] };
  const moved = basisMoved(mine, before, next, false);
  deepEqual(four(moved), ['SYN-AC2', 'SYN-S2', 'SYN-LE9', 'SYN-P2', 'SYN-MINE', 'USD']);
  const bare = { ...next, scope: '' };
  equal(basisMoved(before, before, bare, true).scope, '', '那个账户没有合同：范围不留着原账户的，由人选');
  equal(basisMoved({ ...before, scope: 'SYN-S9' }, before, bare, true).scope, 'SYN-S9');
  deepEqual(moved.requiredBases, ['CUSTOMER_CONTRACT'], '勾的几种照旧：给几个账户登一样的常见');
});
