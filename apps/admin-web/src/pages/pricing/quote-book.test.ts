// Covers: 「报价发出」一条报价轮到谁办哪一步；客户接受以后还差哪一步，次序照服务端；哪几张售价卡报得出去；按客户怎么列、怎么筛。
import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { BusinessPartyRecord, CustomerAccountRecord, CustomerContractRecord, GroupLegalEntityRecord, PartyRelationshipRecord } from '../party/api';
import { contractDraftIn, type ContractDraft } from '../party/customer-cover';
import { bookOf, type Records } from '../party/party-network';
import type { PublicationDraftRecord } from '../party/publication-draft-api';
import type { PriceCardDraftRow, PriceCardRecord } from './api';
import type { QuotationListItem } from './quotation-api';
import { quoteStandingOf } from './quotation-reading';
import { pastCount, priceWords, quotableCards, quoteBookOf, quoteRows, shownQuotes, type QuoteSources } from './quote-book';

const now = Date.parse('2026-03-10T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const party = (partyId: string, more: Partial<BusinessPartyRecord> = {}) =>
  ({ partyId, partyName: partyId + ' 合成单位', effectiveFrom: since, registeredAt: since, status: 'EFFECTIVE', categories: [], serviceCategories: [], contactCount: 1, directory: { commonName: partyId, issues: [], numbers: [] }, ...more }) as unknown as BusinessPartyRecord;
const relation = (holderId: string, role = 'CUSTOMER') =>
  ({ relationshipId: 'R-' + holderId, holderId, counterpartyId: 'SYN-LA', role, status: 'EFFECTIVE', category: 'DIRECT', scope: 'SYN-SC-1', basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since }) as PartyRelationshipRecord;
const account = (accountId: string, customerPartyId: string, more: Partial<CustomerAccountRecord> = {}) => ({ accountId, customerPartyId, status: 'EFFECTIVE', effectiveFrom: since, ...more }) as CustomerAccountRecord;
const contract = (objectId: string, scopes: string[], more: Partial<CustomerContractRecord> = {}) =>
  ({ objectId, version: 'v1', customerAccountId: 'SYN-AC1', scope: 'SYN-SC-1', status: 'EFFECTIVE', effectiveStartsAt: since, bindings: [], sellPriceArrangement: { sources: scopes.map((pricingScope) => ({ pricingScope })) }, ...more }) as unknown as CustomerContractRecord;
const card = (planId: string, planVersion = 'v1', more: Partial<PriceCardRecord> = {}) =>
  ({ planId, planVersion, direction: 'SELL', purpose: 'CUSTOMER_CHARGE', scope: 'SYN-SC-1', effectiveFrom: since, registeredAt: since, contentDigest: 'd-' + planId + planVersion, ...more }) as PriceCardRecord;
const draft = (id: string, status = 'APPROVED', more: object = {}) =>
  ({ plan: { id, version: 'v1' }, status, sourceFile: { name: '', sha256: '' }, submitter: 'op', submittedAt: since, content: { direction: 'SELL', scope: 'SYN-SC-1', contentDigest: 'd-' + id, ...more } }) as unknown as PriceCardDraftRow;
const quote = (quotationId: string, reading: string, more: Partial<QuotationListItem> = {}) =>
  ({ quotationId, reading, planId: 'SYN-SELL', planVersion: 'v1', counterpartyPartyId: 'SYN-P1', counterpartyName: 'SYN-P1 合成单位', legalEntityName: 'SYN-LA', validFrom: '2026-03-01T00:00:00Z', validUntil: '2026-04-01T00:00:00Z', sentAt: '2026-03-01T00:00:00Z', terms: '', ...more }) as QuotationListItem;
const pendingContract = (scope: string): ContractDraft =>
  contractDraftIn({ kind: 'CUSTOMER_CONTRACT', objectId: 'SYN-CC9', version: 'v1', scope: 'SYN-SC-1', effectiveStartsAt: since, status: 'PENDING_APPROVAL', submittedAt: since, readable: true, content: { customerContract: { contractContent: { customerAccount: 'SYN-AC1' }, sellPriceArrangement: { sources: [{ pricingScope: scope }] } } } } as unknown as PublicationDraftRecord);
const partyBook = (more: Partial<Records> = {}) =>
  bookOf(
    {
      parties: [party('SYN-LA'), party('SYN-P1'), party('SYN-P2'), party('SYN-P3')],
      relations: [relation('SYN-P1'), relation('SYN-P2'), relation('SYN-P3', 'SUPPLIER')],
      entities: [{ legalEntityId: 'SYN-LE', partyId: 'SYN-LA', partyName: 'SYN-LA', status: 'EFFECTIVE', effectiveFrom: since } as GroupLegalEntityRecord],
      accounts: [account('SYN-AC1', 'SYN-P1')],
      contracts: [contract('SYN-CC1', ['SYN-SC-1'])],
      keys: [],
      agreements: [],
      uses: [],
      contacts: [],
      ...more,
    } as unknown as Records,
    now,
  );
const sources = (more: Partial<QuoteSources> = {}): QuoteSources => ({ quotes: [], book: partyBook(), cards: [card('SYN-SELL')], drafts: [], pending: [], ...more });
const lineOf = (item: QuotationListItem, more: Partial<QuoteSources> = {}) => quoteBookOf(sources({ quotes: [item], ...more }), now).lines.get('quote:' + item.quotationId)!;
const accepted = quote('Q1', 'ACCEPTED');
const stepOf = (more: Partial<QuoteSources>, item = accepted) => lineOf(item, more).use?.step;

test('轮到谁：等答复、快到期、要再报；拒绝、作废和过期很久的收起来', () => {
  const of = (reading: string, more: Partial<QuotationListItem> = {}) => {
    const { task, past } = lineOf(quote('Q', reading, more));
    return [task, past];
  };
  deepEqual(of('PENDING'), ['waiting', false]);
  deepEqual(of('PENDING', { validUntil: '2026-03-12T12:00:00Z' }), ['soon', false]);
  deepEqual(of('NOT_YET_VALID'), ['', false]);
  deepEqual(of('EXPIRED', { validUntil: '2026-03-08T00:00:00Z' }), ['again', false]);
  deepEqual(of('EXPIRED', { validUntil: '2026-01-08T00:00:00Z' }), ['', true], '过期一个多月的当没谈成');
  deepEqual(of('REFERENCED_PRICE_WITHDRAWN'), ['again', false]);
  deepEqual(of('REJECTED'), ['', true]);
  deepEqual(of('VOIDED'), ['', true]);
});

test('后来又报过同一张价格表的，旧的不再催；作废的那条不算报过', () => {
  const old = quote('Q1', 'EXPIRED', { validUntil: '2026-03-08T00:00:00Z' });
  const again = (reading: string) => quoteBookOf(sources({ quotes: [old, quote('Q2', reading, { sentAt: '2026-03-09T00:00:00Z' })] }), now).lines.get('quote:Q1')!;
  deepEqual([again('PENDING').task, again('PENDING').past], ['', true]);
  equal(again('VOIDED').task, 'again');
  const both = quoteBookOf(sources({ quotes: [accepted, quote('Q2', 'ACCEPTED', { sentAt: '2026-03-09T00:00:00Z' })] }), now);
  equal(both.lines.get('quote:Q1')!.use?.step, 'replaced');
  equal(both.lines.get('quote:Q2')!.use?.step, 'using');
});

test('客户接受以后还差哪一步，次序照服务端：账户、合同写没写明、价格发布没有、还用不用得上', () => {
  equal(stepOf({}), 'using');
  equal(stepOf({ book: partyBook({ accounts: [] }) }), 'account');
  equal(stepOf({ book: partyBook({ accounts: [account('SYN-AC1', 'SYN-P1', { status: 'DEACTIVATED' })] }) }), 'account', '停用的账户不算');
  equal(stepOf({ book: partyBook({ contracts: [] }) }), 'contract');
  equal(stepOf({ cards: [], drafts: [draft('SYN-SELL')] }), 'publish');
  equal(stepOf({ cards: [], drafts: [draft('SYN-SELL')], book: partyBook({ contracts: [] }) }), 'contract', '合同没写明之前发布了也用不上');
  equal(stepOf({ cards: [card('SYN-SELL', 'v1', { effectiveFrom: '2026-04-01T00:00:00Z' })] }), 'later');
  equal(stepOf({ cards: [card('SYN-SELL', 'v1', { retiredAt: '2026-03-01T00:00:00Z' })] }), 'stopped');
  equal(stepOf({ cards: [card('SYN-SELL'), card('SYN-SELL', 'v2', { effectiveFrom: '2026-02-01T00:00:00Z', registeredAt: '2026-02-01T00:00:00Z' })] }), 'yield');
  equal(stepOf({ cards: [], drafts: [draft('SYN-SELL', 'WITHDRAWN')] }, quote('Q1', 'ACCEPTED', { referencedDraftWithdrawn: true })), 'stopped');
});

test('合同那一步：接在正用着的那份上；签好还没开始、还在审批的不催；限了产品又没有这张价卡管的要加进去', () => {
  const useOf = (contracts: CustomerContractRecord[], more: Partial<QuoteSources> = {}) => lineOf(accepted, { book: partyBook({ contracts }), ...more }).use!;
  const other = useOf([contract('SYN-CC1', ['SYN-SC-9'])]);
  deepEqual([other.step, other.contract?.objectId, other.accountId], ['contract', 'SYN-CC1', 'SYN-AC1']);
  equal(useOf([contract('SYN-CC1', ['SYN-SC-9']), contract('SYN-CC2', ['SYN-SC-8'])]).contract, undefined, '有两份在用，不替人选接哪一份');
  const later = useOf([contract('SYN-CC1', ['SYN-SC-1'], { status: 'PUBLISHED', effectiveStartsAt: '2026-04-01T00:00:00Z' })]);
  equal(later.step, 'later');
  match(later.why, /2026-04-01/);
  equal(useOf([], { pending: [pendingContract('SYN-SC-1')] }).step, 'pending');
  match(useOf([], { pending: [pendingContract('SYN-SC-1')] }).why, /还在等批准$/);
  equal(useOf([], { pending: [pendingContract('SYN-SC-9')] }).step, 'contract');
  const only = (ids: string[]) => ({ cards: [card('SYN-SELL', 'v1', { serviceProducts: ids })] });
  const limited = [contract('SYN-CC1', ['SYN-SC-1'], { serviceProductIds: ['SYN-PRD-1'] })];
  equal(useOf(limited, only(['SYN-PRD-1', 'SYN-PRD-2'])).step, 'using');
  equal(useOf(limited, only([])).step, 'using', '价卡不限产品');
  deepEqual([useOf(limited, only(['SYN-PRD-2'])).step, useOf(limited, only(['SYN-PRD-2'])).contract?.objectId], ['products', 'SYN-CC1']);
});

// 选价按合同上几个范围从前往后问、按整个范围选卡，见 formAcrossSellPriceSources 与 price_card_in_force.go 的 resolutionOf。
test('合同把别的价排在前面的，不说已经按它算；前面那张管不着同样产品、或没有在用的卡时才算用上', () => {
  const ahead = (more: Partial<PriceCardRecord>) => ({ book: partyBook({ contracts: [contract('SYN-CC1', ['SYN-SC-9', 'SYN-SC-1'])] }), cards: [card('SYN-SELL'), card('SYN-FRONT', 'v1', { scope: 'SYN-SC-9', ...more })] });
  const line = lineOf(accepted, ahead({}));
  deepEqual([line.use?.step, line.task, line.past], ['behind', '', false], '谁先谁后可能就是这么谈的，不催');
  match(line.use!.why, /SYN-FRONT v1 排在前面/);
  equal(stepOf(ahead({ serviceProducts: ['SYN-PRD-1'] })), 'using', '前面那张只管一个产品，别的产品还是按这张');
  equal(stepOf(ahead({ retiredAt: '2026-03-01T00:00:00Z' })), 'using');
  equal(stepOf({ ...ahead({}), book: partyBook({ contracts: [contract('SYN-CC1', ['SYN-SC-1', 'SYN-SC-9'])] }) }), 'using');
});

test('同一个范围里另一张价卡也在用，管的产品重着：选不出一张，要办；各管各的产品不算', () => {
  const both = (serviceProducts?: string[]) => ({ cards: [card('SYN-SELL'), card('SYN-VIP', 'v1', { serviceProducts })] });
  deepEqual([stepOf(both()), lineOf(accepted, both()).task], ['clash', 'use']);
  equal(stepOf(both(['SYN-PRD-1'])), 'using');
  deepEqual(quotableCards(both().cards, [draft('SYN-NEW'), draft('SYN-ONLY', 'APPROVED', { serviceProducts: ['SYN-PRD-1'] })], now).map((c) => [c.key, c.rivals]), [
    ['SYN-NEW@v1', ['SYN-SELL v1', 'SYN-VIP v1']],
    ['SYN-ONLY@v1', []],
    ['SYN-SELL@v1', ['SYN-VIP v1']],
    ['SYN-VIP@v1', ['SYN-SELL v1']],
  ]);
});

test('用过以后到期、让位的：有接上的就收起来；没有接上的要再报，报过了或过了很久就不再催', () => {
  const v2 = card('SYN-SELL', 'v2', { effectiveFrom: '2026-03-01T00:00:00Z', registeredAt: '2026-02-20T00:00:00Z' });
  const gone = card('SYN-SELL', 'v1', { selectionEndsAt: '2026-03-01T00:00:00Z' });
  const taken = lineOf(accepted, { cards: [gone, v2] });
  deepEqual([taken.use?.step, taken.task, taken.past], ['replaced', '', true]);
  match(taken.use!.why, /现在按 SYN-SELL v2 算/);
  const left = lineOf(accepted, { cards: [gone] });
  deepEqual([left.use?.step, left.task, left.past], ['stopped', 'again', false]);
  const again = quoteBookOf(sources({ quotes: [accepted, quote('Q2', 'PENDING', { sentAt: '2026-03-09T00:00:00Z' })], cards: [gone] }), now).lines.get('quote:Q1')!;
  deepEqual([again.task, again.past], ['', true]);
  const old = lineOf(quote('Q1', 'ACCEPTED', { validUntil: '2026-01-10T00:00:00Z' }), { cards: [card('SYN-SELL', 'v1', { effectiveTo: '2026-01-20T00:00:00Z' })] });
  deepEqual([old.task, old.past], ['', true]);
});

test('新一版也谈成了、还没起用时，眼下仍按旧的那条算；两版接不上的在新的那条上催', () => {
  const v2 = card('SYN-SELL', 'v2', { effectiveFrom: '2026-04-01T00:00:00Z', registeredAt: '2026-03-01T00:00:00Z' });
  const both = [accepted, quote('Q2', 'ACCEPTED', { planVersion: 'v2', sentAt: '2026-03-09T00:00:00Z' })];
  const steps = (first: PriceCardRecord) => {
    const { lines } = quoteBookOf(sources({ quotes: both, cards: [first, v2] }), now);
    return [lines.get('quote:Q1')!.use?.step, lines.get('quote:Q2')!.use?.step];
  };
  deepEqual(steps(card('SYN-SELL', 'v1', { selectionEndsAt: '2026-04-01T00:00:00Z' })), ['using', 'later']);
  deepEqual(steps(card('SYN-SELL')), ['using', 'yield']);
});

test('客户那一行照合同和价格表说现在按哪张价算，不看报没报过', () => {
  const words = (more: Partial<QuoteSources> = {}) => priceWords(quoteBookOf(sources(more), now).customers.find((c) => c.id === 'SYN-P1')!);
  equal(words(), '现在按 SYN-SELL v1 算', '没报过价，合同上也有');
  equal(words({ quotes: [quote('Q1', 'PENDING')] }), '现在按 SYN-SELL v1 算');
  equal(words({ cards: [card('SYN-SELL'), card('SYN-VIP')] }), 'SYN-SELL v1、SYN-VIP v1 都在用，选不出一张');
  equal(words({ cards: [] }), '合同写的价，现在没有在用的');
  equal(words({ book: partyBook({ contracts: [contract('SYN-CC1', [])] }) }), '合同上没写价格');
  equal(words({ book: partyBook({ contracts: [] }) }), '还没报过价');
  equal(words({ quotes: [accepted], book: partyBook({ contracts: [] }) }), '还没有在用的合同');
  equal(words({ quotes: [accepted], cards: null }), '现在按哪张价算，说不准');
});

test('有几册没读到时不说差哪一步，也不当成要办', () => {
  for (const more of [{ cards: null }, { book: null }, { book: partyBook({ accounts: null } as unknown as Partial<Records>) }, { cards: [], drafts: null }]) {
    const line = lineOf(accepted, more as Partial<QuoteSources>);
    deepEqual([line.use?.step, line.task], ['unknown', '']);
  }
  equal(quoteBookOf(sources({ quotes: [accepted], book: null }), now).customers[0].name, 'SYN-P1 合成单位', '客户册没读到，照报价上写的名称列');
});

test('报得出去的售价卡：在用的、还没开始的、批过还没发布的；同一版登过了只列一次', () => {
  const cards = [card('SYN-SELL'), card('SYN-LATE', 'v1', { effectiveFrom: '2026-04-01T00:00:00Z' }), card('SYN-OLD', 'v1', { effectiveTo: '2026-01-01T00:00:00Z' }), card('SYN-BUY', 'v1', { direction: 'BUY' })];
  const drafts = [draft('SYN-NEW'), draft('SYN-WAIT', 'VALIDATED'), draft('SYN-COST', 'APPROVED', { direction: 'BUY' }), draft('SYN-SELL')];
  deepEqual(quotableCards(cards, drafts, now).map((c) => [c.key, c.lane, c.note]), [
    ['SYN-LATE@v1', 'REGISTERED_PRICE_CARD', '2026-04-01 起用'],
    ['SYN-NEW@v1', 'APPROVED_DRAFT', '批过了，还没发布'],
    ['SYN-SELL@v1', 'REGISTERED_PRICE_CARD', ''],
  ]);
});

test('按客户列：供应商不列；没报过的也在；客户对得上的，名下各条都留着', () => {
  const book = quoteBookOf(sources({ quotes: [quote('Q1', 'PENDING'), quote('Q2', 'REJECTED', { sentAt: '2026-02-01T00:00:00Z' })] }), now);
  deepEqual(book.customers.map((c) => c.id), ['SYN-P1', 'SYN-P2']);
  const said = (line: Parameters<typeof quoteStandingOf>[0]) => quoteStandingOf(line, new Date(now).toISOString()).label;
  const ids = (filter: Partial<Parameters<typeof shownQuotes>[1]>) => shownQuotes(book, { phrase: '', task: '', past: false, ...filter }, said).map((s) => [s.customer.id, s.quotes.map((l) => l.item.quotationId)]);
  deepEqual(ids({}), [['SYN-P1', ['Q1']], ['SYN-P2', []]]);
  deepEqual(ids({ past: true }), [['SYN-P1', ['Q1', 'Q2']], ['SYN-P2', []]]);
  deepEqual(ids({ task: 'waiting' }), [['SYN-P1', ['Q1']]], '看要办的时不列没事的客户');
  deepEqual(ids({ phrase: 'p1 待答复' }), [['SYN-P1', ['Q1']]]);
  deepEqual(ids({ phrase: 'p2' }), [['SYN-P2', []]]);
  equal(pastCount(book, '', said), 1);
  const rows = quoteRows(shownQuotes(book, { phrase: '', task: '', past: true }, said), new Set());
  deepEqual(rows.map((r) => [r.kind, r.level, r.open]), [['customer', 0, true], ['quote', 1, undefined], ['quote', 1, undefined], ['customer', 0, undefined]]);
  equal(quoteRows(shownQuotes(book, { phrase: '', task: '', past: true }, said), new Set(['customer:SYN-P1'])).length, 2);
});
