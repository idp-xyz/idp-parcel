// Covers: 结算政策「按客户」的归法——每份合同每项费用找得到哪一条、缺的说得出为什么、撞的认得出、以前定过如今不用再定的不催。
import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { BusinessPartyRecord, CustomerAccountRecord, CustomerContractRecord, GroupLegalEntityRecord, PartyRelationshipRecord, ResolutionKeyRecord, SettlementPolicyRecord } from './api';
import { bookOf, type Records } from './party-network';
import {
  companiesFor,
  contractOfLabel,
  contractWords,
  copyVerdict,
  coverOf,
  coverRows,
  coverTasks,
  customerNote,
  feePill,
  foldKeys,
  lacksTerms,
  settlementDraftOf,
  shownCustomers,
  waitingWords,
  type Cover,
  type CoverContract,
  type SettlementDraft,
} from './settlement-cover';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const party = (partyId: string, more: Partial<BusinessPartyRecord> = {}) =>
  ({ partyId, partyName: partyId + ' 合成单位', effectiveFrom: since, registeredAt: since, status: 'EFFECTIVE', categories: [], serviceCategories: [], contactCount: 1, directory: { commonName: partyId, issues: [], numbers: [], companyIds: [] }, ...more }) as unknown as BusinessPartyRecord;
const entity = (legalEntityId: string, partyId: string) => ({ legalEntityId, partyId, partyName: partyId + ' 合成单位', status: 'EFFECTIVE', effectiveFrom: since }) as GroupLegalEntityRecord;
const relation = (relationshipId: string, holderId: string, counterpartyId: string, role = 'CUSTOMER') =>
  ({ relationshipId, holderId, counterpartyId, role, status: 'EFFECTIVE', category: 'DIRECT', scope: 'SYN-SCOPE', basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since }) as PartyRelationshipRecord;
const account = (accountId: string, customerPartyId: string) => ({ accountId, customerPartyId, status: 'EFFECTIVE', effectiveFrom: since }) as CustomerAccountRecord;
const contract = (objectId: string, version: string, customerAccountId: string, more: Partial<CustomerContractRecord> = {}) =>
  ({ objectId, version, customerAccountId, scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: since, bindings: [], ...more }) as unknown as CustomerContractRecord;
const policy = (objectId: string, contractLabel: string, chargeScope: string, more: Partial<SettlementPolicyRecord> = {}) =>
  ({ objectId, version: 'v1', scope: 'SYN-SCOPE', status: 'EFFECTIVE', method: 'TERMS', legalEntity: 'SYN-LE-A', counterparty: 'SYN-P1', contractLabel, chargeScope, currency: 'CNY', effectiveStartsAt: since, registeredAt: since, ...more }) as SettlementPolicyRecord;
const basis = (customerAccountId: string, needs: { chargeScope: string; currency: string; legalEntity?: string; scope?: string }[]) =>
  ({ customerAccountId, currentVersion: 1, versions: needs.map(({ chargeScope, currency, legalEntity = 'SYN-LE-A', scope = 'SYN-SCOPE' }, i) => ({ version: i + 1, registeredAt: since, scope, legalEntity, requiredBases: ['SETTLEMENT_POLICY'], settlement: { counterparty: 'SYN-P1', chargeScope, currency } })) }) as unknown as ResolutionKeyRecord;
const draft = (objectId: string, contractLabel: string, chargeScope: string, more: Partial<SettlementDraft> = {}): SettlementDraft => ({ objectId, version: 'v1', status: 'PENDING_APPROVAL', startsAt: since, digests: { content: 'SYN-D', shell: 'SYN-S' }, body: { method: 'TERMS', legalEntity: 'SYN-LE-A', counterparty: 'SYN-P1', contract: contractLabel, chargeScope, currency: 'CNY' }, ...more });

