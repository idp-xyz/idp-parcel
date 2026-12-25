// 物流动态页的地址：哪一种看法、等定时间那一队、哪一件，以及并进来的时间确认页改道到哪。壳层与工作台在入口块里就要用，别的都不引。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const trackingPage = 'tracking-projection';

export const trackingShows = ['parcels', 'facts', 'etas', 'sources'] as const;
export type TrackingShow = (typeof trackingShows)[number];
/** 等人的一队：承运商报来的轨迹，还没定从何时起算。 */
export const timeTask = 'time';
export type TrackingTask = typeof timeTask;

export interface TrackingPlace {
  show?: TrackingShow;
  task?: TrackingTask;
  keyword?: string;
  /** 打开这一样的右栏：包裹、轨迹号、预计到达的那一版，或轨迹来源。 */
  open?: string;
}
export function trackingHash({ show, task, keyword = '', open = '' }: TrackingPlace = {}): string {
  const at = task ? 'facts' : (show ?? 'parcels');
  return Object.entries({ show: at === 'parcels' || task ? '' : at, task: task ?? '', q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), `#/${trackingPage}`);
}
export function trackingPlaceOf(hash: string): { show: TrackingShow; task: TrackingTask | '' } {
  if (hashQueryValue(hash, 'task') === timeTask) return { show: 'facts', task: timeTask };
  const show = hashQueryValue(hash, 'show');
  return { show: trackingShows.find((each) => each === show) ?? 'parcels', task: '' };
}

/** 时间确认页并进来以后没有自己的一页：平时到等定时间那一队，带着检索词的在全部承运商轨迹里搜。 */
export const movedTimePage = 'effective-time-judgment';
export function migrateTrackingHash(hash: string): string {
  if (/^#\/([a-z-]+)/.exec(hash)?.[1] !== movedTimePage) return hash;
  const keyword = hashQueryValue(hash, 'q');
  return keyword ? trackingHash({ show: 'facts', keyword }) : trackingHash({ task: timeTask });
}
