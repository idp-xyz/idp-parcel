// 对账单页上怎么说（纯函数，node:test 直接跑）：各队是什么、走到哪了、钱差多少、单上各行怎么写，和给客户的那一份逐笔表格。

import { documentNumberAbsenceNote } from '../../vocabulary/document-numbering';
import { labelFor } from '../../vocabulary/status';
import { adjustmentWhy } from '../charges/charges-words';
import type { Pill } from '../operations/handling-units';
import type { CustomerChargeRecord, CustomerStatementRecord, StatementAdjustmentRecord, StatementDisputeRecord, StatementLinesResponseBody, UnbilledAccountRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { liveOnly, statementProgressCodes, type StatementTask } from './statements-address';

export const taskWords: Readonly<Record<StatementTask, { text: string; why: string; none: string }>> = {
  dispute: { text: '争议要处理', why: '客户不认单上的几笔，核实以后定认不认', none: '没有要处理的争议' },
  unpaid: { text: '没结清', why: '单子发出去了，钱还没收齐；收到的到「收付款核销」核到单上', none: '没有没结清的对账单' },
};

// ── 对账单 ──

const pills: Readonly<Record<string, Pill>> = {
  DISPUTED: { label: '有争议', tone: 'warn' },
  OUTSTANDING: { label: '没结清', tone: 'info' },
  SETTLED: { label: '已结清', tone: 'good' },
  VOIDED: { label: '已作废', tone: 'muted' },
};
/** 还没处理完的争议：没有结果，或者记了待复核；接受、部分接受、拒绝都算处理完。 */
export const openDisputesOf = ({ disputes }: Pick<CustomerStatementRecord, 'disputes'>): StatementDisputeRecord[] => disputes.filter(({ resolution }) => !resolution || resolution === 'PENDING_REVIEW');
/** 读口没给走到哪的，照单上的几样认。 */
export const progressOf = (row: Pick<CustomerStatementRecord, 'progress' | 'disputes' | 'voidedAt' | 'settled'>): string => row.progress ?? (openDisputesOf(row).length ? 'DISPUTED' : row.voidedAt ? 'VOIDED' : row.settled ? 'SETTLED' : 'OUTSTANDING');
export const progressPill = (row: Parameters<typeof progressOf>[0]): Pill => pills[progressOf(row)] ?? { label: labelFor(progressOf(row)), tone: 'muted' };
export const progressOptions = [{ value: liveOnly, label: '不看作废的' }, ...statementProgressCodes.map((value) => ({ value, label: pills[value].label }))];

/** 作废了的单上的几笔费用如今在哪。没读到的不猜。 */
export function voidedChargesText(count: number, now: { loose: number; on: readonly string[] } | null): string {
  if (!count) return '单上的调整和赔付已经放回去，由后面的单带走。';
  if (!now) return '单上的费用已经放回去，要重新出。';
  const on = now.on.length > 3 ? `${now.on.slice(0, 3).join('、')} 等 ${now.on.length} 张单上` : `${now.on.join('、')} 上`;
  if (!now.on.length) return '单上的费用已经回到没出账。';
  return now.loose ? `单上的费用有 ${now.loose} 笔还没出账，别的已经在 ${on}。` : `单上的费用已经重新出在 ${on}。`;
}

/** 账期：到点自动出的写成 `CYCLE/日子`，人出的写日子、同一天再出的后面带序号，说的都是截到哪一天。 */
const dayIn = /^(CYCLE\/)?(\d{4}-\d{2}-\d{2})(\/\d+)?$/;
export function periodText(period: string): string {
  const day = dayIn.exec(period)?.[2];
  return day ? `截到 ${day}` : `账期 ${period}`;
}
export const byItself = (period: string): boolean => period.startsWith('CYCLE/');

const big = (minor: string | undefined): bigint => BigInt(minor ?? '0');
/** 金额不带正负号的写法；方向由旁边的字说。 */
const sized = (minor: bigint, currency: string) => formatMoney((minor < 0n ? -minor : minor).toString(), currency);
/** 收了多少、还差多少。单上合计是负的，是我们要退给客户。 */
export function moneyNote({ totalAmount, receivedAmount, currency }: Pick<CustomerStatementRecord, 'totalAmount' | 'receivedAmount' | 'currency'>): string {
  const [total, got] = [big(totalAmount), big(receivedAmount)];
  const left = total - got;
  if (!left) return '';
  const refund = total < 0n || (total === 0n && got < 0n);
  if (!got) return refund ? `要退给客户 ${sized(left, currency)}` : '还没收到钱';
  const over = refund ? left > 0n : left < 0n;
  const done = `${refund ? '退了' : '收了'} ${sized(got, currency)}`;
  return over ? `${done}，多${refund ? '退' : '收'}了 ${sized(left, currency)}` : `${done}，还差 ${sized(left, currency)}`;
}
export function progressNote(row: Parameters<typeof progressOf>[0] & Parameters<typeof moneyNote>[0] & Pick<CustomerStatementRecord, 'voidBasis'>): string {
  switch (progressOf(row)) {
    case 'DISPUTED':
      return `${openDisputesOf(row).length} 项没处理完${row.voidedAt ? '，单子已经作废' : ''}`;
    case 'OUTSTANDING':
      return moneyNote(row);
    case 'VOIDED':
      return row.voidBasis ?? '';
    default:
      return '';
  }
}
/** 金额下面那一句：除了费用，还带了什么。 */
export const amountNote = ({ adjustmentCount, compensationCount }: Pick<CustomerStatementRecord, 'adjustmentCount' | 'compensationCount'>): string => [adjustmentCount ? `带调整 ${adjustmentCount} 笔` : '', compensationCount ? `抵了赔付 ${compensationCount} 笔` : ''].filter(Boolean).join('，');

// ── 单上各行 ──

/** 单上的一行：费用、调整、赔付摆成一样的几格。 */
export interface StatementRow {
  key: string;
  /** 费用、调整有费用编号；赔付没有。 */
  charge?: string;
  parcels: readonly string[];
  what: string;
  /** `YYYY-MM-DD`；说不出的是空。 */
  day: string;
  minor: bigint;
  /** 赔付指回哪一项索赔。 */
  claim?: string;
  /** 这笔调整改的费用出在哪张单上；就在这张单上的是空。 */
  original?: string;
}
export const signedAdjustment = ({ direction, amount }: Pick<StatementAdjustmentRecord, 'direction' | 'amount'>): bigint => (direction === 'CREDIT' ? -BigInt(amount) : BigInt(amount));
const feeName = (feeItem: string | undefined) => (feeItem ? feeItemLabel(feeItem) : '费用');
export function rowsOf({ lines = [], adjustments = [], compensations = [] }: Pick<StatementLinesResponseBody, 'lines' | 'adjustments' | 'compensations'>, dayOf: (at: string) => string): { charges: StatementRow[]; adjustments: StatementRow[]; compensations: StatementRow[] } {
  return {
    charges: lines.map(({ charge, amount, feeItem, attributionDate = '', parcels = [] }) => ({ key: charge, charge, parcels, what: feeName(feeItem), day: attributionDate, minor: BigInt(amount) })),
    adjustments: adjustments.map((each) => ({ key: each.adjustment, charge: each.charge, parcels: each.parcels ?? [], what: `${feeName(each.feeItem)}，${adjustmentWhy(each)}`, day: dayOf(each.formedAt), minor: signedAdjustment(each), original: each.originalStatement })),
    compensations: compensations.map(({ compensation, claim, parcel, amount }) => ({ key: compensation, parcels: [parcel], what: `赔付 ${claim}`, day: '', minor: -BigInt(amount), claim })),
  };
}
export const sumOf = (rows: readonly Pick<StatementRow, 'minor'>[]): bigint => rows.reduce((sum, { minor }) => sum + minor, 0n);
/** 同一票的挨在一起，票内按日子；说不出是哪票的在最后。 */
export const byShipment = (rows: readonly StatementRow[], nameOf: (parcel: string) => string): StatementRow[] => {
  const before = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
  return rows
    .map((row) => ({ row, name: row.parcels.length ? nameOf(row.parcels[0]) : '\uffff' }))
    .sort((a, b) => before(a.name, b.name) || before(a.row.day, b.row.day) || before(a.row.what, b.row.what) || before(a.row.key, b.row.key))
    .map(({ row }) => row);
};
/** 一行是哪一票的：一票几件一起收的说第一件和一共几件。 */
export const lotText = (parcels: readonly string[], nameOf: (parcel: string) => string, none = '不按件收'): string => (parcels.length ? `${nameOf(parcels[0])}${parcels.length > 1 ? ` 等 ${parcels.length} 件` : ''}` : none);

/** 单子发出以后才登的调整，去了哪。 */
export function laterText({ carriedOn, subsequentPeriod }: Pick<StatementAdjustmentRecord, 'carriedOn' | 'subsequentPeriod'>): string {
  if (carriedOn) return '';
  return subsequentPeriod ? `登过归到「${subsequentPeriod}」那一期，到点出单不会自己带上它` : '还没出账，下一张对账单带走';
}
export const adjustmentName = ({ direction, amount }: Pick<StatementAdjustmentRecord, 'direction' | 'amount'>, currency: string): string => `${direction === 'CREDIT' ? '减收' : '加收'} ${formatMoney(amount, currency)}`;

// ── 争议 ──

/** 争议号；没有号的旧争议说它的内部标识。 */
export const disputeName = ({ dispute, documentNumber }: Pick<StatementDisputeRecord, 'dispute' | 'documentNumber'>): string => documentNumber ?? dispute;
export const disputeNumberNote = ({ documentNumber, documentNumberAbsence }: Pick<StatementDisputeRecord, 'documentNumber' | 'documentNumberAbsence'>): string => (documentNumber || !documentNumberAbsence ? '' : documentNumberAbsenceNote(documentNumberAbsence));
export const disputePill = ({ resolution }: Pick<StatementDisputeRecord, 'resolution'>): Pill => (!resolution ? { label: '没处理', tone: 'warn' } : { label: labelFor(resolution, 'dispute'), tone: resolution === 'PENDING_REVIEW' ? 'warn' : resolution === 'REJECTED' ? 'muted' : 'good' });
/** 认了的要另登调整，钱才减得下来。 */
export const accepted = ({ resolution }: Pick<StatementDisputeRecord, 'resolution'>): boolean => resolution === 'ACCEPTED' || resolution === 'PARTIALLY_ACCEPTED';
export const resolutions = [
  { value: 'ACCEPTED', first: '接受', second: '客户说得对。到「客户费用」登减收，下一张对账单带走；这张单的金额不改' },
  { value: 'PARTIALLY_ACCEPTED', first: '部分接受', second: '客户说对了一部分，减多少另登调整' },
  { value: 'REJECTED', first: '拒绝', second: '费用照收，把理由写清楚好答复客户' },
  { value: 'PENDING_REVIEW', first: '待复核', second: '还要再查，先记一笔查到哪了；争议留在队里' },
] as const;
export type Resolution = (typeof resolutions)[number]['value'];

// ── 没出账的 ──

/** 没出账的一共多少：费用、调整的净额，减掉要抵给客户的赔付。 */
export const unbilledTotal = ({ chargeAmount, adjustmentAmount, compensationAmount }: Pick<UnbilledAccountRecord, 'chargeAmount' | 'adjustmentAmount' | 'compensationAmount'>): bigint => big(chargeAmount) + big(adjustmentAmount) - big(compensationAmount);
/** 带正负号的写法：加的写「+」。 */
export const plusMinus = (minor: bigint, currency: string): string => `${minor > 0n ? '+' : ''}${formatMoney(minor.toString(), currency)}`;
export const extrasText = ({ adjustmentCount, adjustmentAmount, compensationCount, compensationAmount, currency }: Pick<UnbilledAccountRecord, 'adjustmentCount' | 'adjustmentAmount' | 'compensationCount' | 'compensationAmount' | 'currency'>): string =>
  [adjustmentCount ? `调整 ${adjustmentCount} 笔 ${plusMinus(big(adjustmentAmount), currency)}` : '', compensationCount ? `赔付 ${compensationCount} 笔 ${plusMinus(-big(compensationAmount), currency)}` : ''].filter(Boolean).join('，');
export const attributionText = ({ earliestAttribution, latestAttribution, unattributedCount }: Pick<UnbilledAccountRecord, 'earliestAttribution' | 'latestAttribution' | 'unattributedCount'>): string =>
  [earliestAttribution ? (earliestAttribution === latestAttribution ? `归在 ${earliestAttribution}` : `归在 ${earliestAttribution} 到 ${latestAttribution}`) : '', unattributedCount ? `${unattributedCount} 笔还没定归哪天` : ''].filter(Boolean).join('，');
/** 下一张什么时候自己出；不会自己出的说缺什么。 */
export function autoCutText({ autoCut, nextClosing, nextCutAt }: Pick<UnbilledAccountRecord, 'autoCut' | 'nextClosing' | 'nextCutAt'>, now: number): { first: string; second: string; late?: boolean } {
  switch (autoCut) {
    case 'SCHEDULED': {
      const late = !!nextCutAt && Date.parse(nextCutAt) <= now;
      return { first: late ? '到点了，还没出' : '', second: nextClosing ? `截到 ${nextClosing}` : '', ...(late ? { late } : {}) };
    }
    case 'NO_CYCLE':
      return { first: '不自动出', second: '没登对账周期，由人出单' };
    case 'NO_ARRANGEMENT':
      return { first: '自动出不了', second: '登了周期，没登对账安排' };
    case 'NO_MOMENT':
      return { first: '出不了', second: '截单时点还没登' };
    default:
      return { first: labelFor(autoCut), second: '' };
  }
}

/** 一笔费用上还没出账的调整，净额与笔数。 */
export function looseAdjustments({ adjustments }: Pick<CustomerChargeRecord, 'adjustments'>): { count: number; minor: bigint } {
  const loose = adjustments.filter((each) => !each.billedOn);
  return { count: loose.length, minor: loose.reduce((sum, { direction, settlementAmount }) => sum + (direction === 'CREDIT' ? -BigInt(settlementAmount) : BigInt(settlementAmount)), 0n) };
}
/** 截到这一天能出的，和归在后面的。没有归属日的出单时当场判，先算能出的。 */
export function splitByDay<Charge extends Pick<CustomerChargeRecord, 'attributionDate'>>(charges: readonly Charge[], day: string): { within: Charge[]; later: Charge[] } {
  const past = ({ attributionDate }: Charge) => !!attributionDate && attributionDate > day;
  return { within: charges.filter((each) => !past(each)), later: charges.filter(past) };
}
/** 照勾着的几笔出一张，单上会是多少。没勾的那几笔费用上的调整不跟着走，别的都一起带走。 */
export function previewOf(account: Pick<UnbilledAccountRecord, 'adjustmentCount' | 'adjustmentAmount' | 'compensationCount' | 'compensationAmount'>, charges: readonly CustomerChargeRecord[], chosen: ReadonlySet<string>): { charges: bigint; adjustments: bigint; adjustmentCount: number; compensations: bigint; total: bigint } {
  let [sum, adjustments, adjustmentCount] = [0n, big(account.adjustmentAmount), account.adjustmentCount];
  for (const row of charges) {
    if (chosen.has(row.charge)) sum += BigInt(row.settlementAmount);
    else {
      const loose = looseAdjustments(row);
      adjustments -= loose.minor;
      adjustmentCount -= loose.count;
    }
  }
  const compensations = -big(account.compensationAmount);
  return { charges: sum, adjustments, adjustmentCount, compensations, total: sum + adjustments + compensations };
}

// ── 给客户的逐笔表格 ──

/** 一格文字：带逗号、引号、换行的包起来；像公式的开头垫一个单引号，免得表格软件当公式算。 */
const cell = (text: string): string => {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
/** 表格软件认中文要靠开头的字节序标记。金额照元写、不带千分位，好直接加总。 */
export const sheetOf = (head: readonly string[], rows: readonly { texts: readonly string[]; amount: string }[]): string => `\uFEFF${[head.map(cell).join(','), ...rows.map(({ texts, amount }) => [...texts.map(cell), amount].join(','))].join('\r\n')}\r\n`;
