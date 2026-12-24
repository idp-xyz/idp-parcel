// 运单页各队从哪里读、一页答回来变成哪几件事。读函数都是模块级的：useCatalogueCursor 与工作台认的是同一个引用。

import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions, CataloguePage } from '../catalogue-query';
import {
  acceptanceReviewTally,
  authorizedDispositionTally,
  cancellationConflictTally,
  controlReleaseTally,
  postIntakeManualItemTally,
  postIntakeRequestTally,
  readingOf,
  stalledAcceptanceTally,
  stalledObjectTally,
  waitingShipmentTally,
  type QueueReading,
  type QueueTally,
} from '../my-work/work-queues';
import {
  listAcceptanceReviewQueue,
  listAuthorizedDispositionQueue,
  listCancellationOrderConflicts,
  listControlReleaseRefusals,
  listPostIntakeDispositionRequests,
  listPostIntakeManualItems,
  listShipmentRequestViews,
} from './api';
import type { ShipmentTask } from './shipment-address';
import type { Duty } from './shipment-tasks';
import { listStalledAcceptances } from './stalled-acceptance';
import { findStalledObjectsOf, listStalledObjects, type StalledObjectsBody } from './stalled-goods-api';

type Load<Body> = (conditions?: CatalogueConditions, after?: string | null) => Promise<ApiResult<Body>>;
export interface ShipmentQueue {
  load: Load<{ page: CataloguePage }>;
  dutiesOf: (body: unknown) => Duty[];
  tally: (body: unknown) => QueueTally;
}
const queue = <Body extends { page: CataloguePage }>(load: Load<Body>, dutiesOf: (body: Body) => Duty[], tally: (body: Body) => QueueTally): ShipmentQueue => ({
  load,
  dutiesOf: (body) => dutiesOf(body as Body),
  tally: (body) => tally(body as Body),
});

/** 没受理的那两队没有自己的读口，从运单列表按「在等谁」筛，等得久的在前。 */
const waitingFor =
  (waitingOn: string): Load<Extract<Awaited<ReturnType<typeof listShipmentRequestViews>>, { kind: 'outcome' }>['body']> =>
  (conditions, after) =>
    listShipmentRequestViews({ ...conditions, sort: 'submittedAt', filters: { waitingOn: [waitingOn] } }, after);

/** 停在路上那本册只认包裹。认出一票几件的，按这几件找，合成一页。 */
export const parcelsAsked = (parcels: readonly string[]): CatalogueConditions => ({ selectors: { parcels: parcels.join(',') } });
const stalledGoods: Load<StalledObjectsBody> = async (conditions, after) => {
  const parcels = conditions?.selectors?.parcels;
  if (!parcels) return listStalledObjects(conditions, after);
  const answer = await findStalledObjectsOf(parcels.split(','));
  return answer.kind === 'outcome' ? { ...answer, body: { outcome: 'STALLED_OBJECTS_LISTED', objects: answer.body, page: { size: answer.body.length, next: null, total: answer.body.length } } } : answer;
};

export const shipmentQueues: Record<ShipmentTask, ShipmentQueue> = {
  review: queue(listAcceptanceReviewQueue, (body) => body.entries.map((row): Duty => ({ kind: 'review', row })), acceptanceReviewTally),
  restricted: queue(listAuthorizedDispositionQueue, (body) => body.entries.map((row): Duty => ({ kind: 'restricted', row })), authorizedDispositionTally),
  stalled: queue(listStalledAcceptances, (body) => body.entries.map((row): Duty => ({ kind: 'stalled', row })), stalledAcceptanceTally),
  supplement: queue(waitingFor('CUSTOMER_SUPPLEMENT'), (body) => body.requests.map((row): Duty => ({ kind: 'supplement', row })), waitingShipmentTally),
  registration: queue(waitingFor('OPERATOR_REGISTRATION'), (body) => body.requests.map((row): Duty => ({ kind: 'registration', row })), waitingShipmentTally),
  release: queue(listControlReleaseRefusals, (body) => body.refusals.map((row): Duty => ({ kind: 'release', row })), controlReleaseTally),
  stop: queue(listPostIntakeDispositionRequests, (body) => body.requests.map((row): Duty => ({ kind: 'stop', row })), postIntakeRequestTally),
  items: queue(listPostIntakeManualItems, (body) => body.items.map((row): Duty => ({ kind: 'items', row })), postIntakeManualItemTally),
  conflict: queue(listCancellationOrderConflicts, (body) => body.conflicts.map((row): Duty => ({ kind: 'conflict', row })), cancellationConflictTally),
  goods: queue(stalledGoods, (body) => body.objects.map((row): Duty => ({ kind: 'goods', row })), stalledObjectTally),
};

/** 一支队列此刻有几件、最久的等了多久：胶囊与工作台读的是这一份，两处不会对不上。 */
export const readShipmentQueue = async (task: ShipmentTask): Promise<QueueReading> => readingOf(await shipmentQueues[task].load(), shipmentQueues[task].tally);
