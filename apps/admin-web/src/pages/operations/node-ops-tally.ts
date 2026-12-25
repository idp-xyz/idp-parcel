import { readingOf, totalOf, type QueueReading } from '../my-work/work-queues';
import { listDeliveryHandoverNotes } from './delivery-scope-api';
import { listHandlingUnits, taskStep } from './handling-units';
import type { NodeOpsTask } from './node-ops-address';
import { noteConditions } from './node-ops-queues';

/** 工作台上网点作业的一队：几件（张）、最久的等了多久。数的是人看得见的那几家客户的，和页上的胶囊同一份。 */
export async function readNodeOpsQueue(task: NodeOpsTask): Promise<QueueReading> {
  if (task === 'confirm')
    return readingOf(await listDeliveryHandoverNotes(noteConditions('', { awaiting: true, node: '', sort: 'openedAt' })), (body) => ({ total: totalOf(body, body.handoverNotes), since: body.handoverNotes.map((note) => note.openedAt), oldestInHand: true as const }));
  return readingOf(await listHandlingUnits({ sort: 'waitingSince', filters: { nextStep: [taskStep[task]] } }), (body) => ({ total: totalOf(body, body.units), since: body.units.map((unit) => unit.waitingSince), oldestInHand: true as const }));
}
