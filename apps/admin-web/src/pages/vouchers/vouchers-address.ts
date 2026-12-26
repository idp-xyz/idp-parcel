// 记账凭证页的地址：哪一种看法、等人的哪一队、哪家公司、哪个月、出过的哪一批、打开哪一张。别的页拼过来的地址时也引它，只放零依赖的。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { LEDGER_ENTITY_PARAM } from '../ledger-books/ledger-books-address';

export const vouchersPage = 'vouchers';

export const voucherShows = ['draft', 'batches'] as const;
export type VoucherShow = (typeof voucherShows)[number];

/** 一批凭证走到哪（settlement-accounting 的 VoucherBatchState 封闭词）。 */
export const batchStates = ['GENERATED', 'POSTED', 'VOIDED'] as const;

/** 等人的两队：编不出来的缺东西，出过的还没登入账。 */
export const voucherTasks = ['gaps', 'post'] as const;
export type VoucherTask = (typeof voucherTasks)[number];
export const showOfTask = (task: VoucherTask): VoucherShow => (task === 'post' ? 'batches' : 'draft');

export interface VoucherPlace {
  show: VoucherShow;
  task: VoucherTask | '';
  /** 哪家公司；空着是还没选，只有一家的就是它。 */
  entity: string;
  /** 会计期间 `YYYY-MM`；空着是这个月。 */
  period: string;
  /** 出过的批次只看走到哪一步的；空着是都看。 */
  only: string;
  /** 看的是哪一批里的凭证；空着是看各批。 */
  batch: string;
}
/** 年份敲到一半（0002、0202）的还不算。 */
export const isPeriod = (text: string): boolean => /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(text);

export function voucherPlaceOf(hash: string): VoucherPlace {
  const task = voucherTasks.find((each) => each === hashQueryValue(hash, 'task')) ?? '';
  const show = task ? showOfTask(task) : (voucherShows.find((each) => each === hashQueryValue(hash, 'show')) ?? 'draft');
  const only = hashQueryValue(hash, 'only');
  const period = hashQueryValue(hash, 'period');
  return {
    show,
    task,
    entity: hashQueryValue(hash, LEDGER_ENTITY_PARAM),
    period: show === 'draft' && isPeriod(period) ? period : '',
    only: show === 'batches' && !task && (batchStates as readonly string[]).includes(only) ? only : '',
    batch: show === 'batches' ? hashQueryValue(hash, 'batch') : '',
  };
}
/** 眼前这一份写进地址；检索词与保存的视图留着，点开的那一张不留。 */
export const voucherPlaceHash = (hash: string, { show, task, entity, period, only, batch }: VoucherPlace): string =>
  Object.entries({ show: show === 'draft' || task ? '' : show, task, [LEDGER_ENTITY_PARAM]: entity, period, only, batch, open: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
export const vouchersHash = ({ show = 'draft', task = '', entity = '', period = '', only = '', batch = '', open = '' }: Partial<VoucherPlace> & { /** 打开这一张的右栏。 */ open?: string } = {}): string =>
  hashWithQueryValue(voucherPlaceHash(`#/${vouchersPage}`, { show, task, entity, period, only, batch }), 'open', open);
