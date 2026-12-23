// 停滞清单的页内位置：哪一签放进地址，工作台点进来就落在那一签。纯函数，node:test 直接跑。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

const TAB_PARAM = 'tab';

export type StalledTab = 'requests' | 'goods';

export function stalledTabOf(hash: string): StalledTab {
  return hashQueryValue(hash, TAB_PARAM) === 'goods' ? 'goods' : 'requests';
}

/** 取缺省签时不写。 */
export function stalledHash(hash: string, tab: StalledTab): string {
  return hashWithQueryValue(hash, TAB_PARAM, tab === 'requests' ? '' : tab);
}

export const stalledGoodsHash = stalledHash('#/stalled-work', 'goods');
