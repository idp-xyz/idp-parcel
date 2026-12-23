// 「价格表」要读的四本：价卡、草稿、供应商协议、客户合同。后两本归参与方，没有授权看的人照样看得到价卡，只是说不出谁在用。
import { useEffect, useMemo, useRef, useState } from 'react';
import { loaderKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { everyContract, useKept } from '../party/use-party-network';
import { everyPriceCard, everySupplierAgreement, readWholeRegister } from '../party/whole-register';
import { listPriceCardDrafts, type PriceCardDraftRow } from './api';
import { priceBookOf, type PriceBook } from './price-book';
import { pricingAnswersDomain } from './pricing-writes';

export const everyPriceDraft = (): Promise<ApiResult<PriceCardDraftRow[]>> => readWholeRegister((after) => listPriceCardDrafts({ pageSize: 200 }, after), (body) => body.drafts);

export function usePriceBook() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  const cards = useKept(everyPriceCard, { key: loaderKey(pricingAnswersDomain, everyPriceCard) });
  const drafts = useKept(everyPriceDraft, { key: loaderKey(pricingAnswersDomain, everyPriceDraft) });
  const agreements = useKept(everySupplierAgreement);
  const contracts = useKept(everyContract);
  const all = [cards, drafts, agreements, contracts];
  const settled = all.every((q) => q.answer !== null);
  const reading = all.some((q) => q.query.fetching);
  // 几本先后读回，读的途中先用上一份，免得行跳来跳去。
  const last = useRef<PriceBook | null>(null);
  const book = useMemo(() => {
    if (!cards.body || !settled) return null;
    if (reading && last.current) return last.current;
    return priceBookOf({ cards: cards.body, drafts: drafts.body ?? [], agreements: agreements.body, contracts: contracts.body }, Date.now());
  }, [cards.body, drafts.body, agreements.body, contracts.body, settled, reading, now]);
  last.current = book;
  const missed = (kind: string) => !['outcome', 'notGranted'].includes(kind);
  return {
    book,
    now,
    /** 协议、合同、没发布的几本读到了没有。 */
    known: { agreements: agreements.body !== null, contracts: contracts.body !== null, drafts: drafts.body !== null },
    cards: cards.body ?? [],
    drafts: drafts.body ?? [],
    blocked: cards.answer && cards.answer.kind !== 'outcome' ? cards.answer : null,
    stale: all.some((q) => q.stale),
    /** 哪几本没读到：相关的几项说不准。 */
    unread: [
      ...(drafts.answer && missed(drafts.answer.kind) ? ['草稿'] : []),
      ...(agreements.answer && missed(agreements.answer.kind) ? ['供应商协议'] : []),
      ...(contracts.answer && missed(contracts.answer.kind) ? ['客户合同'] : []),
    ],
    refreshing: reading,
    failed: all.map((q) => q.query.answer).find((a) => a !== null && missed(a.kind)) ?? null,
    refresh: () => {
      for (const q of all) q.query.retry();
      setNow(Date.now());
    },
  };
}
