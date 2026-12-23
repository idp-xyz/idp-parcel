// 产品与渠道要把几本册整本对起来：哪个产品能走这个渠道、凭哪笔授权、有没有在用的协议。只取第一页会把页外的当成没有——那样的
// 「还差账号授权」是错话，按它去登的编号也会与页外的撞上——所以逐页读到末页；哪一页答不出，整本照那一页的答复算没读到。
//
// 每本册一个模块级函数：取数层的缓存按读函数本身认，几处共用同一份。

import type { ApiResult } from '../catalogue-api';
import type { CataloguePage } from '../catalogue-query';
import { listPriceCards, type PriceCardRecord } from '../pricing/api';
import {
  listChannelAccountUses,
  listChannelProducts,
  listProductChannelMappings,
  listServiceProducts,
  listSupplierAgreements,
  type ChannelAccountUseRecord,
  type ChannelProductRecord,
  type ProductChannelMappingRecord,
  type ServiceProductRecord,
  type SupplierAgreementRecord,
} from './api';
import { listOpenPublicationDrafts, type PublicationDraftRecord } from './publication-draft-api';

const fullPage = { pageSize: 200 } as const;
/** 防一本册大到读不完。 */


export async function readWholeRegister<Body extends { page?: CataloguePage }, Row>(
  load: (after: string | null) => Promise<ApiResult<Body>>,
  rowsOf: (body: Body) => readonly Row[],
): Promise<ApiResult<Row[]>> {
  const rows: Row[] = [];
  let after: string | null = null;
  const seen = new Set<string>();
  // 不能把截断的目录误报成完整目录，否则会漏掉后续页的供货资格或价卡。
  for (;;) {
    const answer: ApiResult<Body> = await load(after);
    if (answer.kind !== 'outcome') return answer;
    rows.push(...rowsOf(answer.body));
    after = answer.body.page?.next ?? null;
    if (after === null) break;
    if (seen.has(after)) return {kind:'transport',message:'目录分页游标重复，请刷新后重试。'};
    seen.add(after);
  }
  return { kind: 'outcome', status: 200, body: rows };
}

export const everyChannelProduct = (): Promise<ApiResult<ChannelProductRecord[]>> =>
  readWholeRegister((after) => listChannelProducts(fullPage, after), (body) => body.channelProducts);

export const everyProductChannelMapping = (): Promise<ApiResult<ProductChannelMappingRecord[]>> =>
  readWholeRegister((after) => listProductChannelMappings(fullPage, after), (body) => body.mappings);

export const everyChannelAccountUse = (): Promise<ApiResult<ChannelAccountUseRecord[]>> =>
  readWholeRegister((after) => listChannelAccountUses(fullPage, after), (body) => body.channelAccountUses);

/** 各类没发布的稿合起来读一遍。 */
export const everyOpenDraft = (): Promise<ApiResult<PublicationDraftRecord[]>> =>
  readWholeRegister((after) => listOpenPublicationDrafts(fullPage, after), (body) => body.drafts);

export const everyServiceProduct = (): Promise<ApiResult<ServiceProductRecord[]>> =>
  readWholeRegister((after) => listServiceProducts(fullPage, after), (body) => body.products);

export const everySupplierAgreement = (): Promise<ApiResult<SupplierAgreementRecord[]>> =>
  readWholeRegister((after) => listSupplierAgreements(fullPage, after), (body) => body.agreements);

/** 还没了结的供应商协议审批稿。 */
export const everyPendingAgreement = (): Promise<ApiResult<PublicationDraftRecord[]>> =>
  readWholeRegister((after) => listOpenPublicationDrafts({ pageSize: 200 }, after), (body) => body.drafts.filter((d) => d.kind === 'SUPPLIER_AGREEMENT'));

export const everyPriceCard = (): Promise<ApiResult<PriceCardRecord[]>> =>
  readWholeRegister((after) => listPriceCards(fullPage, after), (body) => body.cards);
