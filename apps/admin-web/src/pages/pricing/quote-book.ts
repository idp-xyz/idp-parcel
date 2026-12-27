// 「报价发出」左边那一棵：每家客户报过哪几条、一条报价轮到谁办哪一步、手上有哪几张售价卡报得出去。答没答复、过没过期只听服务端的；
// 客户接受以后还差哪一步，照服务端算单条详情时的次序在这里替整册算一遍——列表读口不逐条答它。
import type { CustomerAccountRecord, CustomerContractRecord } from '../party/api';
import { productsApart } from '../party/contract-products';
import type { ContractDraft } from '../party/customer-cover';
import { buysFromUs, byName, dayText, openAccountsOf, rolesOf, unitOf, type Book, type Unit } from '../party/party-network';
import { versionStanding } from '../party/version-period';
import type { PriceCardDraftRow, PriceCardRecord } from './api';
import { clashOf, clashText } from './price-card-closure';
import { priceCardStatus } from './price-card-content';
import type { QuotationListItem } from './quotation-api';
import { nearlyExpiredDays } from './quotation-reading';
import { priceCardPeriodEnd } from './price-card-list';
import { serviceProductsCollide } from './service-products';
import type { QuotationPriceLane } from './quotation-send';

/** 一张报得出去的售价卡：册上在用的、还没开始的，和批过了还没发布的。 */
export interface QuotableCard {
  /** `编号@版本`，也是地址里带的那一格。 */
  key: string;
  lane: QuotationPriceLane;
  planId: string;
  planVersion: string;
  contentDigest: string;
  scope: string;
  /** 写明只用于哪几个产品；没写是空的。 */
  products: readonly string[];
  /** 没到能选用的那天，或还没发布时说一句；在用的是空串。 */
  note: string;
  /** 从哪天起用。 */
  startsAt: string;
  /** 同一个计价范围里、管的产品也重着的别的价卡：都在用时一张也选不出来。 */
  rivals: readonly string[];
}
export const cardRef = (card: { planId: string; planVersion: string }) => `${card.planId}@${card.planVersion}`;
const nameOf = (card: { planId: string; planVersion: string }) => `${card.planId} ${card.planVersion}`;

/**
 * 客户接受以后到「新运单按这套价算」差在哪。前几样要人去办，`pending` 是合同在走审批与发布，`later` 只等日子，`using` 已经按它算了；
 * `behind` 是合同把别的价排在前面，先用那一套；`stopped` 是这版价格不用了，也没有接上的。
 */
export type UseStep = 'account' | 'contract' | 'products' | 'publish' | 'yield' | 'clash' | 'stopped' | 'pending' | 'later' | 'behind' | 'using' | 'replaced' | 'unknown';
export interface UseStanding {
  step: UseStep;
  /** 差在哪，一句。 */
  why: string;
  /** 要办在哪份合同上、签给哪个账户；没有就空着。 */
  contract?: CustomerContractRecord;
  accountId?: string;
  /** 在走审批与发布的那份合同。 */
  draft?: string;
}
const undone: readonly UseStep[] = ['account', 'contract', 'products', 'pending', 'publish', 'yield', 'clash'];

export type QuoteTask = 'use' | 'soon' | 'again' | 'waiting';
/** 摆出来的先后：客户点了头的排最前，拖着就是单子按旧价走。 */
export const quoteTasks: readonly QuoteTask[] = ['use', 'soon', 'again', 'waiting'];

