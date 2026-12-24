// 路线规划页等着人动手的四队从哪里读、一页答回来是多少。胶囊上的数、工作台与左栏的件数读的是同一口，不会对不上。

import { readingOf, totalOf, type QueueReading } from '../my-work/work-queues';
import { listParcelRouteStandings } from './api';
import type { RouteTask } from './route-address';
import { taskStanding } from './route-standing';

/** 按等了多久取，头一件就是最久的。 */
export async function readRouteQueue(task: RouteTask): Promise<QueueReading> {
  const answer = await listParcelRouteStandings({ sort: 'waitingSince', filters: { standing: [taskStanding[task]] } });
  return readingOf(answer, (body) => ({ total: totalOf(body, body.standings), since: body.standings.map((row) => row.waitingSince), oldestInHand: true as const }));
}
