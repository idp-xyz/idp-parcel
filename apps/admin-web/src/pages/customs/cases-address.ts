// 清关单页的地址：哪一种看法、等人的哪一队、打开哪一张，以及原来各签改道到哪。壳层与工作台在入口块里就要用，只引零依赖的
// address-query。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const casesPage = 'customs-cases';

export const casesShows = ['cases', 'receipts', 'checks', 'manifests', 'credentials'] as const;
export type CasesShow = (typeof casesShows)[number];
/** 等人的几队：待建单、要人看、待申报、待递交、等海关、待关单，和放行检查没过、货走不了的。 */
export const caseTasks = ['establish', 'review', 'declare', 'lodge', 'receipt', 'close', 'stuck'] as const;
export type CaseTask = (typeof caseTasks)[number];
/** 一队摆在哪种看法里。 */
export const showOfTask = (task: CaseTask): CasesShow => (task === 'stuck' ? 'checks' : 'cases');

export interface CasesPlace {
  show?: CasesShow;
  task?: CaseTask;
  keyword?: string;
  /** 打开这一样的右栏：清关单、海关回执、放行检查、舱单或监管凭证。 */
  open?: string;
}
export function casesHash({ show = 'cases', task, keyword = '', open = '' }: CasesPlace = {}): string {
  return Object.entries({ show: task || show === 'cases' ? '' : show, task: task ?? '', q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), `#/${casesPage}`);
}
export function casesPlaceOf(hash: string): { show: CasesShow; task: CaseTask | '' } {
  const named = hashQueryValue(hash, 'task');
  const task = caseTasks.find((each) => each === named);
  if (task) return { show: showOfTask(task), task };
  const show = hashQueryValue(hash, 'show');
  return { show: casesShows.find((each) => each === show) ?? 'cases', task: '' };
}

/** 首页「今日待办」卡关那一格点进来的地址。 */
export const unadmittedObjectsHash = casesHash({ task: 'stuck' });

/** 改版前各签的去处；没写在这里的都到清关单。 */
const movedTabs: Readonly<Record<string, CasesPlace>> = {
  pending: { task: 'establish' },
  results: { show: 'receipts' },
  admission: { show: 'checks' },
  manifests: { show: 'manifests' },
  credentials: { show: 'credentials' },
  register: { show: 'credentials' },
  preconditions: { task: 'declare' },
  'closure-obligations': { task: 'close' },
};
/** 收藏与旧链接里还写着原来的签：带着检索词的在那种看法的全部里搜，不落进某一队。 */
export function migrateCasesHash(hash: string): string {
  const tab = hashQueryValue(hash, 'tab');
  const only = hashQueryValue(hash, 'only');
  if (/^#\/([a-z-]+)/.exec(hash)?.[1] !== casesPage || (!tab && !only)) return hash;
  const keyword = hashQueryValue(hash, 'q');
  const place = only === 'unadmitted' ? { task: 'stuck' as const } : (movedTabs[tab] ?? {});
  return keyword ? casesHash({ show: place.task ? showOfTask(place.task) : place.show, keyword }) : casesHash(place);
}