const records = (more: Partial<Records> = {}): Records =>
  ({
    parties: [party('SYN-LA'), party('SYN-LB'), party('SYN-P1'), party('SYN-P2'), party('SYN-P3'), party('SYN-S1')],
    relations: [relation('R1', 'SYN-P1', 'SYN-LA'), relation('R2', 'SYN-P2', 'SYN-LB'), relation('R3', 'SYN-P3', 'SYN-LA', 'RESELLER'), relation('R4', 'SYN-S1', 'SYN-LA', 'SUPPLIER')],
    entities: [entity('SYN-LE-A', 'SYN-LA'), entity('SYN-LE-B', 'SYN-LB')],
    accounts: [account('SYN-AC1', 'SYN-P1'), account('SYN-AC2', 'SYN-P2')],
    contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1')],
    keys: [],
    agreements: [],
    uses: [],
    contacts: [],
    ...more,
  }) as unknown as Records;
const cover = (policies: SettlementPolicyRecord[], more: Partial<Records> = {}, drafts: SettlementDraft[] = []): Cover => coverOf(bookOf(records(more), now), policies, drafts);
const only = (c: Cover): CoverContract => {
  const live = [...c.contracts.values()].filter((x) => x.stage !== 'past');
  equal(live.length, 1);
  return live[0];
};
const said = (c: CoverContract) => c.fees.map((f) => [f.chargeScope, f.currency, f.state, f.why]);
const all = { phrase: '', task: '' as const, ended: false };

test('合同标签按册上的合同认，编号里自己带着分隔符也认得准', () => {
  const known = new Map([
    [JSON.stringify(['SYN/CC', 'v1']), 'a'],
    [JSON.stringify(['SYN', 'CC/v1']), 'b'],
    [JSON.stringify(['SYN-CC1', 'v1']), 'c'],
  ]);
  equal(contractOfLabel(known, 'SYN-CC1/v1'), 'c');
  ok(['a', 'b'].includes(contractOfLabel(known, 'SYN/CC/v1')!));
  equal(contractOfLabel(known, 'SYN-CC2/v1'), undefined);
  equal(contractOfLabel(known, ''), undefined);
});

test('定过的是在用，接单依据要的没定就点名；一项都没有的合同也算没定', () => {
  const one = only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费')], { keys: [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'CNY' }])] }));
  deepEqual(said(one), [['运费', 'CNY', 'using', '']]);
  ok(one.fees[0].needed);
  equal(contractWords(one), '1 项费用都定了');
  const two = only(cover([], { keys: [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'CNY' }])] }));
  deepEqual(said(two), [['运费', 'CNY', 'missing', '接单依据要找它，还没定']]);
  equal(contractWords(two), '1 项费用，1 项没定');
  const none = only(cover([]));
  deepEqual(none.fees, []);
  ok(lacksTerms(none));
  equal(contractWords(none), '还没定怎么结');
});

test('接单依据要的币种和定的不一样，说得出差在哪；换了范围的依据找的不是这份合同', () => {
  const usd = [policy('SYN-ST1', 'SYN-CC1/v1', '运费', { currency: 'USD' })];
  deepEqual(said(only(cover(usd, { keys: [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'CNY' }])] }))), [
    ['运费', 'CNY', 'missing', '现在定的是 USD，接单依据要 CNY'],
    ['运费', 'USD', 'using', ''],
  ]);
  deepEqual(said(only(cover(usd, { keys: [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'CNY', scope: 'SYN-OTHER' }])] }))), [['运费', 'USD', 'using', '']]);
  const other = only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费', { legalEntity: 'SYN-LE-B' })], { keys: [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'CNY' }])] }));
  equal(other.fees.find((f) => f.state === 'missing')?.why, '现在定的是 SYN-LB，接单依据要 SYN-LA');
});

