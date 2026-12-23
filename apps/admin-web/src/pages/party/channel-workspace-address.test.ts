// Covers: 「产品与渠道」的地址——带着视图或要办的一件过来认得出、认下后恢复平常；列表停在哪一本记得住；原来两页的每一种旧地址都落得到对应的地方。
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { channelAskHash, channelAskOf, channelPlainHash, channelViewAskOf, channelViewHash, migrateChannelHash, type ChannelAsk } from './channel-workspace-address';

test('要办的一件写进地址再认出来，一样不差；认下以后只留检索词', () => {
  const asks: ChannelAsk[] = [
    { open: 'product' },
    { open: 'channel', provider: '' },
    { open: 'channel', provider: 'SYN-C' },
    { open: 'fix', key: 'SYN-P/1@v 2' },
    { open: 'next', key: 'SYN-P@v1' },
    { open: 'channels', key: 'SYN-P@v1' },
    { open: 'account', holder: 'SYN-C', company: 'SYN-LA', from: 'supplier-workspace' },
    { open: 'account', holder: '', company: '', from: '' },
  ];
  for (const ask of asks) {
    deepEqual(channelAskOf(channelAskHash(ask)), ask);
    equal(channelPlainHash(channelAskHash(ask), null), '#/service-products');
  }
  for (const hash of ['#/service-products', '#/service-products?open=fix', '#/service-products?open=other&key=x']) equal(channelAskOf(hash), null);
  // 回程只认那两页。
  deepEqual(channelAskOf('#/service-products?open=account&from=nowhere'), { open: 'account', holder: '', company: '', from: '' });
});

test('列表停在哪一本记在地址上，换到别的看法就不记了；保存的视图打开是看列表', () => {
  equal(channelPlainHash('#/service-products?q=SYN&show=list', 'uses'), '#/service-products?q=SYN&book=uses');
  equal(channelPlainHash('#/service-products?q=SYN&book=uses&view=SYN-VIEW', 'uses'), '#/service-products?q=SYN&book=uses&view=SYN-VIEW');
  equal(channelPlainHash('#/service-products?q=SYN&book=uses&view=SYN-VIEW', null), '#/service-products?q=SYN');
  equal(channelPlainHash('#/service-products?book=uses', 'versions'), '#/service-products');
  deepEqual(channelViewAskOf('#/service-products?q=SYN&book=uses&view=SYN-VIEW'), { view: 'list', book: 'uses' });
  deepEqual(channelViewAskOf('#/service-products?q=SYN&view=SYN-VIEW'), { view: 'list', book: 'versions' });
});

test('带着视图过来；指名哪本册就是看列表', () => {
  deepEqual(channelViewAskOf(channelViewHash('matrix', { keyword: 'SYN' })), { view: 'matrix' });
  deepEqual(channelViewAskOf(channelViewHash('list', { book: 'mappings' })), { view: 'list', book: 'mappings' });
  deepEqual([channelViewAskOf('#/service-products?q=x'), channelViewAskOf('#/service-products?show=nope&book=nope')], [{}, {}]);
  deepEqual(channelViewAskOf(channelViewHash('products', { keyword: 'SYN-P' })), { view: 'products' });
});

test('旧地址各有去处，检索词跟着走；别的地址不动', () => {
  const at = (hash: string) => {
    const next = migrateChannelHash(hash);
    return { ask: channelAskOf(next), ...channelViewAskOf(next), q: next.includes('q=SYN') };
  };
  deepEqual(at('#/service-products?tab=publish').ask, { open: 'product' });
  deepEqual(at('#/service-products?tab=register&product=SYN-P&version=v2&scope=SYN-S').ask, { open: 'fix', key: 'SYN-P@v2' });
  equal(migrateChannelHash('#/service-products?tab=register'), '#/service-products');
  deepEqual(at('#/channel-product-catalog'), { ask: null, view: 'providers', q: false });
  deepEqual(at('#/channel-product-catalog?tab=mappings&q=SYN'), { ask: null, view: 'matrix', q: true });
  deepEqual(at('#/channel-product-catalog?tab=account-uses&q=SYN'), { ask: null, view: 'providers', q: true });
  deepEqual(at('#/channel-product-catalog?tab=register-product').ask, { open: 'channel', provider: '' });
  deepEqual(at('#/channel-product-catalog?tab=register').view, 'matrix');
  deepEqual(at('#/channel-product-catalog?tab=register-account-use&holder=SYN-C&company=SYN-LA').ask, { open: 'account', holder: 'SYN-C', company: 'SYN-LA', from: 'business-parties' });
  for (const hash of ['#/service-products', '#/service-products?q=SYN', '#/service-products/SYN-P/v1', '#/party-contracts?tab=publish']) equal(migrateChannelHash(hash), hash);
});