export interface QuoteLine {
  key: string;
  item: QuotationListItem;
  /** 计价范围；那张价卡没读到是空串。 */
  scope: string;
  /** 那张价卡写明只用于哪几个产品；没写是空的。 */
  products: readonly string[];
  /** 这版价格从哪天起用；没读到是空串。 */
  startsAt: string;
  task: QuoteTask | '';
  /** 接受了的才有。 */
  use?: UseStanding;
  /** 不用再看的：拒绝、作废了的，后来又报过一条的，过期很久的。平时收着。 */
  past: boolean;
}
/** 合同写明的一个计价范围，和它此刻用得上的售价卡。合同上几个范围从前往后问。 */
export interface PriceSource {
  contract: CustomerContractRecord;
  scope: string;
  cards: readonly PriceCardRecord[];
  /** 这几张管的产品重着，算价时选不出一张。 */
  clash: boolean;
}
export interface QuoteCustomer {
  key: string;
  id: string;
  name: string;
  unit?: Unit;
  quotes: QuoteLine[];
  /** 在用的合同写明的价；没报过价也有。价格表、账户或合同没读到是 null。 */
  prices: readonly PriceSource[] | null;
  /** 有没有在用的合同。 */
  contracted: boolean;
}
/** 资料已生效、没停用的才报得出去；服务端按同一条拒。 */
export const canQuote = (customer: QuoteCustomer | undefined) => customer?.unit?.status === 'EFFECTIVE';
export interface QuoteBook {
  customers: QuoteCustomer[];
  lines: ReadonlyMap<string, QuoteLine>;
  cards: QuotableCard[];
  /** 各版价卡现在的内容摘要，按 `编号@版本`：和报的时候不一样，就摆不出当时那一张报价单。 */
  digests: ReadonlyMap<string, string>;
}
export interface QuoteSources {
  quotes: readonly QuotationListItem[];
  /** 往来单位、合作关系、客户账户与合同那几册。没读到时照报价上写的名称列。 */
  book: Book | null;
  cards: readonly PriceCardRecord[] | null;
  /** 只读的人读不到草稿，是空的。 */
  drafts: readonly PriceCardDraftRow[] | null;
  pending: readonly ContractDraft[] | null;
}

const day = 86_400_000;
/** 过期、价格撤下以后还值得再报一次的日子；再久的当这笔生意没谈成。 */
const lapsedDays = 30;
const time = (at: string | undefined) => (at ? Date.parse(at) : Number.NaN);

export function quotableCards(cards: readonly PriceCardRecord[], drafts: readonly PriceCardDraftRow[], now: number): QuotableCard[] {
  const at = new Date(now);
  const rivalsOf = (own: { planId: string; scope: string; serviceProducts?: readonly string[] }) =>
    cards.filter((c) => c.planId !== own.planId && c.scope === own.scope && c.direction === 'SELL' && ['IN_FORCE', 'NOT_YET'].includes(priceCardStatus(c, at)) && serviceProductsCollide(c.serviceProducts, own.serviceProducts)).map(nameOf);
  const registered = cards.flatMap((card): QuotableCard[] => {
    const status = priceCardStatus(card, at);
    if (card.direction !== 'SELL' || (status !== 'IN_FORCE' && status !== 'NOT_YET')) return [];
    return [{ key: cardRef(card), lane: 'REGISTERED_PRICE_CARD', planId: card.planId, planVersion: card.planVersion, contentDigest: card.contentDigest, scope: card.scope, products: card.serviceProducts ?? [], note: status === 'NOT_YET' ? `${dayText(card.effectiveFrom)} 起用` : '', startsAt: card.effectiveFrom, rivals: rivalsOf(card) }];
  });
  const known = new Set(registered.map((c) => c.key));
  const approved = drafts.flatMap((draft): QuotableCard[] => {
    const { content, plan } = draft;
    const key = cardRef({ planId: plan.id, planVersion: plan.version });
    if (draft.status !== 'APPROVED' || content?.direction !== 'SELL' || known.has(key)) return [];
    return [{ key, lane: 'APPROVED_DRAFT', planId: plan.id, planVersion: plan.version, contentDigest: content.contentDigest, scope: content.scope, products: content.serviceProducts ?? [], note: '批过了，还没发布', startsAt: content.startsAt, rivals: rivalsOf({ planId: plan.id, scope: content.scope, serviceProducts: content.serviceProducts }) }];
  });
  return [...registered, ...approved].sort((a, b) => a.planId.localeCompare(b.planId) || a.planVersion.localeCompare(b.planVersion, undefined, { numeric: true }));
}

const namesScope = (contract: Pick<CustomerContractRecord, 'sellPriceArrangement'>, scope: string) => !!contract.sellPriceArrangement?.sources.some((s) => s.pricingScope === scope);
interface PendingBody {
  customerContract?: { sellPriceArrangement?: { sources?: { pricingScope?: string }[] } };
}
const pendingNames = (draft: ContractDraft, scope: string) => !!(draft.record.content as PendingBody | null | undefined)?.customerContract?.sellPriceArrangement?.sources?.some((s) => s.pricingScope === scope);

