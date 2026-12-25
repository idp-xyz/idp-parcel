// 供应商账单与应付页的地址：哪一种看法、等人的哪一队、只看哪一步、打开哪一条。壳层与工作台在入口块里就要用，只引零依赖的一份。

import { hashQueryValue, hashWithQueryValue, SAVED_VIEW_PARAM } from '../../templates/address-query';

export const supplierBillsPage = 'supplier-bills';

export const billShows = ['bills', 'payables', 'waiting', 'manual'] as const;
export type BillShow = (typeof billShows)[number];

/** 一版账单走到哪（settlement-accounting 的 SupplierBillProgress 封闭词）。 */
export const billProgressCodes = ['AWAITING_AUDIT', 'NO_AUDITOR', 'DISPUTED', 'AUDITED', 'REPLACED'] as const;
/** 一笔人工登记的成本走到哪（SupplierCostProgress 里人工登的会有的几个）。 */
export const manualProgressCodes = ['AWAITING_BILL', 'ON_BILL', 'PAYABLE', 'WITHDRAWN'] as const;
export const payableOnly = ['open', 'settled'] as const;
const onlyIn: Readonly<Record<BillShow, readonly string[]>> = { bills: billProgressCodes, payables: payableOnly, waiting: [], manual: manualProgressCodes };

/** 等人的四队：要审、没登审核人、争议要再审、应付没付清。 */
export const billTasks = ['audit', 'auditor', 'dispute', 'unpaid'] as const;
export type BillTask = (typeof billTasks)[number];
export const progressOfTask: Readonly<Record<Exclude<BillTask, 'unpaid'>, string>> = { audit: 'AWAITING_AUDIT', auditor: 'NO_AUDITOR', dispute: 'DISPUTED' };
export const showOfTask = (task: BillTask): BillShow => (task === 'unpaid' ? 'payables' : 'bills');
/** 队里只看登记给自己审的。 */
export const mineOnly = 'mine';
export const hasMine = (task: BillTask | ''): boolean => task === 'audit' || task === 'dispute';

export interface BillPlace {
  show: BillShow;
  task: BillTask | '';
  /** 只看其中的哪一步；空着是都看。 */
  only: string;
}

/** 早先「人工登记的成本」是一枚签，地址写成 `tab=manual-costs`；存下的、别处带过来的照旧认。 */
const manualTab = 'manual-costs';
const namesManual = (hash: string) => hashQueryValue(hash, 'tab') === manualTab;
export function billPlaceOf(hash: string): BillPlace {
  const only = hashQueryValue(hash, 'only');
  const task = billTasks.find((each) => each === hashQueryValue(hash, 'task'));
  if (task) return { show: showOfTask(task), task, only: hasMine(task) && only === mineOnly ? only : '' };
  const show = namesManual(hash) ? 'manual' : (billShows.find((each) => each === hashQueryValue(hash, 'show')) ?? 'bills');
  return { show, task: '', only: onlyIn[show].includes(only) ? only : '' };
}
/** 地址点名要登哪一个报关批次的报关费；没点名为空串。 */
export const declarationOf = (hash: string): string => (billPlaceOf(hash).show === 'manual' ? hashQueryValue(hash, 'declaration') : '');

/** 眼前这一份写进地址；检索词与保存的视图留着，点开的那一条、点名要登的那一批不留。 */
export const billPlaceHash = (hash: string, { show, task, only }: BillPlace): string =>
  Object.entries({ show: show === 'bills' || task ? '' : show, task, only, open: '', tab: '', declaration: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
/** 换到别的队、别的看法以后的地址：不再算在用哪份保存的视图。 */
export const leftViewHash = (hash: string, to: BillPlace): string => hashWithQueryValue(billPlaceHash(hash, to), SAVED_VIEW_PARAM, '');
export const billsHash = ({ show = 'bills', task = '', only = '', keyword = '', open = '', declaration = '' }: Partial<BillPlace> & { keyword?: string; /** 打开这一条的右栏。 */ open?: string; /** 给这个报关批次登一笔报关费。 */ declaration?: string } = {}): string =>
  Object.entries({ q: keyword, open, declaration }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), billPlaceHash(`#/${supplierBillsPage}`, { show, task, only }));
export const customsFeeHash = (declaration: string): string => billsHash({ show: 'manual', declaration });

/** 账单在表上一版一行，右栏照（主张，版本）打开；只给主张的，看的是在用的那一版。 */
const between = '\0';
export const billKey = ({ claim, claimVersion }: { claim: string; claimVersion: string }): string => `${claim}${between}${claimVersion}`;
export function billOfKey(key: string): { claim: string; version: string } {
  const at = key.lastIndexOf(between);
  return at < 0 ? { claim: key, version: '' } : { claim: key.slice(0, at), version: key.slice(at + 1) };
}
/** 等账单的一行是一家供应商的一种币种。 */
export const waitingKey = ({ supplier, currency }: { supplier: string; currency: string }): string => `${supplier}${between}${currency}`;
export function waitingOfKey(key: string): { supplier: string; currency: string } {
  const at = key.lastIndexOf(between);
  return { supplier: key.slice(0, at), currency: key.slice(at + 1) };
}
