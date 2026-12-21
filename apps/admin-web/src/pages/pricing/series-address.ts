// 汇率与燃油费率页的签放在地址里（`#/reference-series?tab=…`）：首页待办与上线向导点进来要落在现行数值，刷新与换标签回来要留在
// 原来那一签。取缺省值时不写。零依赖，node:test 直接跑。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

const SERIES_TAB_PARAM = 'tab';

export const seriesTabs = ['values', 'versions', 'form', 'import'] as const;

export type SeriesTab = (typeof seriesTabs)[number];

export function seriesTabOf(hash: string): SeriesTab {
  const tab = hashQueryValue(hash, SERIES_TAB_PARAM);
  return (seriesTabs as readonly string[]).includes(tab) ? (tab as SeriesTab) : 'values';
}

export function seriesTabHash(hash: string, tab: SeriesTab): string {
  return hashWithQueryValue(hash, SERIES_TAB_PARAM, tab === 'values' ? '' : tab);
}
