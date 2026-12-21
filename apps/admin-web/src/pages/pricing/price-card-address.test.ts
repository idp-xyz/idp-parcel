import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { hashQueryValue } from '../../templates/address-query';
import { draftPlanOf, linkedPriceCardTabOf, quotedPriceCardHash, withoutPriceCardLink } from './price-card-address';

// Covers: 没发布的草稿不在「全部价卡」里，链接要落到草稿那一签并只看这个方案；页内换签后两键去掉，检索词留着。
test('报价引的价格表按在不在册落到对应的签', () => {
  const draft = quotedPriceCardHash('SYN-PLAN/1', false);
  equal(linkedPriceCardTabOf(draft), 'drafts');
  equal(draftPlanOf(draft), 'SYN-PLAN/1');
  const registered = quotedPriceCardHash('SYN-PLAN/1', true);
  equal(linkedPriceCardTabOf(registered), 'catalog');
  equal(hashQueryValue(registered, 'q'), 'SYN-PLAN/1');
  equal(draftPlanOf(registered), '');
  equal(withoutPriceCardLink(draft), '#/price-card-catalog');
  equal(withoutPriceCardLink(registered), '#/price-card-catalog?q=SYN-PLAN%2F1');
  equal(linkedPriceCardTabOf('#/price-card-catalog?tab=import'), null);
});
