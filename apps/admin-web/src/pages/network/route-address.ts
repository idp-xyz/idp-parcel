// 路线规划页的地址：哪一种看法、哪一队、哪一件。工作台在入口块里就要用，别的都不引。

import { hashWithQueryValue } from '../../templates/address-query';

export const routePage = 'route-plans';

export const routeShows = ['parcels', 'history'] as const;
export type RouteShow = (typeof routeShows)[number];

/** 等着人动手的四队：几条一样便宜等人定的、原来的路走不了等人改的、路线没定出来的、每条都走不了的。 */
export const routeTasks = ['choice', 'reroute', 'unrouted', 'blocked'] as const;
export type RouteTask = (typeof routeTasks)[number];

export interface RoutePlace {
  show?: RouteShow;
  task?: RouteTask;
  keyword?: string;
  /** 打开这一件的右栏。 */
  parcel?: string;
}
export const routeHash = ({ show, task, keyword = '', parcel = '' }: RoutePlace = {}): string =>
  Object.entries({ show: show === 'parcels' ? '' : (show ?? ''), task: task ?? '', q: keyword, parcel }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), `#/${routePage}`);
