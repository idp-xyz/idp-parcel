// 渠道产品页「地址 → 视图」的判读（票 commercial-registers-edit-containers/05）。纯函数、只引零依赖的 address-query，node:test 直接跑。
//
// 六种视图由 hash 的 `?tab=` 定：`products`（缺省，渠道产品册）、`mappings`（产品渠道设置）、`account-uses`（账号使用授权）
// 三本是列表；`register-product`、`register`、`register-account-use` 是各自的整页登记视图。`register` 沿用此前「设置产品渠道」
// 那个值，旧地址照旧落到同一张表单。列表之间换签只替换地址，进登记视图压一条历史、出来后退或替换。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const CHANNEL_PRODUCT_CATALOG_VIEW_PARAM = 'tab';

export type ChannelProductCatalogList = 'products' | 'mappings' | 'account-uses';
export type ChannelProductCatalogRegister = 'register-product' | 'register' | 'register-account-use';
export type ChannelProductCatalogView = ChannelProductCatalogList | ChannelProductCatalogRegister;

const registerViews: Record<ChannelProductCatalogRegister, ChannelProductCatalogList> = {
  'register-product': 'products',
  register: 'mappings',
  'register-account-use': 'account-uses',
};
const views: readonly string[] = ['products', 'mappings', 'account-uses', ...Object.keys(registerViews)];

export function channelProductCatalogViewOf(hash: string): ChannelProductCatalogView {
  const tab = hashQueryValue(hash, CHANNEL_PRODUCT_CATALOG_VIEW_PARAM);
  return views.includes(tab) ? (tab as ChannelProductCatalogView) : 'products';
}

export function isChannelProductCatalogRegisterView(view: ChannelProductCatalogView): view is ChannelProductCatalogRegister {
  return view in registerViews;
}

/** 登记视图离开时回哪本列表；列表视图就是它自己。 */
export function channelProductCatalogListOf(view: ChannelProductCatalogView): ChannelProductCatalogList {
  return isChannelProductCatalogRegisterView(view) ? registerViews[view] : view;
}

const holderParam = 'holder';
const companyParam = 'company';

/** 写回地址：路径与检索词等别的键原样；缺省的渠道产品册不写。带过来的持有方只跟着登记授权那一张，换视图就不带了。 */
export function channelProductCatalogViewHash(hash: string, view: ChannelProductCatalogView): string {
  const bare = [holderParam, companyParam].reduce((next, key) => hashWithQueryValue(next, key, ''), hash);
  return hashWithQueryValue(bare, CHANNEL_PRODUCT_CATALOG_VIEW_PARAM, view === 'products' ? '' : view);
}

/** 从往来单位带过来登授权：用谁的账号、给我们哪家公司用。两格都是往来单位编码，授权记的就是它。 */
export interface ChannelAccountUseStart {
  holder: string;
  company: string;
}

export function channelAccountUseHash(holder: string, company = ''): string {
  return hashWithQueryValue(hashWithQueryValue(channelProductCatalogViewHash('#/channel-product-catalog', 'register-account-use'), holderParam, holder), companyParam, company);
}

export function channelAccountUseStartOf(hash: string): ChannelAccountUseStart | null {
  const holder = hashQueryValue(hash, holderParam);
  return holder !== '' && channelProductCatalogViewOf(hash) === 'register-account-use' ? { holder, company: hashQueryValue(hash, companyParam) } : null;
}
