// 网点作业页的地址：哪一种看法、哪一队、哪一样。工作台在入口块里就要用，别的都不引。

import { hashWithQueryValue } from '../../templates/address-query';

export const nodeOpsPage = 'node-operations-review';

export const nodeOpsShows = ['units', 'notes', 'bags', 'weights'] as const;
export type NodeOpsShow = (typeof nodeOpsShows)[number];

/** 收到的货里等着人动手的三队：号码对上好几件等人指定的、认不出是谁的、在网点还没称重的。 */
export const unitTasks = ['designate', 'identify', 'weigh'] as const;
export type UnitTask = (typeof unitTasks)[number];
/** 送货单里等着人确认是替谁送的那一队，和上面三队摆在一条上。 */
export const nodeOpsTasks = [...unitTasks, 'confirm'] as const;
export type NodeOpsTask = (typeof nodeOpsTasks)[number];

/** 送货单那种看法里的预报那一段，地址上单叫得出名字。 */
export const advicesShow = 'advices';
export interface NodeOpsPlace {
  show?: NodeOpsShow | typeof advicesShow;
  task?: NodeOpsTask;
  keyword?: string;
  /** 打开这一样的右栏：货的内部标签、送货单的编号、袋子的编号。 */
  open?: string;
}
/** 点名一队就是到它所在的那种看法。 */
export const showOfTask = (task: NodeOpsTask): NodeOpsShow => (task === 'confirm' ? 'notes' : 'units');
export function nodeOpsHash({ show, task, keyword = '', open = '' }: NodeOpsPlace = {}): string {
  const at = task ? showOfTask(task) : (show ?? 'units');
  return Object.entries({ show: at === 'units' ? '' : at, task: task ?? '', q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), `#/${nodeOpsPage}`);
}
