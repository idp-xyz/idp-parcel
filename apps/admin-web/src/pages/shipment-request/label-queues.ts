// 面单页等着人动手的三队从哪里读、一页答回来是多少。胶囊上的数、工作台与左栏的件数读的是同一口，不会对不上。

import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions } from '../catalogue-query';
import { listTiedChannelSelectionDecisions, tiedChannelSelectionConditions } from '../channel-selection/api';
import { channelTieTally, readingOf, totalOf, type QueueReading } from '../my-work/work-queues';
import type { ProductChannelMappingRecord } from '../party/api';
import { everyProductChannelMapping } from '../party/whole-register';
import { listLabelTransactions, listUnlabelledShipments } from './api';
import type { LabelTask } from './label-address';
import { awaitingSince, transactionsOf } from './label-book';

/** 渠道还没给结果的三种状态。 */
export const unsettled = ['ESTABLISHED', 'SUBMITTED_TO_CHANNEL', 'RESULT_UNCERTAIN'];
export const awaitingConditions = { filters: { transactionResult: unsettled }, sort: 'establishedAt' };

/** 服务端按产品筛时，没报产品的那几票叫什么。 */
const undeclaredProduct = '*';
/**
 * 要走渠道出面单的是哪几个产品的票：有渠道映射的，和没报产品、要人挑的。一份映射都没有的产品走自己的网络，不用出。
 * 没读到映射时不收窄：宁可多列，不能少列。
 */
export const channelProducts = (mappings: readonly ProductChannelMappingRecord[] | null): Pick<CatalogueConditions, 'filters'> =>
  mappings === null ? {} : { filters: { serviceProduct: [undeclaredProduct, ...new Set(mappings.map((row) => row.productObjectId))].sort() } };
/** 要出面单的票。胶囊、首页待办与列表都从这里读，说的是同一批。 */
export async function listShipmentsToLabel(conditions: CatalogueConditions = {}, after: string | null = null) {
  const mappings = await everyProductChannelMapping();
  return listUnlabelledShipments({ ...conditions, ...channelProducts(mappings.kind === 'outcome' ? mappings.body : null) }, after);
}
/** 同一段检索里，产品没设渠道、因此没列出来的有几票。哪一头没读到就没有这个数。 */
export async function countOffChannel(keyword: string): Promise<ApiResult<{ count: number }>> {
  const conditions = { q: keyword, pageSize: 20 } as const;
  const [all, listed] = await Promise.all([listUnlabelledShipments(conditions), listShipmentsToLabel(conditions)]);
  if (all.kind !== 'outcome') return all;
  if (listed.kind !== 'outcome') return listed;
  return { ...all, body: { count: totalOf(all.body, all.body.entries) - totalOf(listed.body, listed.body.entries) } };
}

export async function readLabelQueue(task: LabelTask): Promise<QueueReading> {
  if (task === 'tied') return readingOf(await listTiedChannelSelectionDecisions(tiedChannelSelectionConditions('awaiting', undefined, { sort: 'decidedAt' })), channelTieTally);
  if (task === 'awaiting') return readingOf(await listLabelTransactions(awaitingConditions), (body) => ({ total: totalOf(body, transactionsOf(body.rows)), since: transactionsOf(body.rows).map(awaitingSince), oldestInHand: true }));
  // 按提交先后排的：先提交的不一定先受理，最久的一票不敢说。
  return readingOf(await listShipmentsToLabel({ sort: 'submittedAt' }), (body) => ({ total: totalOf(body, body.entries), since: body.entries.map((row) => row.acceptedAt) }));
}
export const labelTally = async (task: LabelTask): Promise<ApiResult<QueueReading>> => ({ kind: 'outcome', status: 200, body: await readLabelQueue(task) });
