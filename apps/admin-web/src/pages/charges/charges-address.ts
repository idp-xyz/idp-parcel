// 客户费用页的地址：哪一种看法、等人的哪一队、只看哪一步、打开哪一笔。壳层与工作台在入口块里就要用，只引零依赖的一份。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const chargesPage = 'charges-billing';

export const chargeShows = ['charges', 'costs'] as const;
export type ChargeShow = (typeof chargeShows)[number];

/** 一笔客户费用走到哪、差什么（settlement-accounting 的 CustomerChargeProgress 封闭词）。 */
export const chargeProgressCodes = ['READY', 'RATE_MISSING', 'CONDITION_MISSING', 'AWAITING_BASIS', 'UNBILLED', 'BILLED', 'SUPERSEDED'] as const;
/** 预期成本默认只看还作数的；改过、作废了的旧版另看。 */
export const costStandings = ['old', 'all'] as const;
const onlyIn: Readonly<Record<ChargeShow, readonly string[]>> = { charges: chargeProgressCodes, costs: costStandings };

/** 等人的几队：补一下确认，登未签收的收费比例，登确认条件。 */
export const chargeTasks = ['confirm', 'rate', 'condition'] as const;
export type ChargeTask = (typeof chargeTasks)[number];
export const progressOfTask: Readonly<Record<ChargeTask, string>> = { confirm: 'READY', rate: 'RATE_MISSING', condition: 'CONDITION_MISSING' };

export interface ChargePlace {
  show: ChargeShow;
  task: ChargeTask | '';
  /** 只看其中的哪一步；空着是都看。 */
  only: string;
}

export function chargePlaceOf(hash: string): ChargePlace {
  const task = chargeTasks.find((each) => each === hashQueryValue(hash, 'task'));
  if (task) return { show: 'charges', task, only: '' };
  const show = chargeShows.find((each) => each === hashQueryValue(hash, 'show')) ?? 'charges';
  const only = hashQueryValue(hash, 'only');
  return { show, task: '', only: onlyIn[show].includes(only) ? only : '' };
}
/** 眼前这一份写进地址；检索词与保存的视图留着，点开的那一笔不留。 */
export const chargePlaceHash = (hash: string, { show, task, only }: ChargePlace): string =>
  Object.entries({ show: show === 'charges' || task ? '' : show, task, only: task ? '' : only, open: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
export const chargesHash = ({ show = 'charges', task = '', only = '', keyword = '', open = '' }: Partial<ChargePlace> & { keyword?: string; /** 打开这一笔的右栏。 */ open?: string } = {}): string =>
  Object.entries({ q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), chargePlaceHash(`#/${chargesPage}`, { show, task, only }));
