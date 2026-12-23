// Covers: 「定怎么结」表单打开时填好什么、每一项从哪天到哪天、哪几样算没填对、哪几项要送、旧版哪几条要让位。
import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { BusinessPartyRecord, CustomerAccountRecord, CustomerContractRecord, GroupLegalEntityRecord, PartyRelationshipRecord, ResolutionKeyRecord, SettlementPolicyRecord } from './api';
import { configureDisplayTimeZone } from '../moment';
import { bookOf, type Records } from './party-network';
import { dayEnd, dayStart, finalDay, firstDay } from './agreement-period';
import { addFees, addItem, alsoAmendable, alsoMissing, changedItems, comingCodes, contractSpan, itemWords, newItem, numberOf, occupied, periodOf, problemKeyOf, sameAsContract, settlementPayloadOf, settleProblems, startDraft, yieldsOf, type SettleDraft } from './settle-form';
import { coverOf, type Cover, type SettlementDraft } from './settlement-cover';

const zone = 'Asia/Shanghai';
configureDisplayTimeZone(zone);
const now = Date.parse('2026-03-01T02:30:00Z');
const today = '2026-02-28T16:00:00Z';
const since = '2025-12-31T16:00:00Z';
const until = '2026-12-31T16:00:00Z';
const party = (partyId: string) => ({ partyId, partyName: partyId, effectiveFrom: since, registeredAt: since, status: 'EFFECTIVE', categories: [], serviceCategories: [], contactCount: 1, directory: { commonName: partyId, issues: [], numbers: [], companyIds: [] } }) as unknown as BusinessPartyRecord;
const contract = (objectId: string, version: string, more: Partial<CustomerContractRecord> = {}) =>
  ({ objectId, version, customerAccountId: 'SYN-AC1', scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: since, effectiveEndsAt: until, bindings: [], ...more }) as unknown as CustomerContractRecord;
const policy = (objectId: string, chargeScope: string, more: Partial<SettlementPolicyRecord> = {}) =>
  ({ objectId, version: 'v1', scope: 'SYN-SCOPE', status: 'EFFECTIVE', method: 'TERMS', legalEntity: 'SYN-LE-A', counterparty: 'SYN-P1', contractLabel: 'SYN-CC1/v1', chargeScope, currency: 'CNY', effectiveStartsAt: since, effectiveEndsAt: until, registeredAt: since, ...more }) as SettlementPolicyRecord;
const basis = (needs: { chargeScope: string; currency: string; legalEntity?: string }[]) =>
  [{ customerAccountId: 'SYN-AC1', currentVersion: 1, versions: needs.map(({ chargeScope, currency, legalEntity = 'SYN-LE-A' }, i) => ({ version: i + 1, registeredAt: since, scope: 'SYN-SCOPE', legalEntity, requiredBases: ['SETTLEMENT_POLICY'], settlement: { counterparty: 'SYN-P1', chargeScope, currency } })) }] as unknown as ResolutionKeyRecord[];
const cover = (policies: SettlementPolicyRecord[], more: Partial<Records> = {}, drafts: SettlementDraft[] = []): Cover =>
  coverOf(
    bookOf(
      {
        parties: [party('SYN-LA'), party('SYN-LB'), party('SYN-P1')],
        relations: [{ relationshipId: 'R1', holderId: 'SYN-P1', counterpartyId: 'SYN-LA', role: 'CUSTOMER', status: 'EFFECTIVE', category: 'DIRECT', scope: 'S', basis: 'D', effectiveStartsAt: since, registeredAt: since } as PartyRelationshipRecord],
        entities: [['SYN-LE-A', 'SYN-LA'], ['SYN-LE-B', 'SYN-LB']].map(([legalEntityId, partyId]) => ({ legalEntityId, partyId, partyName: partyId, status: 'EFFECTIVE', effectiveFrom: since }) as GroupLegalEntityRecord),
        accounts: [{ accountId: 'SYN-AC1', customerPartyId: 'SYN-P1', status: 'EFFECTIVE', effectiveFrom: since } as CustomerAccountRecord],
        contracts: [contract('SYN-CC1', 'v1')],
        keys: [],
        agreements: [],
        uses: [],
        contacts: [],
        ...more,
      } as unknown as Records,
      now,
    ),
    policies,
    drafts,
  );
