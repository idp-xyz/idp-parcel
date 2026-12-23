// 「网络与网点」要读的：七册整本（旧版也要，改出新版接着它的版本号排），线路上挂的价卡与内部价格政策，和那几张价卡绑没绑分区表。
// 网络七册读不到整页不出；价格那边读不到只是成本说不准。
import { useEffect, useMemo, useRef, useState } from 'react';
import { loaderKey, useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { commercialPolicyConditions, listCommercialPolicyPage, type PricePolicyRecord } from '../party/api';
import { useKept } from '../party/use-party-network';
import { planRefs } from '../party/agreement-terms';
import { everyPriceCard, everyServiceProduct, everySupplierAgreement, readWholeRegister } from '../party/whole-register';
import { readPriceCardContent, type PriceCardRecord } from '../pricing/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { listNetworkCatalog, networkCatalogConditions, type NetworkCatalogFamily, type NetworkVersionRecord } from './api';
import { cardBindsZoneCatalogue, planOfReference } from './line-legs';
import { networkBookOf, type CostCard, type NetworkBook, type NetworkRecords } from './network-book';

export const networkAnswersDomain = 'network';
export const networkFamilies: readonly NetworkCatalogFamily[] = ['node', 'connection', 'line', 'service-area', 'service-calendar', 'availability-adjustment', 'route-strategy'];

export async function everyNetworkVersion(): Promise<ApiResult<NetworkRecords>> {
  const answers = await Promise.all(networkFamilies.map((family) => readWholeRegister((after) => listNetworkCatalog(networkCatalogConditions(family, { pageSize: 200 }), after), (body) => body.versions)));
  const records: Partial<Record<NetworkCatalogFamily, readonly NetworkVersionRecord[]>> = {};
  for (const [i, answer] of answers.entries()) {
    if (answer.kind !== 'outcome') return answer;
    records[networkFamilies[i]] = answer.body;
  }
  return { kind: 'outcome', status: 200, body: records as NetworkRecords };
}
export const everyPricePolicy = (): Promise<ApiResult<PricePolicyRecord[]>> => readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions('PRICE_POLICY', { pageSize: 200 }), after), (body) => (body.kind === 'PRICE_POLICY' ? body.policies : []));

/** 引用「方案/版本」→ 绑没绑分区表。读不回的不在表里：不替人断言要登区域。 */
export async function zonedCards(references: readonly string[]): Promise<ApiResult<ReadonlyMap<string, boolean>>> {
  const found = new Map<string, boolean>();
  await Promise.all(
    references.map(async (reference) => {
      const plan = planOfReference(reference);
      const answer = plan && (await readPriceCardContent(plan.planId, plan.planVersion));
      if (answer?.kind === 'outcome' && answer.body.outcome === 'PRICE_CARD_CONTENT_FOUND') found.set(reference, cardBindsZoneCatalogue(answer.body.document));
    }),
  );
  return { kind: 'outcome', status: 200, body: found };
}

/** 一段成本背后是哪张价卡：供应商的价直接写着，内部价格政策绑着一张。 */
export function cardBehind(kind: string, reference: string, policies: readonly PricePolicyRecord[] | null): string | undefined {
  if (kind !== 'INTERNAL_POLICY') return reference;
  // 政策绑的方案写「编号@版本」，线路上写「编号/版本」。
  return policies?.find((p) => `${p.objectId}/${p.version}` === reference)?.planRef.replace('@', '/');
}
export const cardReference = (card: Pick<PriceCardRecord, 'planId' | 'planVersion'>) => `${card.planId}/${card.planVersion}`;

