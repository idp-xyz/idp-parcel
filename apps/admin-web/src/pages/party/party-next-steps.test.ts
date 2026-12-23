import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { BusinessPartyRecord, CustomerAccountRecord, GroupLegalEntityRecord, PartyRelationshipRecord } from './api';
import { channelAskOf } from './channel-workspace-address';
import { bookOf, type Records } from './party-network';
import { awayHash, isAway, leadsNextStep } from './party-next-steps';
import { customerAskOf } from './party-contracts-address';
import { supplierAgreementsEntityOf, supplierAgreementsSupplierOf } from './supplier-agreements-address';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const party = (partyId: string) =>
  ({ partyId, partyName: partyId, effectiveFrom: since, registeredAt: since, status: 'EFFECTIVE', serviceCategories: [], contactCount: 1, directory: { issues: [], numbers: [], companyIds: [] } }) as unknown as BusinessPartyRecord;
const relation = (holderId: string, counterpartyId: string, role: string) =>
  ({ relationshipId: [holderId, counterpartyId, role].join('-'), holderId, counterpartyId, role, status: 'EFFECTIVE', category: 'DIRECT', scope: 'SYN', effectiveStartsAt: since, registeredAt: since }) as PartyRelationshipRecord;
const records: Records = {
  parties: ['P1', 'P2', 'CU', 'SU', 'OK'].map(party),
  entities: [
    { legalEntityId: 'LE1', partyId: 'P1', status: 'EFFECTIVE' },
    { legalEntityId: 'LE2', partyId: 'P2', status: 'EFFECTIVE' },
  ] as GroupLegalEntityRecord[],
  // SU 在 P1 只是账号持有方，在 P2 才是供应商。
  relations: [relation('CU', 'P1', 'CUSTOMER'), relation('CU', 'P2', 'CUSTOMER'), relation('SU', 'P1', 'ACCOUNT_HOLDER'), relation('SU', 'P2', 'SUPPLIER')],
  accounts: [{ accountId: 'SYN-ACC-1', customerPartyId: 'CU', status: 'EFFECTIVE', effectiveFrom: since }] as CustomerAccountRecord[],
  contracts: [],
  keys: [],
  agreements: [],
  uses: [],
  contacts: [],
};
const book = bookOf(records, now);

// Covers: 去别的页办时把已经知道的格都带上，到了那边读得回来；从哪家公司那一行点进来就带哪家，那一行不是这个角色时带担任这个
// 角色的那家。接单依据与协议认公司主体编号，账号使用授权认往来单位编码。
test('要到别的页办的几样带着谁过去', () => {
  const contract = awayHash(book, 'CU', 'contract', 'P2');
  deepEqual(customerAskOf(contract), { open: 'contract', account: 'SYN-ACC-1', from: 'business-parties', price: '', products: [] });
  const basis = awayHash(book, 'CU', 'basis', 'P2');
  deepEqual(customerAskOf(basis), { open: 'basis', account: 'SYN-ACC-1', company: 'LE2', from: 'business-parties' });
  deepEqual(customerAskOf(awayHash(book, 'CU', 'basis')), { open: 'basis', account: 'SYN-ACC-1', company: 'LE1', from: 'business-parties' });
  const agreement = awayHash(book, 'SU', 'agreement', 'P1');
  deepEqual([supplierAgreementsSupplierOf(agreement), supplierAgreementsEntityOf(agreement)], ['SU', 'LE2']);
  deepEqual(channelAskOf(awayHash(book, 'SU', 'authorised', 'P2')), { open: 'account', holder: 'SU', company: 'P1', from: 'business-parties' });
  deepEqual([isAway('contract'), isAway('account'), isAway('cooperation')], [true, false, false]);
});

// Covers: 「走到哪一步」那张卡上有主动作时，头区的几枚都退成描边；都办齐了、没读到册、查无此家时不退。
test('这一屏的主动作归哪一处', () => {
  deepEqual([leadsNextStep(book, 'CU'), leadsNextStep(book, 'OK'), leadsNextStep(book, 'SYN-NOBODY'), leadsNextStep(null, 'CU')], [true, true, false, false]);
  const unread = bookOf({ ...records, contracts: null, keys: null }, now);
  equal(leadsNextStep(unread, 'CU'), false);
});