/** 向客户收费按这个计价范围找价时，此刻选得到的几张卡。选卡看整个范围，不只看同一张价卡的几版。 */
const cardsIn = (cards: readonly PriceCardRecord[], scope: string, at: Date) => cards.filter((c) => c.scope === scope && c.direction === 'SELL' && priceCardStatus(c, at) === 'IN_FORCE');

/** 这家客户在用的合同写明的价，照合同上的先后。 */
export function priceSourcesOf(contracts: readonly CustomerContractRecord[], cards: readonly PriceCardRecord[], now: number): PriceSource[] {
  return contracts.flatMap((contract) =>
    (contract.sellPriceArrangement?.sources ?? []).map(({ pricingScope: scope }) => {
      const own = cardsIn(cards, scope, new Date(now)).filter((c) => !productsApart(contract.serviceProductIds, c.serviceProducts));
      return { contract, scope, cards: own, clash: own.some((one, i) => own.slice(i + 1).some((other) => serviceProductsCollide(one.serviceProducts, other.serviceProducts))) };
    }),
  );
}

/**
 * 合同把别的计价范围排在这张卡前面，那里又有管得住同样产品的卡：先用前面那一套，只有它的价表里没有的线路、重量才轮到这张。
 * 答挡在前面的那几张；没有挡的是空的。
 */
function aheadOf(contract: CustomerContractRecord, scope: string, products: readonly string[], cards: readonly PriceCardRecord[], now: number): PriceCardRecord[] {
  const mine = products.length ? products : (contract.serviceProductIds ?? []);
  const sources = contract.sellPriceArrangement?.sources ?? [];
  const before = sources.slice(0, sources.findIndex((s) => s.pricingScope === scope));
  return before.flatMap((s) => cardsIn(cards, s.pricingScope, new Date(now))).filter((c) => !c.serviceProducts?.length || (mine.length > 0 && mine.every((p) => c.serviceProducts!.includes(p))));
}

/** 这家客户在用、又写明了这套价的合同里，哪一份先用它。没有一份先用它时，答挡在前面的。 */
function placeOf(contracts: readonly CustomerContractRecord[], scope: string, products: readonly string[], cards: readonly PriceCardRecord[], now: number): UseStanding {
  const naming = contracts.filter((c) => versionStanding(c) === 'EFFECTIVE' && namesScope(c, scope) && !productsApart(c.serviceProductIds, products));
  const blocked = naming.map((contract) => ({ contract, ahead: aheadOf(contract, scope, products, cards, now) }));
  if (!blocked.length || blocked.some((b) => !b.ahead.length)) return { step: 'using', why: '新运单已经按它算' };
  const { contract, ahead } = blocked[0];
  return { step: 'behind', why: `合同 ${contract.objectId} 把 ${[...new Set(ahead.map(nameOf))].join('、')} 排在前面，它的价表里没有的才按这套算`, contract, accountId: contract.customerAccountId };
}

