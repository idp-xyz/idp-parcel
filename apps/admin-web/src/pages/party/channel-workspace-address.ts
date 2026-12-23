// 「产品与渠道」的地址。平时带检索词，看列表时另带是哪一本册；别的页（开通清单、往来单位、供应商、原来的「渠道产品」）带着要看的视图、
// 要办的一件过来，认下以后地址就恢复成平时的样子。纯函数，node:test 直接跑。
import { ADDRESS_KEYWORD_PARAM, hashQueryValue, hashWithQueryValue, SAVED_VIEW_PARAM } from '../../templates/address-query';

export type ChannelView = 'products' | 'providers' | 'matrix' | 'list';
/** 「列表」里的四本册。 */
export type ChannelRegister = 'versions' | 'channels' | 'mappings' | 'uses';
/** 过来就要打开的表单。`key` 是产品编号加版本；登授权的带着用谁的账号、给我们哪家公司用，`from` 是登完回哪一页。 */
export type ChannelAsk = { open: 'product' } | { open: 'channel'; provider: string } | { open: 'next' | 'fix' | 'channels' | 'publish'; key: string } | { open: 'account'; holder: string; company: string; from: string };

const page = '#/service-products';
const params = ['show', 'open', 'key', 'provider', 'holder', 'company', 'from'];
const origins: readonly string[] = ['business-parties', 'supplier-workspace'];
const viewIds: readonly string[] = ['products', 'providers', 'matrix', 'list'];
const bookIds: readonly string[] = ['versions', 'channels', 'mappings', 'uses'];
const withAll = (hash: string, values: Readonly<Record<string, string>>) => Object.entries(values).reduce((next, [key, value]) => hashWithQueryValue(next, key, value), hash);

export const channelViewHash = (view: ChannelView, { keyword = '', book }: { keyword?: string; book?: ChannelRegister } = {}) => withAll(page, { [ADDRESS_KEYWORD_PARAM]: keyword, ...(book ? { book } : { show: view }) });
export const channelAskHash = (ask: ChannelAsk) => withAll(page, { ...ask });

export function channelAskOf(hash: string): ChannelAsk | null {
  const at = (key: string) => hashQueryValue(hash, key).trim();
  const open = at('open');
  if (open === 'product') return { open };
  // 在哪家买的、用谁的账号，没写也开得了，人自己选。
  if (open === 'channel') return { open, provider: at('provider') };
  if (open === 'account') return { open, holder: at('holder'), company: at('company'), from: origins.includes(at('from')) ? at('from') : '' };
  return (open === 'next' || open === 'fix' || open === 'channels' || open === 'publish') && at('key') ? { open, key: at('key') } : null;
}
export function channelViewAskOf(hash: string): { view?: ChannelView; book?: ChannelRegister } {
  const [show, book] = [hashQueryValue(hash, 'show'), hashQueryValue(hash, 'book')];
  if (bookIds.includes(book)) return { view: 'list', book: book as ChannelRegister };
  if (viewIds.includes(show)) return { view: show as ChannelView };
  // 保存的视图存的是一本册的筛选，打开它就是看那本册。
  return hashQueryValue(hash, SAVED_VIEW_PARAM) ? { view: 'list', book: 'versions' } : {};
}
/** 认下以后的地址。`book` 是列表正看着的那一本，不在看列表是 null，那时也不再算在用哪份保存的视图。 */
export function channelPlainHash(hash: string, book: ChannelRegister | null): string {
  const bare = [...params, ...(book ? [] : [SAVED_VIEW_PARAM])].reduce((next, key) => hashWithQueryValue(next, key, ''), hash);
  return hashWithQueryValue(bare, 'book', book && book !== 'versions' ? book : '');
}

/** 这两页原来的地址改道：各自的列表、登记视图都落到新页对应的地方，检索词跟着走。不是它们的地址原样交回。 */
export function migrateChannelHash(hash: string): string {
  const path = hash.split('?')[0].replace(/^#\/?/, '').replace(/\/$/, '');
  const [tab, keyword] = [hashQueryValue(hash, 'tab'), hashQueryValue(hash, ADDRESS_KEYWORD_PARAM)];
  if (path === 'service-products') {
    if (tab === 'publish') return channelAskHash({ open: 'product' });
    if (tab !== 'register') return hash;
    const [product, version] = [hashQueryValue(hash, 'product'), hashQueryValue(hash, 'version')];
    return product && version ? channelAskHash({ open: 'fix', key: product + '@' + version }) : page;
  }
  if (path !== 'channel-product-catalog') return hash;
  switch (tab) {
    case 'mappings':
      return channelViewHash('matrix', { keyword });
    case 'account-uses':
      return channelViewHash('providers', { keyword });
    case 'register-product':
      return channelAskHash({ open: 'channel', provider: '' });
    case 'register':
      return channelViewHash('matrix');
    case 'register-account-use':
      return channelAskHash({ open: 'account', holder: hashQueryValue(hash, 'holder'), company: hashQueryValue(hash, 'company'), from: hashQueryValue(hash, 'holder') && 'business-parties' });
    default:
      return channelViewHash('providers', { keyword });
  }
}
