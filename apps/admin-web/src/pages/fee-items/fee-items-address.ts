// 费用项目页的地址：是不是只看要补的、打开哪一个。别的页拼过来的地址时也引它，只放零依赖的。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const feeItemsPage = 'fee-items';

export interface FeeItemPlace {
  /** 只看要补的：在收客户的费用，却没定几时算数或归在哪天。 */
  fix: boolean;
}
export const feeItemPlaceOf = (hash: string): FeeItemPlace => ({ fix: hashQueryValue(hash, 'task') === 'fix' });
export const feeItemPlaceHash = (hash: string, { fix }: FeeItemPlace): string => hashWithQueryValue(hashWithQueryValue(hash, 'open', ''), 'task', fix ? 'fix' : '');
export const feeItemHash = (feeItem: string): string => hashWithQueryValue(`#/${feeItemsPage}`, 'open', feeItem);