/** 这家客户的合同让不让这张价卡用得上。用得上是 null。 */
function contractGap(accounts: readonly CustomerAccountRecord[], own: readonly CustomerContractRecord[], pending: readonly ContractDraft[], scope: string, products: readonly string[]): UseStanding | null {
  const ours = new Set(accounts.map((a) => a.accountId));
  const naming = own.filter((c) => namesScope(c, scope));
  const live = naming.filter((c) => versionStanding(c) === 'EFFECTIVE');
  const fits = (c: CustomerContractRecord) => !productsApart(c.serviceProductIds, products);
  if (live.some(fits)) return null;
  const later = naming.filter((c) => versionStanding(c) === 'PUBLISHED' && fits(c)).sort((a, b) => time(a.effectiveStartsAt) - time(b.effectiveStartsAt))[0];
  if (later) return { step: 'later', why: `合同 ${later.objectId} ${later.version} 从 ${dayText(later.effectiveStartsAt)} 起才写明这套价`, contract: later, accountId: later.customerAccountId };
  const waiting = pending.find((d) => ours.has(d.accountId) && pendingNames(d, scope));
  if (waiting) {
    const { objectId, version, status, returnReason } = waiting.record;
    return { step: 'pending', why: `合同 ${objectId} ${version} 写明了，${returnReason ? '被退回，等着改' : status === 'APPROVED' ? '批过了，还没发布' : '还在等批准'}`, accountId: waiting.accountId, draft: objectId };
  }
  if (live.length) return { step: 'products', why: `合同 ${live[0].objectId} 限了产品，没有这张价卡管的 ${products.join('、')}`, contract: live[0], accountId: live[0].customerAccountId };
  // 正用着的那份合同可以接着签新版本，把这套价加进去。
  const using = own.filter((c) => versionStanding(c) === 'EFFECTIVE');
  const contract = using.length === 1 ? using[0] : undefined;
  const several = accounts.length > 1 && !contract ? `，在账户 ${accounts.map((a) => a.accountId).join('、')} 里选一个签` : '';
  return { step: 'contract', why: contract ? `合同 ${contract.objectId} 还没写这套价` : `还没有写明这套价的合同${several}`, contract, accountId: contract?.customerAccountId ?? (accounts.length === 1 ? accounts[0].accountId : undefined) };
}

function useOf(item: QuotationListItem, sources: QuoteSources, scope: string, products: readonly string[], now: number): UseStanding {
  const { book, cards, drafts, pending } = sources;
  if (!cards) return { step: 'unknown', why: '价格表没读到，说不出差哪一步' };
  const versions = cards.filter((c) => c.planId === item.planId);
  const card = versions.find((c) => c.planVersion === item.planVersion);
  if (!card && item.referencedDraftWithdrawn) return { step: 'stopped', why: '接受以后这版价格撤下了，要换一版重新报' };
  if (!book?.accounts || !book.records.contracts) return { step: 'unknown', why: '客户账户或合同没读到，说不出差哪一步' };
  if (!scope) return { step: 'unknown', why: drafts ? '没找到这版价格' : '这版价格还没发布' };
  const at = new Date(now);
  const accounts = openAccountsOf(book, item.counterpartyPartyId);
  const ours = new Set(accounts.map((a) => a.accountId));
  const contracts = book.records.contracts.filter((c) => c.customerAccountId && ours.has(c.customerAccountId));
  const status = card && priceCardStatus(card, at);
  if (card && status !== 'IN_FORCE' && status !== 'NOT_YET') {
    // 到期、让位了的：同一个范围里有接上的，客户就按接上的那张算，这一条办完了。
    const heir = cardsIn(cards, scope, at).filter((c) => serviceProductsCollide(c.serviceProducts, products));
    const served = contracts.some((c) => versionStanding(c) === 'EFFECTIVE' && namesScope(c, scope));
    return heir.length && served ? { step: 'replaced', why: `这版用完了，现在按 ${heir.map(nameOf).join('、')} 算` } : { step: 'stopped', why: '这版价格已经不用了，要换一版重新报' };
  }
  if (!accounts.length) return { step: 'account', why: '还没开客户账户，签不了合同' };
  const gap = contractGap(accounts, contracts, pending ?? [], scope, products);
  if (gap) return gap;
  if (!card) return { step: 'publish', why: '合同写明了，只差发布这版价格' };
  const clash = clashOf(versions, at);
  if (clash && (clash.from <= now || clash.successor === card)) return { step: 'yield', why: clashText(clash, at).replace(/。$/, '') };
  if (status === 'NOT_YET') return { step: 'later', why: `这版价格 ${dayText(card.effectiveFrom)} 起用` };
  const rivals = cardsIn(cards, scope, at).filter((c) => c !== card && serviceProductsCollide(c.serviceProducts, products));
  if (rivals.length) return { step: 'clash', why: `同一个业务范围里 ${rivals.map(nameOf).join('、')} 也在用，算价时选不出一张，用到它们的新运单都算不出价` };
  return placeOf(contracts, scope, products, cards, now);
}

