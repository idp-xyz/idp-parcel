// 运输页的地址：哪一种看法、哪一队、哪一样，以及并进来的运输段页改道到哪。壳层与工作台在入口块里就要用，别的都不引。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const transportPage = 'transport-fulfillment-review';

export const transportShows = ['segments', 'deliveries', 'handovers', 'commissions', 'schedules'] as const;
export type TransportShow = (typeof transportShows)[number];

/** 「班次与订舱」那种看法里的几段，地址上各叫得出名字。 */
export const scheduleSections = ['schedules', 'bookings', 'documents', 'bounces'] as const;
export type ScheduleSection = (typeof scheduleSections)[number];

/** 段上等人的两队：没定谁来运的、货都离开了等关的。 */
export const segmentTasks = ['adopt', 'close'] as const;
export type SegmentTask = (typeof segmentTasks)[number];
/** 派送上等人的五队，照一件货往下走的先后。 */
export const deliveryTasks = ['dispatch', 'result', 'confirm', 'sign', 'again'] as const;
export type DeliveryTask = (typeof deliveryTasks)[number];
/** 委托上等人的一队：货运完了没算出成本的。 */
export const transportTasks = [...segmentTasks, ...deliveryTasks, 'uncosted'] as const;
export type TransportTask = (typeof transportTasks)[number];

export interface TransportPlace {
  show?: TransportShow | ScheduleSection;
  task?: TransportTask;
  keyword?: string;
  /** 打开这一样的右栏：段号、包裹、交接单、委托、班次或订舱。 */
  open?: string;
}
const within = <Word extends string>(words: readonly Word[], word: string): word is Word => (words as readonly string[]).includes(word);
export const showOfTask = (task: TransportTask): TransportShow => (within(segmentTasks, task) ? 'segments' : within(deliveryTasks, task) ? 'deliveries' : 'commissions');
export function transportHash({ show, task, keyword = '', open = '' }: TransportPlace = {}): string {
  const at = task ? showOfTask(task) : (show ?? 'segments');
  return Object.entries({ show: at === 'segments' ? '' : at, task: task ?? '', q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), `#/${transportPage}`);
}

/** 地址点名看哪里；点名一队就是到它所在的那种看法。 */
export function transportPlaceOf(hash: string): { show: TransportShow; section: ScheduleSection | null; task: TransportTask | '' } {
  const [show, task] = [hashQueryValue(hash, 'show'), hashQueryValue(hash, 'task')];
  if (within(transportTasks, task)) return { show: showOfTask(task), section: null, task };
  if (within(scheduleSections, show)) return { show: 'schedules', section: show, task: '' };
  return { show: within(transportShows, show) ? show : 'segments', section: null, task: '' };
}

/** 运输段页并进来以后没有自己的一页：带着段号的打开那一段，带着检索词的照样检索。 */
export const movedSegmentPage = 'transport-segments';
export function migrateTransportHash(hash: string): string {
  const [, page, key] = /^#\/([a-z-]+)(?:\/([^?]*))?/.exec(hash) ?? [];
  if (page !== movedSegmentPage) return hash;
  return transportHash({ open: key ? segmentOf(key) : '', keyword: hashQueryValue(hash, 'q') });
}
/** 旧地址里段号编过两层：自带的「/」与「%」先转义，整段再编码一次。 */
function segmentOf(key: string): string {
  try {
    return decodeURIComponent(key).replace(/%2F/g, '/').replace(/%25/g, '%');
  } catch {
    return key;
  }
}
