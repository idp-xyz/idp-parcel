import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { CustomerContractRecord, SupplierAgreementRecord } from '../party/api';
import type { PriceCardDraftRow, PriceCardRecord } from './api';
import { priceBookOf, type PriceSources } from './price-book';
import type { FeeItem, PriceCardContentView } from './price-card-content';
import { cardChanges } from './price-card-compare';
import { firstOf, goneCount, priceRows, shownSides, type PriceFilter } from './price-rows';

const now = Date.parse('2026-12-23T04:00:00Z');
const card = (planId: string, planVersion: string, of: Partial<PriceCardRecord> = {}) =>
  ({ planId, planVersion, direction: 'BUY', purpose: 'SUPPLIER_COST', scope: 'SYN-SC-1', effectiveFrom: '2026-12-01T00:00:00Z', registeredAt: '2026-12-01T00:00:00Z', ...of }) as PriceCardRecord;
const draft = (id: string, version: string, status: string, of: Partial<PriceCardDraftRow> = {}) =>
  ({ plan: { id, version }, status, sourceFile: { name: 'SYN.xlsx', sha256: '' }, submitter: 'OPERATOR/SYN#a', submittedAt: '2026-12-20T00:00:00Z', ...of }) as PriceCardDraftRow;
const agreement = (objectId: string, purchasePlan: string, of: Partial<SupplierAgreementRecord> = {}) =>
  ({ objectId, version: 'v1', status: 'EFFECTIVE', scope: 'SYN-SC-1', supplier: 'SYN-SUP-1', purchasePlan, effectiveStartsAt: '2026-12-01T00:00:00Z', ...of }) as SupplierAgreementRecord;
const contract = (objectId: string, scopes: string[], of: Partial<CustomerContractRecord> = {}) =>
  ({ objectId, version: 'v1', status: 'EFFECTIVE', scope: 'SYN-SC-1', effectiveStartsAt: '2026-12-01T00:00:00Z', sellPriceArrangement: { sources: scopes.map((pricingScope) => ({ pricingScope })) }, ...of }) as CustomerContractRecord;
const bookOf = (of: Partial<PriceSources>) => priceBookOf({ cards: [], drafts: [], agreements: [], contracts: [], ...of }, now);
const stateIn = (of: Partial<PriceSources>, planId = 'SYN-P') => bookOf(of).lines.get('plan:' + planId)?.state;

// Covers: 协议写了、册上没有的占一行；协议册没读到时不下这个结论。
test('协议引用了还没登的价卡列成还没登', () => {
  const book = bookOf({ agreements: [agreement('SYN-SA-1', 'SYN-P')] });
  equal(book.lines.get('plan:SYN-P')?.state, 'missing');
  deepEqual(book.sides.map((s) => [s.side, s.groups.map((g) => g.ids)]), [['BUY', [['SYN-SUP-1']]]]);
  equal(book.tasks.get('missing'), 1);
  equal(bookOf({ agreements: null }).lines.size, 0);
  equal(bookOf({ agreements: [agreement('SYN-SA-1', 'SYN-P', { status: 'EXPIRED' })] }).lines.size, 0);
});

// Covers: 合同指名了范围而那里没有售价卡；有一张就不再单列。
test('合同等着的范围没有售价卡也占一行', () => {
  const contracts = [contract('SYN-CC-1', ['SYN-SC-1', 'SYN-SC-2']), contract('SYN-CC-2', ['SYN-SC-2'])];
  const book = bookOf({ contracts, cards: [card('SYN-S', 'v1', { direction: 'SELL' })] });
  equal(book.lines.has('scope:SYN-SC-1'), false);
  equal(book.lines.get('scope:SYN-SC-2')?.state, 'missing');
  deepEqual(book.sides[0].groups.map((g) => [g.ids[0], g.contracts.length]), [['SYN-SC-1', 1], ['SYN-SC-2', 2]]);
});

// Covers: 合同要用的范围里售价卡都到期了，那一张列成要续；换了范围的价卡两边都认；有人在录就不算没有。
test('合同要用的售价卡到期了要续', () => {
  const contracts = [contract('SYN-CC-1', ['SYN-SC-1'])];
  const sell = (version: string, of: Partial<PriceCardRecord> = {}) => card('SYN-S', version, { direction: 'SELL', ...of });
  const lapsed = sell('v1', { effectiveTo: '2026-12-10T00:00:00Z' });
  const states = (of: Partial<PriceSources>) => [...bookOf({ contracts, ...of }).lines.values()].map((l) => [l.key, l.state].join(' '));
  deepEqual(states({ cards: [lapsed] }), ['plan:SYN-S ending']);
  deepEqual(states({ cards: [lapsed], contracts: [] }), ['plan:SYN-S gone']);
  deepEqual(states({ cards: [sell('v1'), sell('v2', { scope: 'SYN-SC-2' })] }), ['plan:SYN-S using']);
  deepEqual(states({ cards: [lapsed, sell('v2', { scope: 'SYN-SC-2' })] }), ['plan:SYN-S using', 'scope:SYN-SC-1 missing']);
  const content = { direction: 'SELL', scope: 'SYN-SC-1' } as PriceCardDraftRow['content'];
  deepEqual(states({ drafts: [draft('SYN-S', 'v1', 'WITHDRAWN', { content })] }), ['plan:SYN-S gone', 'scope:SYN-SC-1 missing']);
  deepEqual(states({ drafts: [draft('SYN-S', 'v1', 'VALIDATED', { content })] }), ['plan:SYN-S approve']);
});

