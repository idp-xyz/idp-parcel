import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { hashQueryValue } from '../../templates/address-query';
import { priceCardHash, priceLookOf, hashOfLook, zoneTablesHash } from './price-card-address';

// Covers: 带着编号过来的落在分层那一种，指名分区表或存过的视图各归各处；换了看法地址跟着写，换标签回来还是那一种，检索词留着。
test('别处过来的链接落在哪种看法', () => {
  const card = priceCardHash('SYN-PLAN/1');
  equal(hashQueryValue(card, 'q'), 'SYN-PLAN/1');
  equal(priceLookOf(card), 'tree');
  equal(priceLookOf(zoneTablesHash), 'zones');
  equal(hashOfLook(zoneTablesHash, 'tree'), '#/price-card-catalog');
  equal(hashOfLook(card, 'tree'), card);
  equal(priceLookOf(hashOfLook(card, 'zones')), 'zones');
  equal(hashQueryValue(hashOfLook(card, 'zones'), 'q'), 'SYN-PLAN/1');
  equal(priceLookOf('#/price-card-catalog'), null);
  equal(priceLookOf('#/price-card-catalog?view=SYN-VIEW'), 'list');
  equal(hashOfLook('#/price-card-catalog?view=SYN-VIEW', 'tree'), '#/price-card-catalog');
});