/** 一段成本所引的那张价此刻算不算得出。让位、退役了的价卡照旧取价，只有到期和没到日子的取不了。 */
export function costCardsOf(cards: readonly PriceCardRecord[] | null, policies: readonly PricePolicyRecord[] | null, zoned: ReadonlyMap<string, boolean> | null) {
  const byReference = new Map((cards ?? []).map((card) => [cardReference(card), card]));
  const byPolicy = new Map((policies ?? []).map((policy) => [`${policy.objectId}/${policy.version}`, policy]));
  /** `at` 是线路那一版要用到它的时刻：排着的线路照它起用那天看。 */
  return (reference: string, kind: string, at: number): CostCard | undefined => {
    if (kind === 'INTERNAL_POLICY') {
      if (!policies) return undefined;
      const policy = byPolicy.get(reference);
      if (!policy) return { trouble: '不在价格政策里' };
      if (policy.status === 'DRAFT') return { trouble: '还没发布' };
      if (policy.direction !== 'INTERNAL') return { trouble: '不是内部价格' };
      return { trouble: policy.effectiveEndsAt && Date.parse(policy.effectiveEndsAt) <= at ? '已经到期' : Date.parse(policy.effectiveStartsAt) > at ? '还没到日子' : '', zoned: zoned?.get(policy.planRef.replace('@', '/')) };
    }
    if (!cards) return undefined;
    const card = byReference.get(reference);
    if (!card) return { trouble: '不在价格表里' };
    if (card.direction !== 'BUY') return { trouble: '不是供应商的价' };
    const ended = !!card.effectiveTo && Date.parse(card.effectiveTo) <= at;
    const left = Date.parse(card.selectionEndsAt ?? '') > at;
    return { trouble: ended ? '已经到期' : Date.parse(card.effectiveFrom) > at ? '还没到日子' : '', ...(card.successorVersion ? (left ? { yields: { to: card.successorVersion, at: card.selectionEndsAt! } } : { successor: card.successorVersion }) : {}), zoned: zoned?.get(reference) };
  };
}

export function useNetworkBook() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  const network = useKept(everyNetworkVersion, { key: loaderKey(networkAnswersDomain, everyNetworkVersion) });
  const cards = useKept(everyPriceCard, { key: loaderKey(pricingAnswersDomain, everyPriceCard) });
  const policies = useKept(everyPricePolicy);
  const products = useKept(everyServiceProduct);
  const agreements = useKept(everySupplierAgreement);
  const references = useMemo(
    () => [...new Set((network.body?.line ?? []).flatMap((row) => (row.costBases ?? []).flatMap((c) => cardBehind(c.kind, c.reference, policies.body) ?? [])))].sort(),
    [network.body, policies.body],
  );
  const zoned = useAnswer([pricingAnswersDomain, 'zoned-cards', ...references], () => zonedCards(references), { enabled: references.length > 0 }).answer;
  const bound = zoned?.kind === 'outcome' ? zoned.body : null;
  const own = [network, cards, policies, products, agreements];
  const settled = own.every((q) => q.answer !== null);
  const reading = own.some((q) => q.query.fetching);
  const last = useRef<NetworkBook | null>(null);
  const book = useMemo(() => {
    if (!network.body || !settled) return null;
    // 几册先后读回，读的途中先用上一份，免得行跳来跳去。
    if (reading && last.current) return last.current;
    const at = Date.now();
    return networkBookOf(network.body, costCardsOf(cards.body, policies.body, bound), at);
  }, [network.body, cards.body, policies.body, bound, settled, reading, now]);
  last.current = book;
  const missed = (answer: ApiResult<unknown> | null) => answer !== null && answer.kind !== 'outcome' && answer.kind !== 'notGranted';
  return {
    book,
    now,
    cards: cards.body,
    policies: policies.body,
    products: products.body,
    /** 价卡方案编号 → 和哪几家供应商的协议约定了它。 */
    suppliers: useMemo(() => {
      const found = new Map<string, Set<string>>();
      for (const { supplier, ...agreement } of agreements.body ?? []) {
        if (!supplier) continue;
        for (const ref of planRefs({ supplier, ...agreement })) {
          const plan = ref.split('@')[0];
          found.set(plan, (found.get(plan) ?? new Set()).add(supplier));
        }
      }
      return found;
    }, [agreements.body]),
    blocked: network.answer && network.answer.kind !== 'outcome' ? network.answer : null,
    stale: own.some((q) => q.stale),
    /** 哪几册没读到：成本算不算得出说不准。 */
    unread: [...(cards.answer && !cards.body ? ['价格表'] : []), ...(policies.answer && !policies.body ? ['内部价格政策'] : [])],
    refreshing: reading,
    failed: own.map((q) => q.query.answer).find((a) => missed(a)) ?? null,
    refresh: () => {
      for (const q of own) q.query.retry();
      setNow(Date.now());
    },
  };
}
export type NetworkData = ReturnType<typeof useNetworkBook>;
