// 会计科目页的地址：是不是只看要改选的、哪一类、连不连停用的、打开哪一个。别的页拼过来的地址时也引它，只放零依赖的。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import type { LedgerAccountCategory } from '../../vocabulary/ledger-account-templates';

export const accountsPage = 'ledger-accounts';
export const accountCategories = ['ASSET', 'LIABILITY', 'COMMON', 'EQUITY', 'COST', 'PROFIT_LOSS'] as const satisfies readonly LedgerAccountCategory[];

export interface AccountPlace {
  /** 只看要改选的：还有费用代码或账套记在上面，却已经记不了的。 */
  repick: boolean;
  kind: LedgerAccountCategory | '';
  stopped: boolean;
}
export function accountPlaceOf(hash: string): AccountPlace {
  const kind = hashQueryValue(hash, 'kind');
  return { repick: hashQueryValue(hash, 'task') === 'repick', kind: accountCategories.find((each) => each === kind) ?? '', stopped: hashQueryValue(hash, 'stopped') === '1' };
}
export const accountPlaceHash = (hash: string, { repick, kind, stopped }: AccountPlace): string =>
  Object.entries({ open: '', task: repick ? 'repick' : '', kind, stopped: stopped ? '1' : '' }).reduce((at, [key, value]) => hashWithQueryValue(at, key, value), hash);
export const accountHash = (code: string): string => hashWithQueryValue(`#/${accountsPage}`, 'open', code);
