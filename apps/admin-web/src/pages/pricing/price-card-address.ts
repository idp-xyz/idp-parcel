// 价格表页的地址：检索词与别的页共用 `?q=`，`?look=` 指名落在哪种看法。零依赖，node:test 直接跑。

import { ADDRESS_KEYWORD_PARAM, hashQueryValue, hashWithQueryValue, SAVED_VIEW_PARAM } from '../../templates/address-query';

const PAGE = '#/price-card-catalog';
const LOOK_PARAM = 'look';

export type PriceLook = 'tree' | 'list' | 'zones';

/** 地址点名的看法；没点名是 null，沿用这张标签上次停的那一种。保存的视图存的是列表的筛选，打开它就是看列表。 */
export function priceLookOf(hash: string): PriceLook | null {
  const look = hashQueryValue(hash, LOOK_PARAM);
  if (look === 'zones' || look === 'list') return look;
  if (hashQueryValue(hash, SAVED_VIEW_PARAM)) return 'list';
  return hashQueryValue(hash, ADDRESS_KEYWORD_PARAM) ? 'tree' : null;
}
/** 换了看法以后的地址：看的不是层级就写明是哪一种，换标签回来才认得；不在看列表时也不再算在用哪份保存的视图。 */
export function hashOfLook(hash: string, look: PriceLook): string {
  const bare = hashWithQueryValue(hash, LOOK_PARAM, look === 'tree' ? '' : look);
  return look === 'list' ? bare : hashWithQueryValue(bare, SAVED_VIEW_PARAM, '');
}

/** 一张价卡在哪儿看：在册的、还是草稿的、撤下了的，都在同一处。 */
export const priceCardHash = (planId: string) => hashWithQueryValue(PAGE, ADDRESS_KEYWORD_PARAM, planId);
export const zoneTablesHash = hashWithQueryValue(PAGE, LOOK_PARAM, 'zones');
