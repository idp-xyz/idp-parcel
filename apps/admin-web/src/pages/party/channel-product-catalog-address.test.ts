import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import {
  channelProductCatalogListOf,
  channelProductCatalogViewHash,
  channelProductCatalogViewOf,
  isChannelProductCatalogRegisterView,
} from './channel-product-catalog-address';

// Covers: 缺省与认不得的值都是渠道产品册；旧的 `register` 仍是「设置产品渠道」；进出只改这一个键，检索词原样。
test('渠道产品页的视图住在查询串上', () => {
  equal(channelProductCatalogViewOf('#/channel-product-catalog'), 'products');
  equal(channelProductCatalogViewOf('#/channel-product-catalog?tab=x'), 'products');
  equal(channelProductCatalogViewOf('#/channel-product-catalog?q=SYN&tab=register'), 'register');
  equal(channelProductCatalogViewOf('#/channel-product-catalog?tab=account-uses'), 'account-uses');
  equal(channelProductCatalogViewHash('#/channel-product-catalog?q=SYN', 'register'), '#/channel-product-catalog?q=SYN&tab=register');
  equal(channelProductCatalogViewHash('#/channel-product-catalog?q=SYN&tab=mappings', 'products'), '#/channel-product-catalog?q=SYN');
});

test('三张登记表各回各的列表', () => {
  equal(channelProductCatalogListOf('register-product'), 'products');
  equal(channelProductCatalogListOf('register'), 'mappings');
  equal(channelProductCatalogListOf('register-account-use'), 'account-uses');
  equal(channelProductCatalogListOf('mappings'), 'mappings');
  equal(isChannelProductCatalogRegisterView('register-account-use'), true);
  equal(isChannelProductCatalogRegisterView('account-uses'), false);
});
