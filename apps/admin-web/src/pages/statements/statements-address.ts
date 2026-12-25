// 对账单页的地址：哪一种看法、等人的哪一队、只看哪一步、打开哪一张。壳层与工作台在入口块里就要用，只引零依赖的一份。

import { hashQueryValue, hashWithQueryValue, SAVED_VIEW_PARAM } from '../../templates/address-query';

export const statementsPage = 'reconciliation';

export const statementShows = ['statements', 'unbilled'] as const;
export type StatementShow = (typeof statementShows)[number];

/** 一张对账单走到哪（settlement-accounting 的 CustomerStatementProgress 封闭词）。 */
export const statementProgressCodes = ['DISPUTED', 'OUTSTANDING', 'SETTLED', 'VOIDED'] as const;
/** 不看作废了的。 */
export const liveOnly = 'live';
const onlyIn: Readonly<Record<StatementShow, readonly string[]>> = { statements: [liveOnly, ...statementProgressCodes], unbilled: [] };

/** 等人的两队：客户提的争议要处理，发出去的钱还没收齐。 */
export const statementTasks = ['dispute', 'unpaid'] as const;
export type StatementTask = (typeof statementTasks)[number];
export const progressOfTask: Readonly<Record<StatementTask, string>> = { dispute: 'DISPUTED', unpaid: 'OUTSTANDING' };

export interface StatementPlace {
  show: StatementShow;
  task: StatementTask | '';
  /** 只看其中的哪一步；空着是都看。 */
  only: string;
}

/** 早先存下的地址把「只看有争议的」写成 `only=disputed`，照旧认成那一队。 */
const disputedOnly = 'disputed';
export function statementPlaceOf(hash: string): StatementPlace {
  const only = hashQueryValue(hash, 'only');
  const task = statementTasks.find((each) => each === hashQueryValue(hash, 'task')) ?? (only === disputedOnly ? 'dispute' : undefined);
  if (task) return { show: 'statements', task, only: '' };
  const show = statementShows.find((each) => each === hashQueryValue(hash, 'show')) ?? 'statements';
  return { show, task: '', only: onlyIn[show].includes(only) ? only : '' };
}
/** 眼前这一份写进地址；检索词与保存的视图留着，点开的那一张不留。 */
export const statementPlaceHash = (hash: string, { show, task, only }: StatementPlace): string =>
  Object.entries({ show: show === 'statements' || task ? '' : show, task, only: task ? '' : only, open: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
/** 换到别的队、别的看法以后的地址：不再算在用哪份保存的视图。 */
export const leftViewHash = (hash: string, to: StatementPlace): string => hashWithQueryValue(statementPlaceHash(hash, to), SAVED_VIEW_PARAM, '');
export const statementsHash = ({ show = 'statements', task = '', only = '', keyword = '', open = '' }: Partial<StatementPlace> & { keyword?: string; /** 打开这一张的右栏。 */ open?: string } = {}): string =>
  Object.entries({ q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), statementPlaceHash(`#/${statementsPage}`, { show, task, only }));
/** 首页待办里等人处理的那一队。 */
export const disputedStatementsHash = statementsHash({ task: 'dispute' });
