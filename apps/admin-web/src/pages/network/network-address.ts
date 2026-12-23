// 「网络与网点」的地址：别的页带着看法和检索词过来，落在哪一种看法上。
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { networkShows, type NetworkShow } from './network-tree';

const page = '#/network-catalog';
export const networkHash = (show: NetworkShow, keyword = '') => `${page}?show=${show}${keyword ? `&q=${encodeURIComponent(keyword)}` : ''}`;
export function networkShowOf(hash: string): NetworkShow | null {
  const show = hashQueryValue(hash, 'show');
  return networkShows.find((s) => s === show) ?? null;
}
/** 服务区域原来单独一页，旧地址带着检索词改到这里。 */
export function migrateServiceAreasHash(hash: string): string {
  if (!/^#\/service-areas(?:[/?]|$)/.test(hash)) return hash;
  return networkHash('areas', hashQueryValue(hash, 'q'));
}
/** 看法落进页里以后，地址上那一格就去掉：再切看法时它不会又把人带回来。 */
export const networkPlainHash = (hash: string) => hashWithQueryValue(hash, 'show', '');
/** 内部价格政策在「商业规则」里看。引用写「编号/版本」。 */
export const policyHash = (reference: string) => `#/commercial-policies?register=PRICE_POLICY&q=${encodeURIComponent(reference.split('/')[0])}`;
