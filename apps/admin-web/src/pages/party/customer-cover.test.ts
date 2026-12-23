// Covers: 「客户与合同」按客户排的归法——合同一份一行、说了算的是哪一版；账户卡在哪一步；服务端核对的答复怎么说成人话。
import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { AcceptanceCheckRecord, AcceptanceCheckResultRecord, BusinessPartyRecord, CustomerAccountRecord, CustomerContractRecord, GroupLegalEntityRecord, PartyRelationshipRecord, ResolutionKeyRecord } from './api';
import { accountPill, checkGroups, contractDraftIn, contractPill, contractWaiting, customerCoverOf, customerFolds, customerNote, customerRows, customerTasks, foundOf, gapText, kindsNeeded, shownCustomers, waivesControl, type ContractDraft, type CustomerCover } from './customer-cover';
import { bookOf, type Records } from './party-network';
import type { PublicationDraftRecord } from './publication-draft-api';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const party = (partyId: string) =>
  ({ partyId, partyName: partyId + ' 合成单位', effectiveFrom: since, registeredAt: since, status: 'EFFECTIVE', categories: [], serviceCategories: [], contactCount: 1, directory: { commonName: partyId, issues: [], numbers: [] } }) as unknown as BusinessPartyRecord;
const entity = (legalEntityId: string, partyId: string) => ({ legalEntityId, partyId, partyName: partyId, status: 'EFFECTIVE', effectiveFrom: since }) as GroupLegalEntityRecord;
const relation = (relationshipId: string, holderId: string) =>
  ({ relationshipId, holderId, counterpartyId: 'SYN-LA', role: 'CUSTOMER', status: 'EFFECTIVE', category: 'DIRECT', scope: 'SYN-SCOPE', basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since }) as PartyRelationshipRecord;
const account = (accountId: string, customerPartyId: string, more: Partial<CustomerAccountRecord> = {}) => ({ accountId, customerPartyId, status: 'EFFECTIVE', effectiveFrom: since, ...more }) as CustomerAccountRecord;
const contract = (objectId: string, version: string, customerAccountId: string, more: Partial<CustomerContractRecord> = {}) =>
  ({ objectId, version, customerAccountId, scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: since, bindings: [], ...more }) as unknown as CustomerContractRecord;
const key = (customerAccountId: string, requiredBases = ['CUSTOMER_CONTRACT', 'SETTLEMENT_POLICY']) =>
  ({ customerAccountId, currentVersion: 1, versions: [{ version: 1, registeredAt: since, scope: 'SYN-SCOPE', legalEntity: 'SYN-LE', requiredBases }] }) as unknown as ResolutionKeyRecord;
const result = (more: Partial<AcceptanceCheckResultRecord> = {}): AcceptanceCheckResultRecord => ({ resolution: 'UNIQUELY_RESOLVED', adopted: [], missing: [], conflicting: [], awaitingContract: [], ...more });
const check = (customerAccountId: string, ...results: AcceptanceCheckResultRecord[]): AcceptanceCheckRecord => ({ customerAccountId, keyVersion: 1, results });
const pending = (objectId: string, version: string, customerAccount: string | null, more: Partial<PublicationDraftRecord> = {}): ContractDraft =>
  contractDraftIn({ kind: 'CUSTOMER_CONTRACT', objectId, version, scope: 'SYN-SCOPE', effectiveStartsAt: since, status: 'PENDING_APPROVAL', submittedAt: since, readable: customerAccount !== null, content: customerAccount === null ? undefined : { customerContract: { contractContent: { customerAccount } } }, ...more } as PublicationDraftRecord);

const records = (more: Partial<Records> = {}): Records =>
  ({
    parties: [party('SYN-LA'), party('SYN-P1'), party('SYN-P2'), party('SYN-P3')],
    relations: [relation('R1', 'SYN-P1'), relation('R2', 'SYN-P2'), relation('R3', 'SYN-P3')],
    entities: [entity('SYN-LE', 'SYN-LA')],
    accounts: [account('SYN-AC1', 'SYN-P1'), account('SYN-AC2', 'SYN-P2')],
    contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1')],
    keys: [key('SYN-AC1')],
    agreements: [],
    uses: [],
    contacts: [],
    ...more,
  }) as unknown as Records;
