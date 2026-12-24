// 面单页的地址：哪一种看法、哪一队、哪一票、哪一次比价，以及并进来的渠道择优页改道到哪。壳层与工作台在入口块里就要用，别的都不引。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const labelPage = 'label-transactions';

export const labelShows = ['labels', 'manifests', 'channels'] as const;
export type LabelShow = (typeof labelShows)[number];

/** 等着人动手的三队：还没出面单的票、几家一样便宜等人定的、渠道还没给结果的。 */
export const labelTasks = ['unlabelled', 'tied', 'awaiting'] as const;
export type LabelTask = (typeof labelTasks)[number];

export interface LabelPlace {
  show?: LabelShow;
  task?: LabelTask;
  keyword?: string;
  /** 一过来就替这一票出面单。 */
  shipment?: string;
  /** 打开这一次比价。 */
  decision?: string;
}
export const labelHash = ({ show, task, keyword = '', shipment = '', decision = '' }: LabelPlace = {}): string =>
  Object.entries({ show: show === 'labels' ? '' : (show ?? ''), task: task ?? '', q: keyword, shipment, decision }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), `#/${labelPage}`);

/** 渠道择优页并进来以后没有自己的一页：带着决定号的打开那一次比价，别的落在「渠道怎么选」。 */
export const movedLabelPage = 'channel-selection-decisions';
export function migrateLabelHash(hash: string): string {
  if ((/^#\/([a-z-]+)(?:[/?]|$)/.exec(hash)?.[1] ?? '') !== movedLabelPage) return hash;
  const decision = hashQueryValue(hash, 'q');
  return decision ? labelHash({ decision }) : labelHash({ show: 'channels' });
}
