// 「报价发出」要读的：报价那一册，客户办到哪一步的那几册，价卡和还没发布的草稿，还在审批的合同稿。报价读不到整页不出；别的读不到，
// 只是接受以后还差哪一步说不出来。
import { useEffect, useMemo, useRef, useState } from 'react';
import { loaderKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { everyPendingContract } from '../party/use-customer-cover';
import { useKept, useParties } from '../party/use-party-network';
import { everyPriceCard, readWholeRegister } from '../party/whole-register';
import { pricingAnswersDomain } from './pricing-writes';
import { listQuotationSends, quotationAnswersDomain, type QuotationListItem } from './quotation-api';
import { quoteBookOf, type QuoteBook } from './quote-book';
import { everyPriceDraft } from './use-price-book';

const everyQuotation = (): Promise<ApiResult<QuotationListItem[]>> => readWholeRegister((after) => listQuotationSends({ pageSize: 200 }, after), (body) => body.items);

export function useQuoteBook() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  const quotes = useKept(everyQuotation, { key: loaderKey(quotationAnswersDomain, everyQuotation) });
  const parties = useParties('customers');
  const cards = useKept(everyPriceCard, { key: loaderKey(pricingAnswersDomain, everyPriceCard) });
  const drafts = useKept(everyPriceDraft, { key: loaderKey(pricingAnswersDomain, everyPriceDraft) });
  const pending = useKept(everyPendingContract);
  const own = [quotes, cards, drafts, pending];
  const settled = own.every((q) => q.answer !== null) && (parties.book !== null || parties.blocked !== null);
  const reading = parties.refreshing || own.some((q) => q.query.fetching);
  // 几册先后读回，读的途中先用上一份，免得行跳来跳去。
  const last = useRef<QuoteBook | null>(null);
  const book = useMemo(() => {
    if (!quotes.body || !settled) return null;
    if (reading && last.current) return last.current;
    return quoteBookOf({ quotes: quotes.body, book: parties.book, cards: cards.body, drafts: drafts.body, pending: pending.body }, Date.now());
  }, [quotes.body, parties.book, cards.body, drafts.body, pending.body, settled, reading, now]);
  last.current = book;
  const missed = (answer: ApiResult<unknown> | null) => answer !== null && answer.kind !== 'outcome' && answer.kind !== 'notGranted';
  return {
    book,
    parties: parties.book,
    now,
    blocked: quotes.answer && quotes.answer.kind !== 'outcome' ? quotes.answer : null,
    stale: parties.stale || own.some((q) => q.stale),
    /** 哪几册没读到：接受以后还差哪一步说不准。 */
    unread: [
      ...(parties.blocked || parties.unread ? ['客户与合同'] : []),
      ...(missed(cards.answer) ? ['价格表'] : []),
      ...(missed(drafts.answer) ? ['还没发布的价格'] : []),
      ...(missed(pending.answer) ? ['审批中的合同'] : []),
    ],
    refreshing: reading,
    failed: own.map((q) => q.query.answer).find((a) => missed(a)) ?? parties.failed,
    refresh: () => {
      for (const q of own) q.query.retry();
      parties.refresh();
      setNow(Date.now());
    },
  };
}
export type QuoteData = ReturnType<typeof useQuoteBook>;
