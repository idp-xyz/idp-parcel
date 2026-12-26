// 费用代码页的地址：看哪一队、筛着什么、打开哪一个。别的页拼过来的地址时也引它，只放零依赖的。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const chargeCodesPage = 'charge-codes';
/** 等人办的几队：在用却没归类的、选着的科目记不了的、在用却没选科目的。 */
export const codeTasks = ['sort', 'repick', 'accounts'] as const;
export type CodeTask = (typeof codeTasks)[number];
/** 「归在哪项」上还没归类的那一格：费用项目的编码都是大写，撞不上。 */
export const unsorted = 'none';
export type LackingSide = 'INCOME' | 'COST';

export interface CodePlace {
  task: CodeTask | '';
  /** 归在哪个费用项目，或 `unsorted`。 */
  item: string;
  /** 参考库的哪一类。 */
  kind: string;
  /** 只看这一头还没选科目的。 */
  lacks: LackingSide | '';
}
export const everyCode: CodePlace = { task: '', item: '', kind: '', lacks: '' };

export const codePlaceOf = (hash: string): CodePlace => {
  const task = codeTasks.find((each) => each === hashQueryValue(hash, 'task')) ?? '';
  if (task) return { ...everyCode, task };
  const lacks = hashQueryValue(hash, 'lacks');
  return { task, item: hashQueryValue(hash, 'feeItem'), kind: hashQueryValue(hash, 'kind'), lacks: lacks === 'INCOME' || lacks === 'COST' ? lacks : '' };
};
export const codePlaceHash = (hash: string, { task, item, kind, lacks }: CodePlace): string =>
  Object.entries({ open: '', task, feeItem: item, kind, lacks }).reduce((now, [key, value]) => hashWithQueryValue(now, key, value), hash);

const page = `#/${chargeCodesPage}`;
export const codeHash = (code: string): string => hashWithQueryValue(page, 'open', code);
export const codesOfItemHash = (feeItem: string): string => hashWithQueryValue(page, 'feeItem', feeItem);
export const codeTaskHash = (task: CodeTask): string => hashWithQueryValue(page, 'task', task);
