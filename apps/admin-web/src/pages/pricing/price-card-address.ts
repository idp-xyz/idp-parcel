// 价格表页的地址：`?tab=` 指名落在哪一签，`?draft=` 只看一个方案的草稿。只认别处链接要用的两签；人在页内换签后两键都去掉，
// 换标签回来时才不会又跳回链接指的那一签。零依赖，node:test 直接跑。

import { ADDRESS_KEYWORD_PARAM, hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

const PAGE = '#/price-card-catalog';
const TAB_PARAM = 'tab';
const DRAFT_PARAM = 'draft';

export type LinkedPriceCardTab = 'catalog' | 'drafts';

export function linkedPriceCardTabOf(hash: string): LinkedPriceCardTab | null {
  const tab = hashQueryValue(hash, TAB_PARAM);
  return tab === 'catalog' || tab === 'drafts' ? tab : null;
}

export function draftPlanOf(hash: string): string {
  return hashQueryValue(hash, DRAFT_PARAM);
}

export function withoutPriceCardLink(hash: string): string {
  return hashWithQueryValue(hashWithQueryValue(hash, TAB_PARAM, ''), DRAFT_PARAM, '');
}

/** 一条报价引的那张价格表在哪儿看：已在册的在「全部价卡」，还是草稿（含撤下的）的只在「草稿与审批」里有。 */
export function quotedPriceCardHash(planId: string, onRegister: boolean): string {
  return onRegister
    ? hashWithQueryValue(hashWithQueryValue(PAGE, TAB_PARAM, 'catalog'), ADDRESS_KEYWORD_PARAM, planId)
    : hashWithQueryValue(hashWithQueryValue(PAGE, TAB_PARAM, 'drafts'), DRAFT_PARAM, planId);
}
