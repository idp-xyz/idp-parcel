import { useMemo, useRef } from 'react';
import { invalidateAnswers, loaderKey, useAnswer, type AnswerKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { listChannelSelectionSourcings } from '../channel-selection/api';
import { listResolutionKeys } from '../party/api';
import { useCommercialNameDirectory } from '../party/RefLink';
import { everyLegalEntity } from '../party/use-agreement-data';
import { useKept } from '../party/use-party-network';
import { everyChannelAccountUse, everyChannelProduct, everyPriceCard, everyProductChannelMapping, everyServiceProduct, everySupplierAgreement } from '../party/whole-register';
import { listLabelChannelEndpoints, listLabelManifests } from './api';
import { latestOf } from './label-routes';

// 面单页各处都要的几册：渠道叫什么、哪个账号接了接口；和只在挑渠道、定渠道时才读的几册。

/** 渠道、供应商、业务范围各叫什么；查不到的答编号。 */
export function useLabelNames() {
  const { parties, scopes, serviceProducts, legalEntities } = useCommercialNameDirectory();
  const channels = useKept(everyChannelProduct).body;
  return useMemo(() => {
    const byId = new Map<string, string>();
    for (const id of new Set((channels ?? []).map((row) => row.channelProductId))) byId.set(id, latestOf((channels ?? []).filter((row) => row.channelProductId === id))?.name || id);
    return {
      channel: (id: string) => byId.get(id) ?? id,
      party: (id: string) => parties.get(id) ?? legalEntities.get(id) ?? id,
      scope: (id: string) => scopes.get(id) ?? id,
      product: (id: string) => serviceProducts.get(id) ?? id,
    };
  }, [channels, parties, legalEntities, scopes, serviceProducts]);
}
export type LabelNames = ReturnType<typeof useLabelNames>;

const shipmentKey = (load: () => Promise<ApiResult<unknown>>): AnswerKey => loaderKey('shipment-request', load);
export function useEndpoints() {
  const { answer, retry } = useAnswer(shipmentKey(listLabelChannelEndpoints), listLabelChannelEndpoints);
  // 读到过一回的，后来刷新没读到也还照它：当成没接接口，会叫人去渠道手工再买一张。
  const last = useRef(answer?.kind === 'outcome' ? answer.body.rows : null);
  if (answer?.kind === 'outcome') last.current = answer.body.rows;
  const rows = last.current;
  return useMemo(() => ({ answer, retry, rows, connected: (account: string) => rows?.some((row) => row.channelAccount === account) ?? false }), [answer, rows, retry]);
}
export function useManifests(enabled = true) {
  const { answer, retry, fetching } = useAnswer(shipmentKey(listLabelManifests), listLabelManifests, { enabled });
  return { answer, retry, fetching, rows: answer?.kind === 'outcome' ? answer.body.rows : null };
}

/** 挑渠道要对起来的几册；全读回来以前 `ready` 为假。 */
export function useRouteBooks(enabled = true) {
  const sourcings = useKept(listChannelSelectionSourcings, { key: loaderKey('channel-selection', listChannelSelectionSourcings), enabled });
  const channels = useKept(everyChannelProduct, { enabled });
  const uses = useKept(everyChannelAccountUse, { enabled });
  const agreements = useKept(everySupplierAgreement, { enabled });
  const cards = useKept(everyPriceCard, { key: loaderKey('pricing', everyPriceCard), enabled });
  const mappings = useKept(everyProductChannelMapping, { enabled });
  const products = useKept(everyServiceProduct, { enabled });
  const keys = useKept(listResolutionKeys, { enabled });
  const entities = useKept(everyLegalEntity, { enabled });
  const all = { 渠道怎么选: sourcings, 渠道产品: channels, 账号授权: uses, 供应商协议: agreements, 价格表: cards, 产品走哪些渠道: mappings, 服务产品: products, 接单依据: keys, 公司主体: entities };
  const books = useMemo(() => ({ channels: channels.body ?? [], uses: uses.body ?? [], agreements: agreements.body ?? [], cards: cards.body ?? [], entities: entities.body ?? [] }), [channels.body, uses.body, agreements.body, cards.body, entities.body]);
  return {
    books,
    sourcings: sourcings.body?.rows ?? null,
    answer: sourcings.answer,
    mappings: mappings.body,
    products: products.body ?? [],
    keys: keys.body?.keys ?? null,
    ready: Object.values(all).every((book) => book.answer !== null),
    /** 没读到的几册，刷新时没读到、还摆着上一份的也算：走不走得通说不准。 */
    unread: Object.entries(all).flatMap(([name, book]) => (book.stale || (book.answer && book.answer.kind !== 'outcome') ? [name] : [])),
    refreshing: Object.values(all).some((book) => book.query.fetching),
    refresh: () => {
      invalidateAnswers(['channel-selection']);
      for (const book of [channels, uses, agreements, cards, mappings, products, keys, entities]) book.query.retry();
    },
  };
}