test('两条同时有效认得出；读面不带状态时看不出旧版收没收尾，不报', () => {
  const pair = [policy('SYN-ST1', 'SYN-CC1/v1', '运费'), policy('SYN-ST1', 'SYN-CC1/v1', '运费', { version: 'v2', method: 'PREPAID', effectiveStartsAt: '2025-06-01T00:00:00Z' })];
  const clash = only(cover(pair)).fees[0];
  equal(clash.state, 'clash');
  equal(clash.why, 'v1 和 v2 同时有效，接单会停下来');
  equal(clash.term?.record.version, 'v2');
  const two = only(cover([pair[0], policy('SYN-ST2', 'SYN-CC1/v1', '运费')])).fees[0];
  equal(two.state, 'clash');
  equal(two.why, `和 ${two.term?.record.objectId === 'SYN-ST1' ? 'SYN-ST2' : 'SYN-ST1'} 重了，接单会停下来`);
  const old = only(cover(pair.map((p) => ({ ...p, status: undefined, scope: undefined }))));
  equal(old.fees[0].state, 'using');
  equal(old.fees[0].term?.record.version, 'v2');
  // 旧版截在新版开始那天，就只剩新版一条。
  const cut = only(cover([{ ...pair[0], selectionEndsAt: '2025-06-01T00:00:00Z', successorVersion: 'v2' }, pair[1]]));
  deepEqual([cut.fees[0].state, cut.fees[0].term?.record.version, cut.fees[0].terms.length], ['using', 'v2', 2]);
  const retired = only(cover([{ ...pair[0], status: 'RETIRED', retiredAt: '2025-07-01T00:00:00Z' }]));
  equal(retired.fees[0].state, 'over');
});

test('快到期只提醒合同还没到期的；过了期的说到哪天为止', () => {
  const ends = '2026-03-15T16:00:00Z';
  equal(only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费', { effectiveEndsAt: ends })])).fees[0].state, 'ending');
  equal(only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费', { effectiveEndsAt: ends })], { contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1', { effectiveEndsAt: ends })] })).fees[0].state, 'using');
  const over = only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费', { effectiveEndsAt: '2026-02-01T00:00:00Z' })])).fees[0];
  equal(over.state, 'over');
  ok(/^只定到 /.test(over.why), over.why);
  equal(feePill(over).label, '已到期');
});

test('审批稿补上缺口；已经在用的那一项，稿不改它的状态', () => {
  const keys = [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'CNY' }])];
  const c = cover([], { keys }, [draft('SYN-ST9', 'SYN-CC1/v1', '运费')]);
  equal(only(c).fees[0].state, 'pending');
  equal(feePill(only(c).fees[0]).label, '待审批');
  equal(feePill(only(cover([], { keys }, [draft('SYN-ST9', 'SYN-CC1/v1', '运费', { status: 'APPROVED' })])).fees[0]).label, '待发布');
  deepEqual(coverTasks(c).map((t) => t.task), ['pending']);
  deepEqual([contractWords(only(c)), customerNote(c.customers[0])], ['1 项费用，1 项还没发布', '1 份合同，1 项还没发布']);
  // 批过的：到了开始那天才算「待发布」，没到的只写明哪天能发布。
  const approved = (startsAt: string) => cover([], { keys }, [draft('SYN-ST9', 'SYN-CC1/v1', '运费', { status: 'APPROVED', startsAt })]);
  deepEqual(coverTasks(approved('2026-01-01T00:00:00Z')).map((t) => t.task), ['ready']);
  const waiting = approved('2026-05-31T16:00:00Z');
  deepEqual([coverTasks(waiting), only(waiting).fees[0].why], [[], '2026-05-31 才能发布']);
  const both = only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费')], { keys }, [draft('SYN-ST1', 'SYN-CC1/v1', '运费', { version: 'v2' })])).fees[0];
  equal(both.state, 'using');
  equal(both.draft?.version, 'v2');
  equal(waitingWords(both), '新的一版待审批');
  // 换了编号的审批稿发布出去，会和在用的这条撞上。
  equal(waitingWords(only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费')], {}, [draft('SYN-ST9', 'SYN-CC1/v1', '运费')])).fees[0]), 'SYN-ST9 v1 待审批，发布了会和这条撞上');
  const loose = cover([], {}, [draft('SYN-ST9', '', '', { body: undefined })]);
  equal(loose.loose.length, 1);
});

test('同一项有两份审批稿：离发布近的摆前面，另一份点名，不丢', () => {
  const pair = [draft('SYN-ST9', 'SYN-CC1/v1', '运费'), draft('SYN-ST10', 'SYN-CC1/v1', '运费', { status: 'APPROVED' })];
  for (const drafts of [pair, [...pair].reverse()]) {
    const [fee, ...more] = only(cover([], {}, drafts)).fees;
    deepEqual([more.length, fee.draft?.objectId, fee.rivals.map((d) => d.objectId), feePill(fee).label, fee.why], [0, 'SYN-ST10', ['SYN-ST9'], '待发布', 'SYN-ST9 v1 也在审批，只能发布一份']);
  }
  const using = only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费')], {}, [draft('SYN-ST1', 'SYN-CC1/v1', '运费', { version: 'v2' }), pair[0]])).fees[0];
  equal(waitingWords(using), '新的一版待审批；SYN-ST9 v1 也在审批，只能发布一份');
});