// Covers: 几份草稿都在时说离用得上最近的那一份；撤下的不算没办完。
test('草稿走到哪一步', () => {
  const cards = [card('SYN-P', 'v1')];
  equal(stateIn({ cards, drafts: [draft('SYN-P', 'v2', 'DRAFT')] }), 'problem');
  equal(stateIn({ cards, drafts: [draft('SYN-P', 'v2', 'DRAFT'), draft('SYN-P', 'v3', 'VALIDATED')] }), 'approve');
  equal(stateIn({ cards, drafts: [draft('SYN-P', 'v2', 'APPROVED'), draft('SYN-P', 'v3', 'VALIDATED')] }), 'publish');
  equal(stateIn({ cards, drafts: [draft('SYN-P', 'v2', 'WITHDRAWN')] }), 'using');
  equal(stateIn({ drafts: [draft('SYN-P', 'v1', 'WITHDRAWN')] }), 'gone');
  // 没通过检查的那份盖不住在用的几版出的岔子；协议锁定的正是它，才先说它。
  const two = [...cards, card('SYN-P', 'v2', { effectiveFrom: '2026-12-10T00:00:00Z' })];
  equal(stateIn({ cards: two, drafts: [draft('SYN-P', 'v9', 'DRAFT')] }), 'yield');
  equal(stateIn({ cards, drafts: [draft('SYN-P', 'v9', 'DRAFT')], agreements: [agreement('SYN-SA-1', 'SYN-P@v3')] }), 'broken');
  equal(stateIn({ cards, drafts: [draft('SYN-P', 'v3', 'DRAFT')], agreements: [agreement('SYN-SA-1', 'SYN-P@v3')] }), 'problem');
  // 后来换别的版本登上了，那份不再催，和撤下的放一起。
  const passed = bookOf({ cards: [card('SYN-P', 'v2', { registeredAt: '2026-12-21T00:00:00Z' })], drafts: [draft('SYN-P', 'v9', 'DRAFT')] }).lines.get('plan:SYN-P');
  deepEqual([passed?.state, passed?.withdrawn.length], ['using', 1]);
});

// Covers: 新版发布后旧版没让位；快到期且没有接上的；接上了的不催。
test('旧版没让位、快到期', () => {
  const next = card('SYN-P', 'v2', { effectiveFrom: '2026-12-10T00:00:00Z' });
  const book = bookOf({ cards: [card('SYN-P', 'v1'), next] });
  equal(book.lines.get('plan:SYN-P')?.state, 'yield');
  equal(book.lines.get('plan:SYN-P')?.clash?.row.planVersion, 'v1');
  // 两版同一天起用：先登的让给后登的，不反过来。
  const same = [card('SYN-P', 'v2', { registeredAt: '2026-12-15T00:00:00Z' }), card('SYN-P', 'v1')];
  equal(bookOf({ cards: same }).lines.get('plan:SYN-P')?.clash?.row.planVersion, 'v1');
  equal(stateIn({ cards: [card('SYN-P', 'v1', { effectiveTo: '2027-01-05T00:00:00Z' })] }), 'ending');
  equal(stateIn({ cards: [card('SYN-P', 'v1', { effectiveTo: '2027-01-05T00:00:00Z' }), card('SYN-P', 'v2', { effectiveFrom: '2027-01-05T00:00:00Z' })] }), 'using');
  equal(stateIn({ cards: [card('SYN-P', 'v1', { effectiveFrom: '2027-02-01T00:00:00Z' })] }), 'later');
  equal(stateIn({ cards: [card('SYN-P', 'v1', { retiredAt: '2026-12-20T00:00:00Z' })] }), 'gone');
});

// Covers: 协议照现在这样写算不出成本，差在哪；没有协议用的成本价卡单放一组。
test('协议用不上的写明差在哪', () => {
  const trouble = (of: Partial<SupplierAgreementRecord>, plan: string, cards = [card('SYN-P', 'v1')]) =>
    bookOf({ cards, agreements: [agreement('SYN-SA-1', plan, of)] }).lines.get('plan:SYN-P')?.users[0].trouble;
  equal(trouble({}, 'SYN-P'), '');
  equal(trouble({}, 'SYN-P@v9'), '协议锁定的 v9 还没登');
  equal(trouble({ scope: 'SYN-SC-9' }, 'SYN-P'), '和协议的业务范围对不上');
  equal(trouble({}, 'SYN-P@v1', [card('SYN-P', 'v1', { retiredAt: '2026-12-20T00:00:00Z' }), card('SYN-P', 'v2')]), '协议锁定的 v1 已经不用了');
  equal(trouble({}, 'SYN-P@v2', [card('SYN-P', 'v1'), card('SYN-P', 'v2', { effectiveFrom: '2027-01-01T00:00:00Z' })]), '协议锁定的 v2 要到 2027-01-01 才起用');
  equal(bookOf({ cards: [card('SYN-P', 'v1')] }).sides[0].groups[0].kind, 'idle');
});