const one = JSON.stringify(['SYN-CC1', 'v1']);
const feeOf = (c: Cover, chargeScope: string, key = one) => c.contracts.get(key)!.fees.find((f) => f.chargeScope === chargeScope)!.key;
const open = (c: Cover, start: Parameters<typeof startDraft>[1]): SettleDraft => {
  const draft = startDraft(c, start, now, zone);
  ok(draft);
  return draft;
};

test('定还没定的：带上缺的几项和收付双方，有效期跟合同，结算方式不替人选', () => {
  const c = cover([], { keys: basis([{ chargeScope: '运费', currency: 'CNY' }]), contracts: [contract('SYN-CC1', 'v1', { bindings: [{ chargeScope: '关税' }] as never })] });
  const draft = open(c, { kind: 'new', contractKey: one });
  deepEqual([draft.legalEntity, draft.counterparty, draft.startsAt, draft.endsAt], ['SYN-LE-A', 'SYN-P1', since, until]);
  deepEqual(draft.items.map((i) => [i.chargeScope, i.currency, i.method]), [['关税', '', ''], ['运费', 'CNY', '']]);
  ok(sameAsContract(draft, c.contracts.get(one)!, now));
  deepEqual(Object.values(settleProblems(c, draft)), ['选预付还是账期', '选币种', '选预付还是账期']);
  const single = open(c, { kind: 'new', contractKey: one, feeKey: feeOf(c, '运费') });
  equal(single.items.length, 1);
  deepEqual(alsoMissing(c, single).map((f) => f.chargeScope), ['关税']);
  equal(addFees(single, alsoMissing(c, single)).items.length, 2);
  equal(addItem(single).items[1].currency, 'CNY');
  // 一项都没说的合同，先给一行空的。
  equal(open(cover([]), { kind: 'new', contractKey: one }).items.length, 1);
  equal(startDraft(c, { kind: 'new', contractKey: 'SYN-NONE' }, now, zone), null);
});

test('合同还没开始的从此刻起，不然要等到那天才发布得了；合同已经结束的那天以后不能再起', () => {
  const later = cover([], { contracts: [contract('SYN-CC1', 'v1', { status: 'PUBLISHED', effectiveStartsAt: '2026-05-31T16:00:00Z' })] });
  const draft = open(later, { kind: 'new', contractKey: one });
  equal(draft.startsAt, '2026-03-01T02:30:00Z');
  ok(sameAsContract(draft, later.contracts.get(one)!, now + 60000));
  const c = cover([]);
  equal(settleProblems(c, { ...open(c, { kind: 'new', contractKey: one }), startsAt: until, endsAt: '' }).startsAt, '合同只到 2026-12-31（含）');
  deepEqual(contractSpan(cover([], { contracts: [contract('SYN-CC1', 'v1', { effectiveEndsAt: undefined })] }).contracts.get(one)!, now), { startsAt: since, endsAt: '' });
});

test('照上一版带过来沿用原编号出新版；照别的合同定另取编号', () => {
  const contracts = [contract('SYN-CC1', 'v1', { selectionEndsAt: '2026-01-31T16:00:00Z', successorVersion: 'v2' }), contract('SYN-CC1', 'v2', { effectiveStartsAt: '2026-01-31T16:00:00Z' })];
  const c = cover([policy('SYN-ST1', '运费', { method: 'PREPAID' })], { contracts });
  const two = JSON.stringify(['SYN-CC1', 'v2']);
  const draft = open(c, { kind: 'new', contractKey: two });
  deepEqual([draft.items[0].method, draft.items[0].from?.record.objectId], ['PREPAID', 'SYN-ST1']);
  deepEqual(yieldsOf(c, draft, draft.items[0]), []);
  const payload = settlementPayloadOf(c.contracts.get(two)!, draft, draft.items[0], 'SYN-ST1', 'v2');
  deepEqual(payload.settlementPolicy?.contract, { objectId: 'SYN-CC1', version: 'v2' });
  deepEqual([payload.references?.CUSTOMER_CONTRACT, payload.scope, payload.effectiveStartsAt, payload.settlementPolicy?.effectiveStartsAt], ['SYN-CC1', 'SYN-SCOPE', '2026-01-31T16:00:00Z', '2026-01-31T16:00:00Z']);
  const copied = open(c, { kind: 'new', contractKey: two, terms: [...c.contracts.get(one)!.fees.map((f) => f.term!)] });
  deepEqual([copied.items[0].method, copied.items[0].from], ['PREPAID', undefined]);
});

