import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  channelAccountUseHash,
  channelAccountUseStartOf,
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

// Covers: 从往来单位带着账号持有方过来登授权，认得出是谁的账号、给哪家公司用；换到别的视图就不带了。
test('登账号使用授权可以带着持有方过来', () => {
  equal(channelAccountUseHash('SYN-SUP-1', 'SYN-OUR-1'), '#/channel-product-catalog?tab=register-account-use&holder=SYN-SUP-1&company=SYN-OUR-1');
  deepEqual(channelAccountUseStartOf(channelAccountUseHash('SYN-SUP-1')), { holder: 'SYN-SUP-1', company: '' });
  equal(channelProductCatalogViewHash(channelAccountUseHash('SYN-SUP-1', 'SYN-OUR-1'), 'account-uses'), '#/channel-product-catalog?tab=account-uses');
  equal(channelAccountUseStartOf('#/channel-product-catalog?tab=register-account-use'), null);
  equal(channelAccountUseStartOf('#/channel-product-catalog?tab=account-uses&holder=SYN-SUP-1'), null);
});
