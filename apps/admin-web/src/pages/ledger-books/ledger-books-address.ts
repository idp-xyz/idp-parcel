// 账套设置页的地址：看哪一队、筛着什么、打开哪家公司。记账凭证页也按公司摆，用的是同一个参数：从凭证的缺口去补账套、补完再回来，看的
// 还是同一家。别的页拼过来的地址时也引它，只放零依赖的。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const ledgerBooksPage = 'ledger-books';
export const LEDGER_ENTITY_PARAM = 'entity';

export interface BookPlace {
  /** 等人办的一队：设好了却缺科目，或选着的科目用不了的。 */
  task: 'fix' | '';
  /** 只看设好的，还是还没设的。 */
  set: 'yes' | 'no' | '';
}
export const everyBook: BookPlace = { task: '', set: '' };

export const bookPlaceOf = (hash: string): BookPlace => {
  if (hashQueryValue(hash, 'task') === 'fix') return { ...everyBook, task: 'fix' };
  const set = hashQueryValue(hash, 'set');
  return { task: '', set: set === 'yes' || set === 'no' ? set : '' };
};
export const bookPlaceHash = (hash: string, { task, set }: BookPlace): string =>
  Object.entries({ [LEDGER_ENTITY_PARAM]: '', task, set }).reduce((now, [key, value]) => hashWithQueryValue(now, key, value), hash);

export const ledgerBooksHash = (entity: string): string => hashWithQueryValue(`#/${ledgerBooksPage}`, LEDGER_ENTITY_PARAM, entity);