test('合同出了新版：上一版定的带得过来；新版上已经定过的就不催', () => {
  const contracts = [
    contract('SYN-CC1', 'v1', 'SYN-AC1', { selectionEndsAt: '2026-02-01T00:00:00Z', successorVersion: 'v2' }),
    contract('SYN-CC1', 'v2', 'SYN-AC1', { effectiveStartsAt: '2026-02-01T00:00:00Z' }),
  ];
  const before = [policy('SYN-ST1', 'SYN-CC1/v1', '运费'), policy('SYN-ST2', 'SYN-CC1/v1', '关税', { method: 'PREPAID' })];
  const fresh = only(cover(before, { contracts }));
  equal(fresh.version, 'v2');
  deepEqual(said(fresh), [
    ['关税', 'CNY', 'missing', '合同上一版是预付'],
    ['运费', 'CNY', 'missing', '合同上一版是账期'],
  ]);
  equal(fresh.fees[1].carry?.record.objectId, 'SYN-ST1');
  const half = only(cover([...before, policy('SYN-ST3', 'SYN-CC1/v2', '运费', { currency: 'USD' })], { contracts }));
  deepEqual(said(half).map((f) => [f[0], f[1], f[2]]), [['关税', 'CNY', 'missing'], ['运费', 'USD', 'using']]);
  // 接单依据写明了要什么，上一版那个币种不再提；对得上的，缺口上带着上一版。
  const keyed = only(cover(before, { contracts, keys: [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'EUR' }])] }));
  deepEqual(said(keyed).map((f) => [f[0], f[1], f[2]]), [['关税', 'CNY', 'missing'], ['运费', 'EUR', 'missing']]);
  equal(keyed.fees[1].carry, undefined);
  const matched = only(cover(before, { contracts, keys: [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'CNY' }])] })).fees[1];
  ok(matched.needed && matched.carry?.record.objectId === 'SYN-ST1');
});

test('合同上写着的费用没定要催；以前定过、换成别的币种以后不再催', () => {
  const contracts = [contract('SYN-CC1', 'v1', 'SYN-AC1', { bindings: [{ chargeScope: '运费' }, { chargeScope: '附加费' }] as never })];
  const c = only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费', { effectiveEndsAt: '2026-01-01T00:00:00Z' }), policy('SYN-ST2', 'SYN-CC1/v1', '运费', { currency: 'USD', effectiveStartsAt: '2026-01-01T00:00:00Z' })], { contracts }));
  deepEqual(said(c), [
    ['附加费', '', 'missing', '合同上有这项费用，还没定'],
    ['运费', 'CNY', 'gone', ''],
    ['运费', 'USD', 'using', ''],
  ]);
  const shown = shownCustomers(cover([], { contracts }), all);
  equal(shown[0].contracts[0].fees.length, 2);
  equal(contractWords(c), '2 项费用，1 项没定');
});