test('改结法从今天零点起、到期日照旧；没动的不送；要写明凭什么改', () => {
  const c = cover([policy('SYN-ST1', '运费'), policy('SYN-ST2', '关税'), policy('SYN-ST3', '附加费', { legalEntity: 'SYN-LE-B' })]);
  const draft = open(c, { kind: 'amend', feeKeys: [feeOf(c, '运费')] });
  deepEqual([draft.mode, draft.startsAt, draft.endsAt], ['amend', today, null]);
  deepEqual(settleProblems(c, draft), { items: '还没有改动' });
  deepEqual(alsoAmendable(c, draft).map((f) => f.chargeScope), ['关税']);
  const both = addFees(draft, alsoAmendable(c, draft));
  const changed = { ...both, items: both.items.map((i) => (i.chargeScope === '运费' ? { ...i, method: 'PREPAID' } : i)) };
  deepEqual(changedItems(changed).map((i) => i.chargeScope), ['运费']);
  deepEqual([settleProblems(c, changed, { closes: true }), settleProblems(c, changed)], [{ reference: '写明凭什么改' }, {}]);
  const [item] = changed.items;
  deepEqual(periodOf(changed, item), { startsAt: today, endsAt: until });
  deepEqual(yieldsOf(c, changed, item).map((t) => t.record.version), ['v1']);
  deepEqual(itemWords(c, changed, item, now), { title: '运费 预付 CNY', period: '2026-03-01 起，到 2026-12-31（含）', before: '原来是账期', olds: 'v1', later: '' });
  // 旧版比选的日子开始得还晚，就从它自己的起点算，整版换掉。
  equal(periodOf({ ...changed, startsAt: '2025-01-01T00:00:00Z' }, item).startsAt, since);
  equal(settleProblems(c, { ...changed, reference: 'SYN-DOC', endsAt: '2026-06-30T16:00:00Z' }).endsAt, '现在这一条到 2026-12-31（含），新的不能比它早到期');
  equal(itemWords(c, { ...changed, startsAt: '2026-04-30T16:00:00Z' }, item, now).later, '要到 2026-05-01 才能发布');
});

test('续期：没到期的从今天换新版到合同为止；已经到期的从到期那一刻接上，不用让位', () => {
  const soon = '2026-03-10T16:00:00Z';
  const c = cover([policy('SYN-ST1', '运费', { effectiveEndsAt: soon }), policy('SYN-ST2', '关税', { effectiveEndsAt: '2026-01-31T16:00:00Z' })]);
  const draft = open(c, { kind: 'renew', feeKeys: [feeOf(c, '运费')] });
  deepEqual([draft.startsAt, draft.endsAt, changedItems(draft).length], [today, until, 1]);
  equal(yieldsOf(c, draft, draft.items[0]).length, 1);
  const over = open(c, { kind: 'renew', feeKeys: [feeOf(c, '关税')] });
  deepEqual([over.startsAt, over.endsAt], ['2026-01-31T16:00:00Z', until]);
  deepEqual([yieldsOf(c, over, over.items[0]), settleProblems(c, over)], [[], {}]);
  // 一起续：各从各能接上的那一刻起。
  const both = open(c, { kind: 'renew', feeKeys: [feeOf(c, '运费'), feeOf(c, '关税')] });
  deepEqual(both.items.map((i) => periodOf(both, i).startsAt), [today, today]);
  deepEqual(both.items.map((i) => periodOf({ ...both, startsAt: '2026-01-01T00:00:00Z' }, i).startsAt), ['2026-01-01T00:00:00Z', '2026-01-31T16:00:00Z']);
});

