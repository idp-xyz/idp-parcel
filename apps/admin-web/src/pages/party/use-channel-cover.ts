// 「产品与渠道」要读的：产品与渠道两册，出一张面单要对起来的几本，还在审批的几份产品稿，和单位的简称与标志。写口答完参与方整域
// 作废，这几册自己重读，页面跟着变。
import { useEffect, useMemo, useRef, useState } from 'react';
import { loaderKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { listChannelSelectionSourcings } from '../channel-selection/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { channelCoverOf, productDraftOf, type ChannelCover, type ProductDraft } from './channel-cover';
import { validityWindow } from './party-directory';
import { bookOf } from './party-network';
import { partyAnswersDomain } from './party-writes';
import { listOpenPublicationDrafts, readPublicationDraft } from './publication-draft-api';
import { everyLegalEntity } from './use-agreement-data';
import { everyParty, useKept } from './use-party-network';
import { everyChannelAccountUse, everyChannelProduct, everyPriceCard, everyProductChannelMapping, everyServiceProduct, everySupplierAgreement, readWholeRegister } from './whole-register';

/** 待批准发布的列表不带正文，名称与形态要逐份读；哪一份没读到，就当它正文读不出来。 */
async function everyPendingProduct(): Promise<ApiResult<ProductDraft[]>> {
  const listed = await readWholeRegister((after) => listOpenPublicationDrafts({ pageSize: 200 }, after), (body) => body.drafts.filter((d) => d.kind === 'SERVICE_PRODUCT'));
  if (listed.kind !== 'outcome') return listed;
  const drafts = await Promise.all(
    listed.body.map(async (record) => {
      const answer = await readPublicationDraft(record.kind, record.objectId, record.version);
      return productDraftOf(record, answer.kind === 'outcome' ? answer.body.draft?.content : undefined);
    }),
  );
  return { ...listed, body: drafts };
}

export function useChannelCover(scopes: ReadonlyMap<string, string>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  // 单位册连同证照到期一起读，与往来单位那一页共用一份；过了零点换一把键。
  const dates = validityWindow(new Date(now));
  const products = useKept(everyServiceProduct);
  const channels = useKept(everyChannelProduct);
  const mappings = useKept(everyProductChannelMapping);
  const uses = useKept(everyChannelAccountUse);
  const agreements = useKept(everySupplierAgreement);
  const cards = useKept(everyPriceCard, { key: loaderKey(pricingAnswersDomain, everyPriceCard) });
  const sourcings = useKept(listChannelSelectionSourcings);
  const drafts = useKept(everyPendingProduct);
  const parties = useKept(() => everyParty(dates), { key: [partyAnswersDomain, 'directory', dates] });
  const entities = useKept(everyLegalEntity);
  const required = [products, channels];
  const others = [mappings, uses, agreements, cards, sourcings, drafts, parties, entities];
  const all = [...required, ...others];
  const settled = others.every((q) => q.answer !== null);
  // 几册先后读回，每回一册算一遍会让页面跳几下：读的途中先用上一份。
  const reading = all.some((q) => q.query.fetching);
  const last = useRef<ChannelCover | null>(null);
  const cover = useMemo(() => {
    if (!products.body || !channels.body || !settled) return null;
    if (reading && last.current) return last.current;
    const book = bookOf({ parties: parties.body ?? [], relations: [], entities: entities.body ?? [], accounts: null, contracts: null, keys: null, agreements: null, uses: null, contacts: null }, Date.now());
    return channelCoverOf({
      registers: { products: products.body, channels: channels.body, mappings: mappings.body, uses: uses.body, agreements: agreements.body, cards: cards.body, sourcings: sourcings.body?.rows ?? null },
      drafts: drafts.body ?? [],
      book,
      scopes,
    });
  }, [products.body, channels.body, mappings.body, uses.body, agreements.body, cards.body, sourcings.body, drafts.body, parties.body, entities.body, settled, reading, now, scopes]);
  last.current = cover;
  const missed = (kind: string) => !['outcome', 'notGranted'].includes(kind);
  return {
    cover,
    /** 往来单位与公司主体两册的原样，表单里挑单位、挑公司用；没读到是 null。 */
    parties: parties.body,
    entities: entities.body,
    /** 列表里能单独没读到的两本。 */
    answers: { mappings: mappings.answer, uses: uses.answer },
    blocked: required.map((q) => q.answer).find((a) => a !== null && a.kind !== 'outcome') ?? null,
    stale: all.some((q) => q.stale),
    /** 有几册没读到，相关的几项说不准。没有授权看的不算：价格表、审批稿本来就轮不到这个人看。 */
    unread: others.some((q) => q.answer !== null && missed(q.answer.kind)),
    refreshing: reading,
    failed: all.map((q) => q.query.answer).find((a) => a !== null && missed(a.kind)) ?? null,
    refresh: () => {
      for (const q of all) q.query.retry();
      setNow(Date.now());
    },
  };
}