test('合同还没开始，按它开始那天看找不找得到', () => {
  const contracts = [contract('SYN-CC1', 'v1', 'SYN-AC1', { status: 'PUBLISHED', effectiveStartsAt: '2026-05-01T00:00:00Z' })];
  const c = only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费', { status: 'PUBLISHED', effectiveStartsAt: '2026-05-01T00:00:00Z' })], { contracts }));
  equal(c.stage, 'later');
  equal(c.fees[0].state, 'using');
  const late = only(cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费', { status: 'PUBLISHED', effectiveStartsAt: '2026-05-09T00:00:00Z' })], { contracts }));
  equal(late.fees[0].state, 'later');
});

test('客户只列向我们买的：没账户、没合同的说得出先办哪一步；政策对不上册上合同的也不丢', () => {
  const c = cover([policy('SYN-ST7', 'SYN-GONE/v3', '运费', { counterparty: 'SYN-P2' })]);
  deepEqual(c.customers.map((x) => [x.id, x.step]), [['SYN-P1', ''], ['SYN-P2', ''], ['SYN-P3', 'account']]);
  const stray = c.customers[1].contracts[0];
  deepEqual([stray.stage, stray.objectId, stray.fees.length], ['unlisted', 'SYN-GONE/v3', 1]);
  equal(cover([]).customers.find((x) => x.id === 'SYN-P2')?.step, 'contract');
  equal(cover([], { accounts: null } as never).customers.find((x) => x.id === 'SYN-P3')?.step, '');
  equal(cover([], { contracts: [contract('SYN-CC1', 'v1', '')] }).customers.some((x) => x.id === '' && x.name === '没写客户账户的合同'), true);
});

test('检索认客户、合同、费用、公司与结算方式；按要办的筛只留那几项', () => {
  const c = cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费'), policy('SYN-ST2', 'SYN-CC1/v1', '关税', { method: 'PREPAID', currency: 'USD' })], { keys: [basis('SYN-AC1', [{ chargeScope: '附加费', currency: 'CNY' }])] });
  const found = (phrase: string, task: '' | 'missing' = '') => shownCustomers(c, { ...all, phrase, task }).map((s) => [s.customer.id, s.contracts.flatMap((x) => x.fees.map((f) => f.chargeScope))]);
  deepEqual(found('SYN-P1 合成'), [['SYN-P1', ['附加费', '关税', '运费']]]);
  deepEqual(found('预付'), [['SYN-P1', ['关税']]]);
  deepEqual(found('syn-cc1 usd'), [['SYN-P1', ['关税']]]);
  deepEqual(found('SYN-ST1'), [['SYN-P1', ['运费']]]);
  deepEqual(found('SYN-P3'), [['SYN-P3', []]]);
  deepEqual(found('没有这个词'), []);
  deepEqual(found('', 'missing'), [['SYN-P1', ['附加费']]]);
  deepEqual(coverTasks(c).map((t) => t.text), ['1 份合同没定全']);
});

test('层级：收着的只剩它自己那一行，竖线跟着还有没有下一份合同画', () => {
  const contracts = [contract('SYN-CC1', 'v1', 'SYN-AC1'), contract('SYN-CC2', 'v1', 'SYN-AC1')];
  const c = cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费'), policy('SYN-ST2', 'SYN-CC2/v1', '运费')], { contracts });
  const shown = shownCustomers(c, all);
  const rows = coverRows(shown, new Set());
  deepEqual(rows.map((r) => [r.kind, r.level, r.open, r.last, r.guides]), [
    ['customer', 0, true, false, []],
    ['contract', 1, true, false, []],
    ['fee', 2, undefined, true, [true]],
    ['contract', 1, true, true, []],
    ['fee', 2, undefined, true, [false]],
    ['customer', 0, undefined, false, []],
    ['customer', 0, undefined, true, []],
  ]);
  const keys = foldKeys(shown);
  deepEqual([keys.customers.length, keys.contracts.length], [1, 2]);
  equal(coverRows(shown, new Set(keys.contracts)).length, 5);
  equal(coverRows(shown, new Set(keys.customers)).length, 3);
});

test('照着定：定过的那几项不动，都定过的不收，结束了的合同不收', () => {
  const contracts = [contract('SYN-CC1', 'v1', 'SYN-AC1'), contract('SYN-CC2', 'v1', 'SYN-AC2'), contract('SYN-CC3', 'v1', 'SYN-AC2', { effectiveEndsAt: '2026-01-01T00:00:00Z' })];
  const c = cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费'), policy('SYN-ST2', 'SYN-CC1/v1', '关税'), policy('SYN-ST3', 'SYN-CC2/v1', '关税', { counterparty: 'SYN-P2' }), policy('SYN-ST4', 'SYN-CC3/v1', '关税', { counterparty: 'SYN-P2' })], { contracts });
  const [one, two, three] = ['SYN-CC1', 'SYN-CC2', 'SYN-CC3'].map((id) => JSON.stringify([id, 'v1']));
  const whole = copyVerdict(c, { contractKey: one }, two);
  deepEqual([whole?.tone, whole?.text, whole?.terms?.map((t) => t.record.objectId)], ['go', '照着定：运费 账期 CNY', ['SYN-ST1']]);
  const duty = c.contracts.get(one)!.fees.find((f) => f.chargeScope === '关税')!.key;
  equal(copyVerdict(c, { contractKey: one, feeKey: duty }, two)?.text, '这份合同的关税已经定过');
  equal(copyVerdict(c, { contractKey: one }, one), null);
  equal(copyVerdict(c, { contractKey: one }, three)?.text, '这份合同已经结束');
  // 那边定过、到期了的，另起一份会成了两条，只能去续。
  const over = cover([policy('SYN-ST1', 'SYN-CC1/v1', '运费'), policy('SYN-ST3', 'SYN-CC2/v1', '运费', { counterparty: 'SYN-P2', effectiveEndsAt: '2026-02-01T00:00:00Z' })], { contracts });
  const verdict = copyVerdict(over, { contractKey: one }, two);
  deepEqual([verdict?.tone, verdict?.text], ['no', '这份合同的运费定过，到期了，用「续期」']);
});

test('由哪家公司结：接单依据写明的最准，其次同合同别的费用，再次合作关系；说不准就不替人选', () => {
  const contracts = [contract('SYN-CC1', 'v1', 'SYN-AC1'), contract('SYN-CC2', 'v1', 'SYN-AC2')];
  const c = cover([], { contracts });
  const at = (x: Cover, id: string) => x.contracts.get(JSON.stringify([id, 'v1']))!;
  equal(companiesFor(c, at(c, 'SYN-CC1')).picked, 'SYN-LE-A');
  equal(companiesFor(c, at(c, 'SYN-CC2')).picked, 'SYN-LE-B');
  const keyed = cover([], { contracts, keys: [basis('SYN-AC1', [{ chargeScope: '运费', currency: 'CNY', legalEntity: 'SYN-LE-B' }])] });
  deepEqual(companiesFor(keyed, at(keyed, 'SYN-CC1')), { choices: ['SYN-LE-B', 'SYN-LE-A'], picked: 'SYN-LE-B' });
  const both = cover([], { contracts, relations: [relation('R1', 'SYN-P1', 'SYN-LA'), relation('R9', 'SYN-P1', 'SYN-LB')] });
  equal(companiesFor(both, at(both, 'SYN-CC1')).picked, '');
});

test('客户那一行说清走到哪一步；合同没定全的数得出几份', () => {
  const note = (id: string, more: Partial<Records> = {}, policies: SettlementPolicyRecord[] = []) => customerNote(cover(policies, more).customers.find((c) => c.id === id)!);
  equal(note('SYN-P3'), '还没开客户账户，开了才能签合同');
  equal(note('SYN-P2'), '有客户账户，没有在用的合同');
  equal(note('SYN-P1'), '1 份合同，1 份没定全');
  equal(note('SYN-P1', {}, [policy('SYN-ST1', 'SYN-CC1/v1', '运费')]), '1 份合同，怎么结都定了');
  equal(note('SYN-P1', { contracts: [contract('SYN-CC1', 'v1', 'SYN-AC1', { status: 'RETIRED', retiredAt: '2026-01-01T00:00:00Z' })] }, [policy('SYN-ST1', 'SYN-CC1/v1', '运费')]), '有客户账户，没有在用的合同');
});

test('审批稿的正文少一格就当没读出来，不拿半份去归', () => {
  const record = { objectId: 'SYN-ST1', version: 'v2', status: 'PENDING_APPROVAL', effectiveStartsAt: since, contentDigest: 'SYN-D', shellDigest: 'SYN-S' } as const;
  const body = { method: 'TERMS', legalEntity: 'SYN-LE-A', counterparty: 'SYN-P1', contract: 'SYN-CC1/v1', chargeScope: '运费', currency: 'CNY' };
  deepEqual(settlementDraftOf(record, { kind: 'SETTLEMENT_POLICY', settlementPolicy: body }).body, body);
  for (const content of [undefined, null, {}, { settlementPolicy: { ...body, currency: undefined } }]) equal(settlementDraftOf(record, content).body, undefined);
  equal(cover([], {}, [settlementDraftOf(record, null)]).loose.length, 1);
});
