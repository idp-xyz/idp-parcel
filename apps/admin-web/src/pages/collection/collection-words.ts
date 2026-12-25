import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { customersNamed } from '../exceptions/exception-words';
import type { Pill } from '../operations/handling-units';
import { formatMoney } from '../settlement/money';
import type { CodSubledgerRecord, SubledgerPositionBalances } from './api';

// 一本代收账怎么认、钱压在哪一处、一共代收了多少。

export const collectionPage = 'cod-ledger';

type Keyed = Pick<CodSubledgerRecord, 'customer' | 'legalEntity' | 'currency' | 'channel'>;
const between = '\0';
/** 客户、责任法人、币种、代收渠道四样齐了才是一本账。 */
export const ledgerKey = ({ customer, legalEntity, currency, channel }: Keyed): string => [customer, legalEntity, currency, channel].join(between);
export function ledgerOf(key: string): Keyed | null {
  const [customer, legalEntity, currency, channel, ...rest] = key.split(between);
  return customer && legalEntity && currency && channel && !rest.length ? { customer, legalEntity, currency, channel } : null;
}

export interface CollectionPlace {
  /** 打开哪一本的右栏。 */
  open: string;
}
export const collectionPlaceOf = (hash: string): CollectionPlace => ({ open: hashQueryValue(hash, 'open') });
/** 地址上不留点开的那一本；检索词与保存的视图留着。 */
export const settledHash = (hash: string): string => hashWithQueryValue(hash, 'open', '');

type Position = keyof SubledgerPositionBalances;
/** 钱可能在的几处，照它走的先后。头四处总摆着，后几处有钱才摆。 */
export const positions: readonly { at: Position; label: string; note: string; always?: true }[] = [
  { at: 'inTransitAtChannel', label: '渠道在途', note: '渠道代收了，还没回款给我们', always: true },
  { at: 'awaitingAllocation', label: '待清分', note: '回款到了，还没分到客户名下', always: true },
  { at: 'payableToCustomer', label: '应付客户', note: '分到客户名下了，还没汇给客户', always: true },
  { at: 'remitted', label: '已汇付', note: '照回汇批次记了汇给客户的', always: true },
  { at: 'shortfall', label: '短款', note: '渠道少回的，登了差异' },
  { at: 'surplus', label: '溢款', note: '渠道多回的，登了差异，还没定归谁' },
  { at: 'offsetApplied', label: '已抵扣', note: '照协议从回款里扣下的，不付给客户' },
];
const minor = (amount: string): bigint => (/^-?\d+$/.test(amount) ? BigInt(amount) : 0n);
const zero = BigInt(0);

/** 一共代收了多少：钱只会从一处挪到另一处，各处加起来就是收进来的。 */
export const collectedOf = ({ balances }: Pick<CodSubledgerRecord, 'balances'>): string => positions.reduce((sum, { at }) => sum + minor(balances[at]), zero).toString();

/** 眼下压在哪一处；几处都压着时先说离客户最近的。 */
const pressing: readonly { at: Position; pill: Pill }[] = [
  { at: 'payableToCustomer', pill: { label: '该汇给客户', tone: 'warn' } },
  { at: 'awaitingAllocation', pill: { label: '回款待清分', tone: 'warn' } },
  { at: 'surplus', pill: { label: '溢款没定归谁', tone: 'warn' } },
  { at: 'shortfall', pill: { label: '渠道少回了', tone: 'warn' } },
  { at: 'inTransitAtChannel', pill: { label: '等渠道回款', tone: 'info' } },
];
export function standingOf({ balances, postingCount, currency, remittanceBatches }: Pick<CodSubledgerRecord, 'balances' | 'postingCount' | 'currency' | 'remittanceBatches'>): { pill: Pill; note: string } {
  const broken = positions.find(({ at }) => minor(balances[at]) < zero);
  if (broken) return { pill: { label: '账对不上', tone: 'bad' }, note: `${broken.label}成了负数，请系统管理员查这本账的记账` };
  if (!postingCount) return { pill: { label: '还没有代收', tone: 'muted' }, note: '账开好了，还没有记过账' };
  const held = pressing.filter(({ at }) => minor(balances[at]) > zero);
  // 记进「已汇付」先于请付款：批次还停在归集好的那一步，钱就还在我们手里。每批多少钱读口不给，只说几批。
  const waiting = minor(balances.remitted) > zero ? remittanceBatches.filter(({ state }) => state === 'COLLECTED').length : 0;
  const unpaid = `${waiting} 批归集好了，还没请付款`;
  if (waiting && held[0]?.at !== 'payableToCustomer') return { pill: { label: '批次没交出去', tone: 'warn' }, note: unpaid };
  if (!held.length) return { pill: { label: '没有压着的钱', tone: 'good' }, note: minor(balances.remitted) > zero ? '汇给客户的都请过付款了' : '' };
  return { pill: held[0].pill, note: [formatMoney(balances[held[0].at], currency), waiting ? unpaid : ''].filter(Boolean).join('，') };
}

/** 短款与溢款合成一格，说清是少回还是多回。 */
export const differenceText = ({ balances, currency }: Pick<CodSubledgerRecord, 'balances' | 'currency'>): string =>
  [minor(balances.shortfall) ? `短 ${formatMoney(balances.shortfall, '', currency)}` : '', minor(balances.surplus) ? `溢 ${formatMoney(balances.surplus, '', currency)}` : ''].filter(Boolean).join('，');

/** 屏上写的客户、我方公司、代收渠道都是名称：认出来的几个点名去问，连同原词命中的编号、币种与依据，哪一样对上都算。 */
export function searchOf(term: string, ...books: readonly ReadonlyMap<string, string>[]): { q?: string; filters?: Readonly<Record<string, readonly string[]>> } {
  const word = term.trim();
  if (!word) return {};
  const named = [...new Set(books.flatMap((names) => customersNamed(word, names)))];
  return { q: word, ...(named.length ? { filters: { named } } : {}) };
}