export function quoteBookOf(sources: QuoteSources, now: number): QuoteBook {
  const { quotes, book, cards, drafts } = sources;
  const contents = new Map<string, { scope: string; products: readonly string[]; digest: string; startsAt: string }>();
  for (const { plan, content } of drafts ?? []) if (content) contents.set(cardRef({ planId: plan.id, planVersion: plan.version }), { scope: content.scope, products: content.serviceProducts ?? [], digest: content.contentDigest, startsAt: content.startsAt });
  for (const card of cards ?? []) contents.set(cardRef(card), { scope: card.scope, products: card.serviceProducts ?? [], digest: card.contentDigest, startsAt: card.effectiveFrom });

  const byCustomer = new Map<string, QuotationListItem[]>();
  for (const item of quotes) byCustomer.set(item.counterpartyPartyId, [...(byCustomer.get(item.counterpartyPartyId) ?? []), item]);

  const lineOf = (item: QuotationListItem, own: readonly QuotationListItem[]): QuoteLine => {
    const { scope = '', products = [], startsAt = '' } = contents.get(cardRef(item)) ?? {};
    const after = own.filter((o) => o !== item && o.planId === item.planId && time(o.sentAt) > time(item.sentAt) && o.reading !== 'VOIDED');
    const line = (task: QuoteTask | '', past: boolean, use?: UseStanding): QuoteLine => ({ key: 'quote:' + item.quotationId, item, scope, products, startsAt, task, past, use });
    const card = cards?.find((c) => cardRef(c) === cardRef(item));
    const ended = card && priceCardPeriodEnd(card);
    const lapsed = Math.max(time(item.validUntil), (item.reading === 'ACCEPTED' && time(ended?.at)) || 0) + lapsedDays * day < now;
    switch (item.reading) {
      case 'ACCEPTED': {
        const use = useOf(item, sources, scope, products, now);
        // 同一张价格表后来又谈成一条的，这一条由新的接着，不再催它。谈成的那一版还没起用时，眼下仍按这一条算。
        const newer = after.filter((o) => o.reading === 'ACCEPTED');
        const serving = use.step === 'using' || use.step === 'behind';
        if (newer.length && (!serving || newer.some((o) => o.planVersion === item.planVersion))) return line('', true, { step: 'replaced', why: '后来又接受了更新的一条' });
        if (use.step === 'replaced') return line('', true, use);
        if (use.step === 'stopped') return after.length || lapsed ? line('', true, use) : line('again', false, use);
        return line(undone.includes(use.step) ? 'use' : '', false, use);
      }
      case 'PENDING':
        return line(time(item.validUntil) - now < nearlyExpiredDays * day ? 'soon' : 'waiting', false);
      case 'EXPIRED':
      case 'REFERENCED_PRICE_WITHDRAWN':
        return after.length || lapsed ? line('', true) : line('again', false);
      case 'NOT_YET_VALID':
        return line('', false);
      default:
        return line('', true);
    }
  };

  const pricesOf = (id: string): Pick<QuoteCustomer, 'prices' | 'contracted'> => {
    if (!cards || !book?.accounts || !book.records.contracts) return { prices: null, contracted: false };
    const accounts = new Set(openAccountsOf(book, id).map((a) => a.accountId));
    const own = book.records.contracts.filter((c) => c.customerAccountId && accounts.has(c.customerAccountId) && versionStanding(c) === 'EFFECTIVE');
    return { prices: priceSourcesOf(own, cards, now), contracted: own.length > 0 };
  };
  const customers: QuoteCustomer[] = [];
  const add = (id: string, name: string, unit?: Unit) => {
    const own = byCustomer.get(id) ?? [];
    const lines = [...own].sort((a, b) => time(b.sentAt) - time(a.sentAt)).map((item) => lineOf(item, own));
    customers.push({ key: 'customer:' + id, id, name, unit, quotes: lines, ...pricesOf(id) });
  };
  const buyers = book ? book.units.filter((u) => !u.ours && u.status !== 'DEACTIVATED' && buysFromUs(rolesOf(book, u.id))).sort(byName) : [];
  for (const unit of buyers) add(unit.id, unit.name, unit);
  // 报过价、如今停用了或不再是客户的，报价还在册上，照样列。
  const listed = new Set(buyers.map((u) => u.id));
  const others = [...byCustomer].filter(([id]) => !listed.has(id)).map(([id, own]) => ({ id, name: own[0].counterpartyName || id }));
  for (const { id, name } of others.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) add(id, name, book ? unitOf(book, id) : undefined);

  return {
    // 报过价的在前，还没报过的在后，两段各按名称排。
    customers: [...customers.filter((c) => c.quotes.length), ...customers.filter((c) => !c.quotes.length)],
    lines: new Map(customers.flatMap((c) => c.quotes.map((l) => [l.key, l]))),
    cards: quotableCards(cards ?? [], drafts ?? [], now),
    digests: new Map([...contents].map(([key, c]) => [key, c.digest])),
  };
}

