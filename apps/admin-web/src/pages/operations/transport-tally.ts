import { readingOf, segmentAwaitingClosureTally, totalOf, type QueueReading } from '../my-work/work-queues';
import { listSegmentAutoClosureRules, segmentAutoClosureStateOf } from './segment-auto-closure';
import { listSegmentRecords, segmentConditions } from './segment-records';
import type { DeliveryTask, TransportTask } from './transport-address';
import { deliveryStep, segmentQueue } from './transport-queues';
import { listDeliveryStandings, listUncosted } from './transport-registers';

/** 工作台上运输的一队：几段（件）、最久的等了多久，和页上的胶囊同一份。 */
export async function readTransportQueue(task: TransportTask): Promise<QueueReading> {
  switch (task) {
    case 'adopt':
      return readingOf(await listSegmentRecords(segmentConditions('actual-fulfillment-segment', { sort: 'establishedAt', filters: segmentQueue('adopt', false) })), (body) => ({ total: totalOf(body, body.segments), since: body.segments.map((row) => row.establishedAt), oldestInHand: true as const }));
    case 'close': {
      const rules = await listSegmentAutoClosureRules();
      // 不知道系统自己关不关，就不知道有几段要人关：照没读到说，不把到时自己会关的数进来。
      if (rules.kind !== 'outcome') return readingOf(rules, () => ({ total: 0, since: [] }));
      const closesByItself = segmentAutoClosureStateOf(rules).quietHours !== undefined;
      // 段册没有「待关起点」这一可排维（没有离场的段那一格是空的），按开始时间正序是最接近的：先开始的段大体也先走完。
      return readingOf(await listSegmentRecords(segmentConditions('actual-fulfillment-segment', { sort: 'establishedAt', filters: segmentQueue('close', closesByItself) })), segmentAwaitingClosureTally);
    }
    case 'uncosted':
      return readingOf(await listUncosted({ sort: 'endedAt' }), (body) => ({ total: totalOf(body, body.unformed), since: body.unformed.map((row) => row.endedAt), oldestInHand: true as const }));
    default:
      return readingOf(await listDeliveryStandings({ sort: 'waitingSince', filters: { nextStep: [deliveryStep[task satisfies DeliveryTask]] } }), (body) => ({ total: totalOf(body, body.goods), since: body.goods.map((row) => row.waitingSince), oldestInHand: true as const }));
  }
}
