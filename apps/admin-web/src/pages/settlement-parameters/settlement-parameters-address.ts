// 结算参数页的地址：看客户、供应商还是全公司，等人的哪一队，停着的只看缺哪一样，打开哪一行。工作台的队列登记表在入口块里就要
// 用，只引零依赖的一份。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const parametersPage = 'settlement-parameters';

export const parameterShows = ['customers', 'suppliers', 'company', 'stalls'] as const;
/** `stalls` 只经「停着的计费」那一队进去，不在看法里摆。 */
export type ParameterShow = (typeof parameterShows)[number];
export const parameterTasks = ['stalled', 'account', 'supplier', 'company'] as const;
export type ParameterTask = (typeof parameterTasks)[number];
const showsOfTask: Readonly<Record<ParameterTask, ParameterShow>> = { stalled: 'stalls', account: 'customers', supplier: 'suppliers', company: 'company' };
export const showOfTask = (task: ParameterTask): ParameterShow => showsOfTask[task];

export interface ParameterPlace {
  show: ParameterShow;
  task: ParameterTask | '';
  /** 停着的只看哪一种停因；空着是都看。 */
  cause: string;
}
export const everyCustomer: ParameterPlace = { show: 'customers', task: '', cause: '' };

/** 早先这一页按签分的地址：别处存着的链接与保存的视图还认。 */
const earlierTabs: Readonly<Record<string, ParameterPlace>> = {
  stalls: { show: 'stalls', task: 'stalled', cause: '' },
  accounts: everyCustomer,
  billing: everyCustomer,
  confirmation: everyCustomer,
  'payable-audit': { show: 'suppliers', task: '', cause: '' },
  operating: { show: 'company', task: '', cause: '' },
};

export function parameterPlaceOf(hash: string): ParameterPlace {
  const task = parameterTasks.find((each) => each === hashQueryValue(hash, 'task')) ?? '';
  if (task) return { show: showOfTask(task), task, cause: task === 'stalled' ? hashQueryValue(hash, 'cause') : '' };
  const show = parameterShows.find((each) => each === hashQueryValue(hash, 'show'));
  if (show === 'stalls') return { show, task: 'stalled', cause: hashQueryValue(hash, 'cause') };
  return show ? { show, task: '', cause: '' } : (earlierTabs[hashQueryValue(hash, 'tab')] ?? everyCustomer);
}
/** 眼前这一份写进地址；检索词与保存的视图留着，点开的那一行不留。 */
export const parameterPlaceHash = (hash: string, { show, task, cause }: ParameterPlace): string =>
  Object.entries({ tab: '', show: task || show === 'customers' ? '' : show, task, cause, open: '' }).reduce((next, [key, value]) => hashWithQueryValue(next, key, value), hash);
export const parametersHash = ({ show = 'customers', task = '', cause = '', keyword = '', open = '' }: Partial<ParameterPlace> & { keyword?: string; /** 打开这一行的右栏。 */ open?: string } = {}): string =>
  Object.entries({ q: keyword, open }).reduce((hash, [key, value]) => hashWithQueryValue(hash, key, value), parameterPlaceHash(`#/${parametersPage}`, { show, task, cause }));

/** 停着的计费。 */
export const settlementStallsHash = parametersHash({ task: 'stalled' });
/** 一家供应商在一家公司主体上的那一行。 */
export const supplierRowKey = (supplier: string, entity: string): string => `${supplier}|${entity}`;