/** 客户那一行：新运单现在按哪张价算。照合同和价格表说，不看报没报过。 */
export function priceWords({ prices, contracted, quotes }: Pick<QuoteCustomer, 'prices' | 'contracted' | 'quotes'>): string {
  if (!prices) return quotes.length ? '现在按哪张价算，说不准' : '还没报过价';
  const stuck = prices.find((p) => p.clash);
  if (stuck) return `${stuck.cards.map(nameOf).join('、')} 都在用，选不出一张`;
  const names = [...new Set(prices.flatMap((p) => p.cards.map(nameOf)))];
  if (names.length) return `现在按 ${names.join('、')} 算`;
  if (prices.length) return '合同写的价，现在没有在用的';
  if (contracted) return '合同上没写价格';
  return quotes.length ? '还没有在用的合同' : '还没报过价';
}

interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: boolean[];
  open?: boolean;
}
export type QuoteRow = Place & ({ kind: 'customer'; customer: QuoteCustomer } | { kind: 'quote'; customer: QuoteCustomer; line: QuoteLine });
export interface ShownCustomer {
  customer: QuoteCustomer;
  quotes: QuoteLine[];
}

/** 筛过以后还剩哪几家、哪几条。空格隔开的几个词要同时满足；客户对得上的，它名下的都留着。`said` 给出一条报价在界面上写着的字。 */
export function shownQuotes(book: QuoteBook, filter: { phrase: string; task: QuoteTask | ''; past: boolean }, said: (line: QuoteLine) => string): ShownCustomer[] {
  const words = filter.phrase.toLowerCase().split(/\s+/).filter(Boolean);
  return book.customers.flatMap((customer) => {
    const own = `${customer.name}\n${customer.unit?.english ?? ''}\n${customer.id}`.toLowerCase();
    const rest = words.filter((w) => !own.includes(w));
    const quotes = customer.quotes.filter((line) => {
      if (filter.task ? line.task !== filter.task : line.past && !filter.past) return false;
      const { item } = line;
      const text = `${item.planId} ${item.planVersion}\n${item.quotationId}\n${line.scope}\n${item.legalEntityName}\n${item.route ?? ''}\n${item.terms}\n${said(line)}`.toLowerCase();
      return rest.every((w) => text.includes(w));
    });
    return quotes.length || (!filter.task && !rest.length) ? [{ customer, quotes }] : [];
  });
}

export function quoteRows(shown: readonly ShownCustomer[], closed: ReadonlySet<string>): QuoteRow[] {
  return shown.flatMap(({ customer, quotes }, i) => {
    const open = quotes.length ? !closed.has(customer.key) : undefined;
    const head: QuoteRow = { kind: 'customer', key: customer.key, customer, level: 0, position: i + 1, siblings: shown.length, last: i === shown.length - 1, guides: [], open };
    if (!open) return [head];
    return [head, ...quotes.map((line, j): QuoteRow => ({ kind: 'quote', key: line.key, customer, line, level: 1, position: j + 1, siblings: quotes.length, last: j === quotes.length - 1, guides: [] }))];
  });
}

/** 收着的有几条；检索时只数对得上的。 */
export function pastCount(book: QuoteBook, phrase: string, said: (line: QuoteLine) => string): number {
  const count = (past: boolean) => shownQuotes(book, { phrase, task: '', past }, said).reduce((sum, s) => sum + s.quotes.length, 0);
  return count(true) - count(false);
}