test('定过的那一项不在「新定」里重来，同一张表单里也不许填两遍', () => {
  const c = cover([policy('SYN-ST1', '运费')], {}, [{ objectId: 'SYN-ST9', version: 'v1', status: 'PENDING_APPROVAL', startsAt: since, digests: { content: 'SYN-D', shell: 'SYN-S' }, body: { method: 'TERMS', legalEntity: 'SYN-LE-A', counterparty: 'SYN-P1', contract: 'SYN-CC1/v1', chargeScope: '关税', currency: 'CNY' } }]);
  const base = open(c, { kind: 'new', contractKey: one });
  const fill = (...cells: [string, string, string?][]) => ({ ...base, items: cells.map(([chargeScope, currency, code = '']) => newItem({ chargeScope, currency, code, method: 'TERMS' })) });
  const taken = fill(['运费', 'CNY']);
  equal(occupied(c, taken, taken.items[0])?.state, 'using');
  equal(settleProblems(c, taken)[taken.items[0].id + '.chargeScope'], '这一项已经定过');
  const pending = fill(['关税', 'CNY']);
  equal(occupied(c, pending, pending.items[0])?.state, 'pending');
  deepEqual(settleProblems(c, fill(['运费', 'USD'])), {});
  const twice = fill(['附加费', 'CNY', 'SYN-X'], [' 附加费 ', 'CNY', 'SYN-X']);
  deepEqual(settleProblems(c, twice, { needsCode: true }), { [twice.items[1].id + '.chargeScope']: '和上面一行是同一项', [twice.items[1].id + '.code']: '和上面一行的编号一样' });
  const uncoded = fill(['附加费', 'CNY']);
  deepEqual(settleProblems(c, uncoded, { needsCode: true }), { [uncoded.items[0].id + '.code']: '填一个编号' });
  // 改没批准的那一份：编号、版本号照它的，不算撞上自己。
  const revise = open(c, { kind: 'revise', feeKey: feeOf(c, '关税') });
  deepEqual([revise.mode, revise.items[0].draft?.objectId, settleProblems(c, revise, { needsCode: true })], ['new', 'SYN-ST9', {}]);
});

test('同事批过的那一份拿来发布：照稿上的内容，在用的旧版跟着让位', () => {
  const c = cover([policy('SYN-ST1', '运费')], {}, [{ objectId: 'SYN-ST1', version: 'v2', status: 'APPROVED', startsAt: today, endsAt: until, digests: { content: 'SYN-D', shell: 'SYN-S' }, body: { method: 'PREPAID', legalEntity: 'SYN-LE-A', counterparty: 'SYN-P1', contract: 'SYN-CC1/v1', chargeScope: '运费', currency: 'CNY' } }]);
  const draft = open(c, { kind: 'publish', feeKey: feeOf(c, '运费') });
  const [item] = draft.items;
  deepEqual([draft.mode, item.method, periodOf(draft, item)], ['amend', 'PREPAID', { startsAt: today, endsAt: until }]);
  deepEqual(yieldsOf(c, draft, item).map((t) => t.record.version), ['v1']);
  deepEqual([itemWords(c, draft, item, now).before, itemWords(c, draft, item, now).olds], ['原来是账期', 'v1']);
});

test('按天填：从那天零点到那天过完；没动过的精确时刻原样留着', () => {
  deepEqual([dayStart('2026-03-01', zone), dayEnd('2026-12-31', zone), dayStart('', zone), dayEnd('', zone)], [today, until, '', '']);
  deepEqual([firstDay(today, zone), finalDay(until, zone), finalDay('', zone)], ['2026-03-01', '2026-12-31', '']);
});

test('编号预告接着规则往下排；服务端点名的格归到表单上的那一格', () => {
  const items = [newItem(), newItem({ code: 'SYN-OWN' }), newItem()];
  const codes = comingCodes(items, { prefix: 'ST', width: 6, next: 'ST-000007' } as never);
  deepEqual(items.map((i) => codes.get(i.id)), ['ST-000007', 'SYN-OWN', 'ST-000008']);
  equal(comingCodes(items, null).get(items[0].id), undefined);
  // 上一回取到的号接着用，后面的预告不跳号；上一回是自己填的、这一回清掉了，就重新排。
  const tried = (item: (typeof items)[number], objectId: string) => (i: (typeof items)[number]) => (i.id === items[0].id ? { item, objectId } : undefined);
  const rule = { prefix: 'ST', width: 6, next: 'ST-000008' } as never;
  deepEqual(items.map((i) => comingCodes(items, rule, tried(items[0], 'ST-000007')).get(i.id)), ['ST-000007', 'SYN-OWN', 'ST-000008']);
  deepEqual([numberOf(items[0], { item: items[1], objectId: 'SYN-OWN' }), numberOf(items[0]), numberOf(items[1])], ['', '', 'SYN-OWN']);
  const [item] = items;
  deepEqual(
    ['settlementPolicy.currency', 'objectId', 'settlementPolicy.contract.version', 'settlementPolicy.effectiveEndsAt', 'settlementPolicy.legalEntity', 'nowhere'].map((p) => problemKeyOf(item, p)),
    [item.id + '.currency', item.id + '.code', 'contract', 'endsAt', 'legalEntity', item.id + '.chargeScope'],
  );
});
