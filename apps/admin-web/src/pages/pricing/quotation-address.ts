// 「报价发出」的地址：`?quotation=` 打开一条报价，`?card=` 带着一张售价卡过来报给客户，`?customer=` 带着一家客户过来。认下以后
// 地址恢复成平时的样子，只留检索词。零依赖，node:test 直接跑。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

const page = '#/quotation-sends';
const asks = { quotation: 'quotation', card: 'card', customer: 'customer' } as const;

export type QuotationAsk = { open: 'quotation'; id: string } | { open: 'send'; card: string; customer: string };

export const quotationHash = (quotationId: string) => hashWithQueryValue(page, asks.quotation, quotationId);
/** `card` 是 `编号@版本`。 */
export const sendQuotationHash = ({ card = '', customer = '' }: { card?: string; customer?: string }) => hashWithQueryValue(hashWithQueryValue(page, asks.card, card), asks.customer, customer);

export function quotationAskOf(hash: string): QuotationAsk | null {
  const [id, card, customer] = [asks.quotation, asks.card, asks.customer].map((key) => hashQueryValue(hash, key).trim());
  if (id) return { open: 'quotation', id };
  return card || customer ? { open: 'send', card, customer } : null;
}

export const quotationPlainHash = (hash: string) => Object.values(asks).reduce((next, key) => hashWithQueryValue(next, key, ''), hash);
