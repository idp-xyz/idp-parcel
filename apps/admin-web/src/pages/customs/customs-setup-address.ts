// 「清关设置」的地址：别的页带着看法和检索词过来，落在哪一种看法上。口岸与申报路径原来单独一页，旧地址带着检索词改到这里。
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { customsShows, type CustomsShow } from './customs-tree';

const page = '#/compliance-rules';
export const customsSetupHash = (show: CustomsShow, keyword = '') => `${page}?show=${show}${keyword ? `&q=${encodeURIComponent(keyword)}` : ''}`;
export function customsShowOf(hash: string): CustomsShow | null {
  const show = hashQueryValue(hash, 'show');
  return customsShows.find((s) => s === show) ?? null;
}
export function migratePortsPathsHash(hash: string): string {
  if (!/^#\/customs-ports-paths(?:[/?]|$)/.test(hash)) return hash;
  return customsSetupHash('sides', hashQueryValue(hash, 'q'));
}
/** 看法落进页里以后，地址上那一格就去掉：再切看法时它不会又把人带回来。 */
export const customsPlainHash = (hash: string) => hashWithQueryValue(hash, 'show', '');
