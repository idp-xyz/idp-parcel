// 经营核算页的地址：哪一种看法、等人的哪一队、只看哪一步、只看缺哪一样、打开哪一件。壳层在入口块里就要用，只引零依赖的一份。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const operatingPage = 'operating-metrics';

export const operatingShows = ['parcels', 'allocations'] as const;
export type OperatingShow = (typeof operatingShows)[number];

/** 一件包裹的毛利走到哪（settlement-accounting 的 OperatingParcelProgress 封闭词）；要人补的另成一队。 */
export const progressCodes = ['ANSWERED', 'WAITING', 'NOT_ALLOCATED'] as const;
/** 答不出毛利缺的是哪一样（settlement-accounting 的 DirectOperatingReason 封闭词）：要人补的在前，等着的在后。 */
export const reasonCodes = [
  'SEGMENT_UNCOMMISSIONED',
  'SEGMENT_NOT_LEFT',
  'SEGMENT_OPEN',
  'SEGMENT_COST_UNFORMED',
  'SUPPLIER_COST_UNFORMED',
  'SUPPLIER_SIDE_MISSING',
  'CUSTOMS_HANDLER_UNSTATED',
  'CUSTOMS_CHARGE_UNRESOLVED',
  'CUSTOMER_SIDE_MISSING',
  'SHARED_COST_UNCONFIGURED',
  'ALLOCATION_BASIS_MISSING',
  'ALLOCATION_MEMBERS_UNRESOLVED',
  'CURRENCY_MIXED',
  'CONVERSION_UNREGISTERED',
  'RATE_UNAVAILABLE',
  'SERVICE_FORM_UNOBSERVED',
  'NOT_FINAL',
  'SEGMENT_COST_PENDING',
  'SUPPLIER_COST_UNAUDITED',
  'SHARED_COST_NOT_ALLOCATED',
] as const;
export type ReasonCode = (typeof reasonCodes)[number];
export const isReason = (code: string): code is ReasonCode => (reasonCodes as readonly string[]).includes(code);

/** 等人的几队：缺的要人去补，毛利是负的，成本没分完。 */
export const operatingTasks = ['fix', 'loss', 'left'] as const;
export type OperatingTask = (typeof operatingTasks)[number];
export const showOfTask = (task: OperatingTask): OperatingShow => (task === 'left' ? 'allocations' : 'parcels');

export interface OperatingPlace {
  show: OperatingShow;
  task: OperatingTask | '';
  /** 只看走到哪一步的；空着是都看。 */
  only: string;
  /** 只看缺哪一样的；空着是都看。 */
  lack: string;
}

export function operatingPlaceOf(hash: string): OperatingPlace {
  const task = operatingTasks.find((each) => each === hashQueryValue(hash, 'task')) ?? '';
  const show = task ? showOfTask(task) : (operatingShows.find((each) => each === hashQueryValue(hash, 'show')) ?? 'parcels');
  const only = hashQueryValue(hash, 'only');
  const lack = hashQueryValue(hash, 'lack');
  return {
    show,
    task,
    only: show === 'parcels' && !task && (progressCodes as readonly string[]).includes(only) ? only : '',
    lack: show === 'parcels' && task !== 'loss' && isReason(lack) ? lack : '',
  };
}
/** 眼前这一份写进地址；检索词与保存的视图留着，点开的那一件不留。 */
export const operatingPlaceHash = (hash: string, { show, task, only, lack }: OperatingPlace): string =>
  Object.entries({ show: show === 'parcels' || task ? '' : show, task, only, lack, open: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
export const operatingHash = ({ show = 'parcels', task = '', only = '', lack = '', keyword = '', open = '' }: Partial<OperatingPlace> & { keyword?: string; /** 打开这一件的右栏。 */ open?: string } = {}): string =>
  Object.entries({ q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), operatingPlaceHash(`#/${operatingPage}`, { show, task, only, lack }));
