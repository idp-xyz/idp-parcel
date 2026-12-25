// 异常页的地址：哪一种看法、等人的哪一队、打开哪一条，以及并进来的旧页改道到哪。壳层与工作台在入口块里就要用，只引零依赖的
// address-query。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const exceptionsPage = 'exception-cases';

export const exceptionShows = ['cases', 'signals', 'notices'] as const;
export type ExceptionShow = (typeof exceptionShows)[number];
/** 等人的几队，照一件事从冒出来到了结的先后。 */
export const exceptionTasks = ['review', 'respond', 'progress', 'notify'] as const;
export type ExceptionTask = (typeof exceptionTasks)[number];
const taskShows: Readonly<Record<ExceptionTask, ExceptionShow>> = { review: 'signals', respond: 'cases', progress: 'cases', notify: 'notices' };
export const showOfTask = (task: ExceptionTask): ExceptionShow => taskShows[task];

export interface ExceptionPlace {
  show?: ExceptionShow;
  task?: ExceptionTask;
  keyword?: string;
  /** 打开这一条的右栏：案件标识或信号编号。 */
  open?: string;
}
export function exceptionsHash({ show = 'cases', task, keyword = '', open = '' }: ExceptionPlace = {}): string {
  return Object.entries({ show: task || show === 'cases' ? '' : show, task: task ?? '', q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), `#/${exceptionsPage}`);
}
export function exceptionPlaceOf(hash: string): { show: ExceptionShow; task: ExceptionTask | '' } {
  const named = hashQueryValue(hash, 'task');
  const task = exceptionTasks.find((each) => each === named);
  if (task) return { show: showOfTask(task), task };
  const show = hashQueryValue(hash, 'show');
  return { show: exceptionShows.find((each) => each === show) ?? 'cases', task: '' };
}

/** 异常处理页并进来以后没有自己的一页：平时到要复核的那一队，带着检索词的在全部信号里搜。 */
export const movedTriagePage = 'exception-triage';
/** 客户通知原来是索赔页上的一签。 */
export function migrateExceptionsHash(hash: string): string {
  const page = /^#\/([a-z-]+)/.exec(hash)?.[1];
  const keyword = hashQueryValue(hash, 'q');
  if (page === movedTriagePage) return exceptionsHash(keyword ? { show: 'signals', keyword } : { task: 'review' });
  if (page === 'claims-recovery' && hashQueryValue(hash, 'tab') === 'notices') return exceptionsHash({ show: 'notices', keyword });
  return hash;
}
