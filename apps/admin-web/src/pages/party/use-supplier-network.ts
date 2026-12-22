import { useEffect, useMemo, useRef, useState } from 'react';
import { loaderKey, useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import type { BusinessPartyListResponseBody, SupplierAgreementRecord } from './api';
import { partyAnswersDomain } from './party-writes';
import type { PublicationDraftRecord } from './publication-draft-api';
import { useCommercialNameDirectory } from './RefLink';
import { supplyNetworkOf } from './supplier-network';
import { everyLegalEntity, everyParty, everyRelationship } from './use-agreement-data';
import { everyChannelProduct, everyPendingAgreement, everyPriceCard, everySupplierAgreement } from './whole-register';

/**
 * 重读时先留着上一次的答复。拒答的册重读期间是「还没答」，断线的一次会盖掉读到过的内容；照着它们画，整页连同右栏里写了一半的
 * 合作表单会一起卸掉。读到过之后断线只算没刷新成；明确的拒答照常换上去。
 */
function useLastAnswer<T>(answer: ApiResult<T> | null): { answer: ApiResult<T> | null; stale: boolean } {
  const last = useRef(answer);
  const broken = answer?.kind === 'transport' || answer?.kind === 'noAnswer';
  const stale = broken && last.current?.kind === 'outcome';
  if (answer !== null && !stale) last.current = answer;
  return { answer: last.current, stale };
}

const versionKey = (r: { objectId: string; version: string }) => r.objectId + '@' + r.version;
const noStrays: ReadonlySet<string> = new Set();

/**
 * 哪几份已发布的协议还挂着同一版的审批稿。协议与审批稿先后答到，刚发布那一下协议已是新的、审批稿还是旧的，那时对上的不算数：
 * 两本都答完再认，读着的时候沿用上一次认的。
 */
function useStrays(agreements: readonly SupplierAgreementRecord[] | null, drafts: readonly PublicationDraftRecord[] | null, reading: boolean): ReadonlySet<string> {
  const last = useRef(noStrays);
  last.current = useMemo(() => {
    if (reading) return last.current;
    const published = new Set(agreements?.map(versionKey));
    return new Set(drafts?.map(versionKey).filter((key) => published.has(key)));
  }, [agreements, drafts, reading]);
  return last.current;
}

/**
 * 工作台要对着看的七本册。协议、公司主体、往来单位与合作关系缺一本就说不清谁和谁签了什么，任一本没读到整页不画；
 * 审批稿、价格表与渠道产品没读到时照画，由 supplier-network.ts 把那几格写成没核对。键与签约表单、协议详情同一份，共用缓存。
 */
export function useSupplierNetwork() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  const agreements = useAnswer([partyAnswersDomain, 'supplier-agreement-versions'], everySupplierAgreement, { fresh: true });
  const pending = useAnswer([partyAnswersDomain, 'pending-supplier-agreements'], everyPendingAgreement, { fresh: true });
  const entities = useAnswer(loaderKey(partyAnswersDomain, everyLegalEntity), everyLegalEntity, { fresh: true });
  const parties = useAnswer(loaderKey(partyAnswersDomain, everyParty), everyParty, { fresh: true });
  const relations = useAnswer(loaderKey(partyAnswersDomain, everyRelationship), everyRelationship, { fresh: true });
  const cards = useAnswer(loaderKey(pricingAnswersDomain, everyPriceCard), everyPriceCard, { fresh: true });
  const channels = useAnswer(loaderKey(partyAnswersDomain, everyChannelProduct), everyChannelProduct);
  const { scopes, references } = useCommercialNameDirectory();

  const queries = [agreements, entities, parties, relations, pending, cards, channels];
  const held = {
    agreements: useLastAnswer(agreements.answer),
    entities: useLastAnswer(entities.answer),
    parties: useLastAnswer(parties.answer),
    relations: useLastAnswer(relations.answer),
    pending: useLastAnswer(pending.answer),
    cards: useLastAnswer(cards.answer),
    channels: useLastAnswer(channels.answer),
  };
  const required = [held.agreements, held.entities, held.parties, held.relations];
  const others = [held.pending, held.cards, held.channels];
  const body = <T,>(answer: ApiResult<T[]> | null): T[] | null => (answer?.kind === 'outcome' ? answer.body : null);
  const settled = others.every((q) => q.answer !== null);
  const strays = useStrays(body(held.agreements.answer), body(held.pending.answer), agreements.pending || pending.pending);

  const network = useMemo(() => {
    const [a, e, p, r] = [body(held.agreements.answer), body(held.entities.answer), body(held.parties.answer), body(held.relations.answer)];
    // 三本旁册还没答时先不画：先画会把「没核对」闪成「缺」，人刚要看就变了。
    if (!a || !e || !p || !r || !settled) return null;
    const published = new Set(a.map(versionKey));
    const drafts = (body(held.pending.answer) ?? []).filter((d) => !published.has(versionKey(d)) || strays.has(versionKey(d)));
    return supplyNetworkOf(
      { agreements: a, drafts, directory: { entities: e, parties: p, relations: r }, cards: body(held.cards.answer), channels: body(held.channels.answer), scopes },
      now,
    );
  }, [held.agreements.answer, held.entities.answer, held.parties.answer, held.relations.answer, held.pending.answer, held.cards.answer, held.channels.answer, scopes, settled, strays, now]);

  // 合作关系表单要的是列表读口那一种答复。
  const partyList = useMemo((): ApiResult<BusinessPartyListResponseBody> | null => {
    const answer = held.parties.answer;
    if (answer?.kind !== 'outcome') return answer;
    return { ...answer, body: { outcome: 'BUSINESS_PARTIES_LISTED', parties: answer.body, page: {} as BusinessPartyListResponseBody['page'] } };
  }, [held.parties.answer]);

  return {
    network,
    now,
    /** 必读的几本里第一本没读到的，页面据它说原因；都读到了是 null。 */
    blocked: required.map((q) => q.answer).find((answer) => answer !== null && answer.kind !== 'outcome') ?? null,
    loading: !network,
    /** 这一次没刷新成，画的还是上一次读到的。 */
    stale: [...required, ...others].some((h) => h.stale),
    agreements: body(held.agreements.answer) ?? [],
    drafts: body(held.pending.answer) ?? [],
    draftsUnread: held.pending.answer !== null && held.pending.answer.kind !== 'outcome',
    relations: body(held.relations.answer),
    cards: body(held.cards.answer),
    partyList,
    references,
    refreshing: queries.some((q) => q.pending),
    refresh: () => {
      for (const q of queries) q.retry();
      setNow(Date.now());
    },
  };
}
export type SupplierNetworkData = ReturnType<typeof useSupplierNetwork>;