const cover = (more: Partial<Records> = {}, checks: AcceptanceCheckRecord[] | null = [check('SYN-AC1', result())], drafts: ContractDraft[] = []): CustomerCover =>
  customerCoverOf(bookOf(records(more), now), { drafts, controls: new Map(), checks });
const stateOf = (c: CustomerCover, id = 'SYN-AC1') => [c.accounts.get(id)?.state, c.accounts.get(id)?.why];
const lineOf = (c: CustomerCover, id = 'SYN-CC1') => c.contracts.get(id)!;

test('账户卡在哪一步：没合同、没登接单依据、缺依据、齐了；没核到的不说齐也不说缺', () => {
  deepEqual(stateOf(cover()), ['ready', '']);
  deepEqual(stateOf(cover(), 'SYN-AC2'), ['contract', '还没签合同']);
  deepEqual(stateOf(cover({ keys: [] }, [])), ['basis', '还没登接单依据']);
  deepEqual(stateOf(cover({}, null)), ['unknown', ''], '旧版服务端不核');
  equal(cover({}, null).checked, false);
  deepEqual(stateOf(cover({ keys: undefined } as Partial<Records>, null)), ['unknown', ''], '接单依据那一册没读到，不说没登');
  deepEqual(stateOf(cover({}, [check('SYN-AC1', result({ resolution: 'NO_APPLICABLE_BASIS', missing: ['SETTLEMENT_POLICY'] }))])), ['gap', '缺结算政策']);
  deepEqual(stateOf(cover({ accounts: [account('SYN-AC1', 'SYN-P1', { status: 'DEACTIVATED' })] })), ['stopped', '']);
  deepEqual(stateOf(cover({ contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1', { effectiveStartsAt: '2026-06-01T00:00:00Z' })] })), ['contract', '合同还没到开始那天']);
  deepEqual(stateOf(cover({ contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1', { effectiveEndsAt: '2026-01-01T00:00:00Z' })] })), ['contract', '合同都结束了']);
  deepEqual(stateOf(cover({ contracts: [] }, [], [pending('SYN-CC9', 'v1', 'SYN-AC1')])), ['contract', '合同还没发布']);
});

test('几个产品缺同一样只说一次，说清几个里有几个；有的齐有的不齐不算整户接不了', () => {
  const lacking = result({ resolution: 'NO_APPLICABLE_BASIS', missing: ['ACCEPTANCE_RULE_PACKAGE'] });
  const mixed = cover({}, [check('SYN-AC1', { ...result(), serviceProduct: 'SYN-A' }, { ...lacking, serviceProduct: 'SYN-B' }, { ...lacking, serviceProduct: 'SYN-C' })]);
  deepEqual(stateOf(mixed), ['gap', '共 3 个产品，2 个产品缺接单规则包']);
  equal(accountPill(mixed.accounts.get('SYN-AC1')!).label, '部分产品接不了');
  const all = cover({}, [check('SYN-AC1', { ...lacking, serviceProduct: 'SYN-B' }, { ...lacking, serviceProduct: 'SYN-C' })]);
  deepEqual(stateOf(all), ['gap', '缺接单规则包']);
  equal(accountPill(all.accounts.get('SYN-AC1')!).label, '依据没齐');
  deepEqual(checkGroups(mixed.accounts.get('SYN-AC1')!.check!).map((g) => [g.ready, g.products]), [[false, ['SYN-B', 'SYN-C']], [true, ['SYN-A']]]);
  equal(gapText(checkGroups(check('x', result({ resolution: 'APPLICABILITY_CONFLICT', missing: ['SETTLEMENT_POLICY'], conflicting: ['CUSTOMER_CONTRACT'] })))[0]), '缺结算政策，客户合同同时有两份在用');
  equal(gapText(checkGroups(check('x', result({ resolution: 'RESOLUTION_PENDING', reason: 'NAMED_REFERENCE_NOT_CONFIRMED' })))[0]), '几样依据互相指的对不上');
});

test('一种依据找得怎么样：没要的、缺的、撞的、等合同的；都齐了却没有这一样，是合同写明不做', () => {
  const all = ['CUSTOMER_CONTRACT', 'SETTLEMENT_POLICY', 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY'];
  equal(foundOf(result(), ['CUSTOMER_CONTRACT'], 'SETTLEMENT_POLICY').state, 'unneeded');
  equal(foundOf(result({ missing: ['CUSTOMER_CONTRACT'], awaitingContract: ['SETTLEMENT_POLICY'] }), all, 'SETTLEMENT_POLICY').state, 'waiting');
  deepEqual(foundOf(result({ adopted: [{ kind: 'CUSTOMER_CONTRACT', objectId: 'SYN-CC1', version: 'v1' }] }), all, 'CUSTOMER_CONTRACT'), { state: 'found', objectId: 'SYN-CC1', version: 'v1' });
  equal(foundOf(result({ adopted: [{ kind: 'CUSTOMER_CONTRACT', objectId: 'SYN-CC1', version: 'v1' }] }), all, 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY').state, 'waived');
  equal(foundOf(result({ resolution: 'NO_APPLICABLE_BASIS', missing: ['SETTLEMENT_POLICY'] }), all, 'CUSTOMER_CONTRACT').state, 'found', '没找齐时服务端不交出找到的是哪一份，只知道这一样不缺');
  equal(foundOf(result({ resolution: 'RESOLUTION_PENDING' }), all, 'CUSTOMER_CONTRACT').state, 'unsure');
  deepEqual(kindsNeeded([...cover().accounts.values()]), ['CUSTOMER_CONTRACT', 'SETTLEMENT_POLICY']);
});

test('一份合同一行，说了算的是在用的那一版；换版、到期、撞上、待发布各说各的', () => {
  const of = (...contracts: CustomerContractRecord[]) => lineOf(cover({ contracts }));
  const v2 = contract('SYN-CC1', 'v2', 'SYN-AC1', { effectiveStartsAt: '2026-04-01T00:00:00Z' });
  const swap = of(contract('SYN-CC1', 'v1', 'SYN-AC1', { effectiveEndsAt: '2026-03-20T00:00:00Z' }), v2);
  deepEqual([swap.record?.version, swap.state, swap.why], ['v1', 'using', 'v2 到日子接上'], '有接着的一版，不催续签');
  equal(of(contract('SYN-CC1', 'v1', 'SYN-AC1', { effectiveEndsAt: '2026-03-20T00:00:00Z' })).state, 'ending');
  const both = of(contract('SYN-CC1', 'v1', 'SYN-AC1'), contract('SYN-CC1', 'v2', 'SYN-AC1', { effectiveStartsAt: '2026-02-01T00:00:00Z' }));
  deepEqual([both.state, both.record?.version], ['clash', 'v2']);
  equal(of(contract('SYN-CC1', 'v1', 'SYN-AC1', { retiredAt: '2026-02-01T00:00:00Z' })).state, 'gone');
  const twins = cover({ contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1'), contract('SYN-CC2', 'v1', 'SYN-AC1'), contract('SYN-CC3', 'v1', 'SYN-AC1', { scope: 'SYN-SCOPE-2' })] });
  deepEqual(['SYN-CC1', 'SYN-CC2', 'SYN-CC3'].map((id) => lineOf(twins, id).state), ['twin', 'twin', 'using'], '同一账户、同一范围才撞');
  const waiting = cover({}, [], [pending('SYN-CC1', 'v2', 'SYN-AC1', { status: 'APPROVED' })]);
  deepEqual([lineOf(waiting).state, contractWaiting(lineOf(waiting))], ['using', '新的一版待发布']);
  equal(contractPill(lineOf(cover({ contracts: [] }, [], [pending('SYN-CC9', 'v1', 'SYN-AC1')]), 'SYN-CC9')).label, '待审批');
  const unread = cover({ contracts: [] }, [], [pending('SYN-CC9', 'v1', null)]);
  deepEqual([unread.contracts.size, unread.loose.length], [0, 1], '正文没读出来，说不出是哪个账户的');
});

test('客户那一行说到哪了；认不出账户的合同另归一处，结束了的合同也不丢', () => {
  const c = cover({ contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1'), contract('SYN-CC8', 'v1', 'SYN-NONE')] });
  const note = (id: string) => customerNote(c.customers.find((x) => x.id === id)!);
  deepEqual([note('SYN-P1'), note('SYN-P2'), note('SYN-P3'), note('')], ['1 个账户，1 份合同', '1 个账户，还差一步', '还没开客户账户', '1 份']);
  equal(c.customers[c.customers.length - 1].id, '', '认不出账户的摆最后');
  deepEqual(customerTasks(c).map((t) => t.text), ['1 家没开账户', '1 个账户没有在用的合同']);
  const past = cover({ contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1', { effectiveEndsAt: '2026-01-01T00:00:00Z' })] });
  const lines = (ended: boolean) => shownCustomers(past, { phrase: '', task: '', ended }).flatMap((s) => s.accounts.flatMap((a) => a.contracts.map((l) => l.key)));
  deepEqual([lines(false), lines(true)], [[], ['SYN-CC1']]);
});

test('检索与待办：搜到账户时底下的都列，搜到合同时只列那一份；排成的层级位次对得上', () => {
  const c = cover({ contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1'), contract('SYN-CC2', 'v1', 'SYN-AC1', { scope: 'SYN-SCOPE-2' })] });
  const keys = (phrase: string, task: Parameters<typeof shownCustomers>[1]['task'] = '') => customerRows(shownCustomers(c, { phrase, task, ended: false }, new Map([['SYN-SCOPE-2', '浦东空运']])), new Set()).map((r) => r.key);
  deepEqual(keys('SYN-AC1'), ['customer:SYN-P1', 'account:SYN-AC1', 'contract:SYN-CC1', 'contract:SYN-CC2', 'basis:SYN-AC1']);
  deepEqual(keys('浦东'), ['customer:SYN-P1', 'account:SYN-AC1', 'contract:SYN-CC2'], '范围的名字也搜得到');
  deepEqual(keys('', 'account'), ['customer:SYN-P3']);
  deepEqual(keys('', 'contract'), ['customer:SYN-P2', 'account:SYN-AC2']);
  const shown = shownCustomers(c, { phrase: '', task: '', ended: false });
  const rows = customerRows(shown, new Set());
  const at = rows.find((r) => r.key === 'basis:SYN-AC1')!;
  deepEqual([at.level, at.position, at.siblings, at.last], [2, 3, 3, true]);
  deepEqual(customerFolds(shown), { customers: ['customer:SYN-P1', 'customer:SYN-P2'], accounts: ['account:SYN-AC1'] });
  ok(!customerRows(shown, new Set(['account:SYN-AC1'])).some((r) => r.level === 2));
});

test('停用的账户：它的合同快到期也不算要办的，筛着要办的时候也不列出来', () => {
  const c = cover({ accounts: [account('SYN-AC1', 'SYN-P1', { status: 'DEACTIVATED' }), account('SYN-AC2', 'SYN-P2')], contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1', { effectiveEndsAt: '2026-03-10T00:00:00Z' }), contract('SYN-CC2', 'v1', 'SYN-AC2', { effectiveEndsAt: '2026-03-10T00:00:00Z' })] });
  equal(lineOf(c).state, 'ending');
  equal(customerTasks(c).find((t) => t.task === 'ending')?.text, '1 份合同 30 天内到期');
  const listed = (task: 'ending' | '') => shownCustomers(c, { phrase: '', task, ended: true }).flatMap((s) => s.accounts.map((a) => a.node.key));
  deepEqual([listed('ending'), listed('')], [['SYN-AC2'], ['SYN-AC2', 'SYN-AC1']]);
});

test('合同写明接单前不做财务控制：整份写不做，或各项费用都写明不做；没有绑定、只有一部分写不做的不算', () => {
  const bound = (...each: object[]) => ({ record: { bindings: each } as unknown as CustomerContractRecord });
  const required = { control: { requirement: 'REQUIRED' } as never };
  ok(waivesControl({ control: { requirement: 'NOT_APPLICABLE' } as never }));
  ok(waivesControl({ ...required, ...bound({ inapplicabilityBasis: 'SYN-月结' }) }));
  ok(!waivesControl({ ...required, ...bound({ inapplicabilityBasis: 'SYN-月结' }, { policy: {} }) }));
  ok(!waivesControl({ ...required, ...bound() }));
});

test('合同写明了可用产品时，没列的产品不算差什么；列了的一个都没在用才算接不了', () => {
  const outside = result({ resolution: 'NO_APPLICABLE_BASIS', reason: 'CONTRACT_EXCLUDES_SERVICE_PRODUCT', missing: ['CUSTOMER_CONTRACT'], awaitingContract: ['ACCEPTANCE_RULE_PACKAGE'] });
  const some = cover({}, [check('SYN-AC1', { ...result(), serviceProduct: 'SYN-A' }, { ...outside, serviceProduct: 'SYN-B' }, { ...outside, serviceProduct: 'SYN-C' })]);
  deepEqual(stateOf(some), ['ready', '1 个产品']);
  deepEqual(some.accounts.get('SYN-AC1')!.unlisted, ['SYN-B', 'SYN-C']);
  equal(some.accounts.get('SYN-AC1')!.groups.length, 1);
  const none = cover({}, [check('SYN-AC1', { ...outside, serviceProduct: 'SYN-B' })]);
  deepEqual(stateOf(none), ['gap', '合同列的产品都没在用']);
  equal(foundOf(outside, ['CUSTOMER_CONTRACT'], 'CUSTOMER_CONTRACT').state, 'unlisted', '合同有，只是没列这个产品，不说缺合同');
  equal(gapText(checkGroups(check('x', outside))[0]), '合同里没有');
});

test('两份合同各管各的产品，不说撞上；有一份不限、或有相同的产品，照样说选不出', () => {
  const two = (one?: string[], other?: string[]) => {
    const shown = cover({ contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1', { serviceProductIds: one }), contract('SYN-CC2', 'v1', 'SYN-AC1', { serviceProductIds: other })] });
    return [lineOf(shown).state, lineOf(shown, 'SYN-CC2').state];
  };
  deepEqual(two(['SYN-A'], ['SYN-B']), ['using', 'using']);
  deepEqual(two(['SYN-A'], undefined), ['twin', 'twin']);
  deepEqual(two(['SYN-A', 'SYN-B'], ['SYN-B']), ['twin', 'twin']);
});

test('别的依据同时冲突，合同没列的产品照样不算这一户差什么；接单依据没要服务产品时说清是这个缘故', () => {
  const both = result({ resolution: 'APPLICABILITY_CONFLICT', reason: 'CONTRACT_EXCLUDES_SERVICE_PRODUCT', missing: ['CUSTOMER_CONTRACT'], conflicting: ['AUTHORIZATION_RULE'] });
  const shown = cover({}, [check('SYN-AC1', { ...result(), serviceProduct: 'SYN-A' }, { ...both, serviceProduct: 'SYN-B' })]);
  deepEqual(stateOf(shown), ['ready', '1 个产品']);
  deepEqual(shown.accounts.get('SYN-AC1')!.unlisted, ['SYN-B']);
  const blind = cover({}, [check('SYN-AC1', result({ resolution: 'NO_APPLICABLE_BASIS', reason: 'SERVICE_PRODUCT_BASIS_REQUIRED', missing: ['SERVICE_PRODUCT'] }))]);
  deepEqual(stateOf(blind), ['gap', '合同限了产品，接单依据还没要服务产品']);
});