const said = { group: (g: { ids: string[] }) => g.ids.join('、') };
const everything: PriceFilter = { phrase: '', task: '', ended: false };

// Covers: 都结束了的平时不列；检索认得协议编号和供应商；各版平时收着，只有一版的不另展开。
test('左边怎么排怎么筛', () => {
  const book = bookOf({
    cards: [card('SYN-P', 'v1', { selectionEndsAt: '2026-12-10T00:00:00Z' }), card('SYN-P', 'v2', { effectiveFrom: '2026-12-10T00:00:00Z' }), card('SYN-Q', 'v1'), card('SYN-R', 'v1', { retiredAt: '2026-12-02T00:00:00Z' })],
    agreements: [agreement('SYN-SA-1', 'SYN-P')],
  });
  equal(goneCount(book), 1);
  const rows = (filter: PriceFilter, flipped = new Set<string>()) => priceRows(shownSides(book, filter, said), flipped, filter.ended).map((r) => r.key);
  deepEqual(rows(everything), ['side:BUY', 'group:BUY:supplier:SYN-SUP-1', 'plan:SYN-P', 'group:BUY:idle', 'plan:SYN-Q']);
  deepEqual(rows({ ...everything, phrase: 'syn-sa-1 v2' }, new Set(['plan:SYN-P'])).slice(2), ['plan:SYN-P', 'card:SYN-P@v2', 'card:SYN-P@v1']);
  equal(rows({ ...everything, ended: true }).includes('plan:SYN-R'), true);
  deepEqual(rows(everything, new Set(['side:BUY'])), ['side:BUY']);
});

// Covers: 点一张价卡先看没办完的那一份，撤下的只在没有别的可看时才看。
test('点价卡先看哪一份', () => {
  const first = (of: Partial<PriceSources>) => firstOf(bookOf(of).lines.get('plan:SYN-P')!);
  const cards = [card('SYN-P', 'v1')];
  equal(first({ cards, drafts: [draft('SYN-P', 'v2', 'DRAFT'), draft('SYN-P', 'v3', 'VALIDATED')] }), 'draft:SYN-P@v3');
  equal(first({ cards, drafts: [draft('SYN-P', 'v2', 'WITHDRAWN')] }), 'card:SYN-P@v1');
  equal(first({ drafts: [draft('SYN-P', 'v2', 'WITHDRAWN')] }), 'draft:SYN-P@v2');
  equal(first({ agreements: [agreement('SYN-SA-1', 'SYN-P')] }), null);
});

// Covers: 新旧两版逐项比：改了的写出原来的，新加和去掉的分开说，一样的不列。
test('新旧两版差在哪', () => {
  const fee = (name: string, how: string): FeeItem => ({ key: name, kind: 'fixed', name, how: [how], when: [], notes: [] });
  const view = (feeItems: FeeItem[], weightRule = '只看实重'): PriceCardContentView => ({
    header: { planId: 'SYN-P', version: 'v1', scope: 'SYN-SC-1', direction: '成本', purpose: '供应商成本', currency: 'CNY', weightUnit: '千克', aggregation: '每件计价', period: { startsAt: '', endsAt: null } },
    feeItems, weightRule, amountRounding: null, bounds: { minimum: null, maximum: null }, refusals: [], references: [], technicalRefs: [], unsupportedCount: 0,
  });
  deepEqual(cardChanges(view([fee('运费', '每千克 10'), fee('操作费', '每件 1')]), view([fee('运费', '每千克 12'), fee('燃油费', '15%')], '取较大者')), [
    { label: '重量规则', was: '只看实重', now: '取较大者' },
    { label: '运费', was: '每千克 10', now: '每千克 12' },
    { label: '燃油费', was: undefined, now: '15%' },
    { label: '操作费', was: '每件 1', now: undefined },
  ]);
  // 只改了管哪些产品、管到哪天，也算改了。
  deepEqual(cardChanges(view([]), view([]), [{ label: '适用产品', was: '其余产品（不指名）', now: 'SYN-PRD-1' }, { label: '有效期', was: '一样', now: '一样' }]).map((c) => c.label), ['适用产品']);
  deepEqual(cardChanges(view([fee('运费', '甲'), fee('运费', '乙')]), view([fee('运费', '甲'), fee('运费', '丙')])).map((c) => c.label), ['运费（第 2 条）']);
});

test('只剩撤下的照它写的方向归边，有协议等着的仍算还没登', () => {
  const content = { direction: 'BUY', scope: 'SYN-SC-1' } as PriceCardDraftRow['content'];
  const drafts = [draft('SYN-P', 'v1', 'WITHDRAWN', { content })];
  deepEqual([bookOf({ drafts }).lines.get('plan:SYN-P')?.side, stateIn({ drafts })], ['BUY', 'gone']);
  equal(stateIn({ drafts, agreements: [agreement('SYN-SA-1', 'SYN-P')] }), 'missing');
});
