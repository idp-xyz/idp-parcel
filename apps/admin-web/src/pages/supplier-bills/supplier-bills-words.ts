// 供应商账单与应付页上怎么说（纯函数，node:test 直接跑）：各队是什么、走到哪了、和我们算的差多少、一笔成本落在哪里。

import { labelFor } from '../../vocabulary/status';
import type { Pill } from '../operations/handling-units';
import type { AuditedPayableRecord, SupplierBillLineRecord, SupplierBillReceptionRecord, SupplierCostRecord, UnbilledSupplierRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { payableLabel } from '../settlement/supplier-bills';
import { adjustmentKindLabels } from '../settlement/supplier-cost-adjustments';
import { lotText } from '../statements/statements-words';
import { billProgressCodes, manualProgressCodes, type BillTask } from './supplier-bills-address';

export const taskWords: Readonly<Record<BillTask, { text: string; unit: string; why: string; none: string }>> = {
  audit: { text: '要审', unit: '张', why: '逐行核完，通过的形成应付；付不付由登记的审核人定，超过升级金额的由再批的人定', none: '没有要审的账单' },
  auditor: { text: '没登审核人', unit: '张', why: '这几家的账单由谁审还没登，登好才审得了', none: '没有缺审核人的账单' },
  dispute: { text: '争议要再审', unit: '张', why: '和供应商核实以后，定争着的钱付还是不付', none: '没有要再审的争议' },
  unpaid: { text: '没付清', unit: '笔', why: '审过该付、钱还没付够的；付了到「收付款核销」核上', none: '没有没付清的应付' },
};

const big = (minor: string | undefined): bigint => BigInt(minor ?? '0');
const money = (minor: bigint, currency: string) => formatMoney(minor.toString(), currency);

// ── 账单 ──

const pills: Readonly<Record<string, Pill>> = {
  AWAITING_AUDIT: { label: '要审', tone: 'warn' },
  NO_AUDITOR: { label: '没登审核人', tone: 'warn' },
  DISPUTED: { label: '争议中', tone: 'warn' },
  AUDITED: { label: '审完了', tone: 'good' },
  REPLACED: { label: '有新版', tone: 'muted' },
};
type Standing = Pick<SupplierBillReceptionRecord, 'progress' | 'replacedBy' | 'undecidedAmount' | 'openDisputeAmount' | 'auditAuthorityConfiguredNow'>;
/** 读口没给走到哪的，照几样金额认。 */
export const progressOf = (row: Standing): string => row.progress ?? (row.replacedBy ? 'REPLACED' : row.undecidedAmount !== '0' ? (row.auditAuthorityConfiguredNow ? 'AWAITING_AUDIT' : 'NO_AUDITOR') : row.openDisputeAmount !== '0' ? 'DISPUTED' : 'AUDITED');
export const progressPill = (row: Standing): Pill => pills[progressOf(row)] ?? { label: labelFor(progressOf(row)), tone: 'muted' };
export const progressOptions = billProgressCodes.map((value) => ({ value, label: pills[value].label }));
export function progressNote(row: Standing & Pick<SupplierBillReceptionRecord, 'currency' | 'payableAmount' | 'rejectedAmount'>): string {
  const some = (what: string, amount: string) => (amount === '0' ? '' : `${what} ${formatMoney(amount, row.currency)}`);
  const said = (...parts: string[]) => parts.filter(Boolean).join('，');
  switch (progressOf(row)) {
    case 'REPLACED':
      return row.replacedBy ? `照第 ${row.replacedBy} 版` : '';
    case 'AUDITED':
      return row.payableAmount === '0' ? '一分都没有通过' : said(some('该付', row.payableAmount), some('拒绝', row.rejectedAmount));
    case 'DISPUTED':
      return said(some('争着', row.openDisputeAmount), some('该付', row.payableAmount));
    default:
      return said(some('没审', row.undecidedAmount), some('争着', row.openDisputeAmount));
  }
}
/** 几行、几行对不上。 */
export function matchNote({ lineCount, classificationCounts }: Pick<SupplierBillReceptionRecord, 'lineCount' | 'classificationCounts'>): string {
  const off = lineCount - (classificationCounts.MATCHED ?? 0);
  return `${lineCount} 行${off > 0 ? `，${off} 行对不上` : ''}`;
}
/** 账单号下面那一句：改过几版、补的是哪一张。头一版不说。 */
export const versionNote = ({ claimVersion, supplementsClaim }: Pick<SupplierBillReceptionRecord, 'claimVersion' | 'supplementsClaim'>): string => [/^v?1$/i.test(claimVersion) ? '' : `第 ${claimVersion} 版`, supplementsClaim ? '追加的' : ''].filter(Boolean).join('，');

// ── 账单各行 ──

type Line = Pick<SupplierBillLineRecord, 'claimedAmount' | 'classification' | 'expectedAmount' | 'varianceAmount' | 'basis' | 'passedAmount' | 'rejectedAmount' | 'openDisputeAmount' | 'undecidedAmount'>;
export const lineMatched = ({ classification }: Pick<Line, 'classification'>): boolean => classification === 'MATCHED';
export const linePill = (line: Line): Pill =>
  line.undecidedAmount !== '0'
    ? { label: '没审', tone: 'warn' }
    : line.openDisputeAmount !== '0'
      ? { label: '争议中', tone: 'warn' }
      : line.passedAmount === '0'
        ? { label: '拒绝', tone: 'muted' }
        : line.rejectedAmount === '0'
          ? { label: '通过', tone: 'good' }
          : { label: '通过一部分', tone: 'good' };
const verdicts: Readonly<Record<string, string>> = { PASSED: '通过', DISPUTED: '争议', REJECTED: '拒绝' };
export const verdictText = (verdict: string): string => verdicts[verdict] ?? labelFor(verdict);
/** 和我们算的差多少。多收的写在前头，少收的也说。 */
export function lineDiff(line: Line, currency: string): string {
  switch (line.classification) {
    case 'MATCHED':
      return '和我们算的一样';
    case 'QUANTITY_VARIANCE':
    case 'PRICE_VARIANCE': {
      const over = big(line.varianceAmount);
      return `按我们算的是 ${formatMoney(line.expectedAmount, currency)}，${over < 0n ? '少' : '多'}收 ${money(over < 0n ? -over : over, currency)}，${labelFor(line.classification)}`;
    }
    case 'DUPLICATE_BILLING':
      return '重复收费';
    case 'NO_MATCHING_OCCURRENCE':
      return '我们没有对应的成本';
    default:
      return line.classification ? labelFor(line.classification) : '没有核过';
  }
}
/** 这一行审成了什么；还没审过的是空。 */
export const lineTally = (line: Pick<SupplierBillLineRecord, 'passedAmount' | 'openDisputeAmount' | 'rejectedAmount'> | undefined, currency: string): string =>
  !line
    ? ''
    : ([['通过', line.passedAmount], ['争着', line.openDisputeAmount], ['拒绝', line.rejectedAmount]] as const)
        .filter(([, amount]) => amount !== '0')
        .map(([what, amount]) => `上一版${what} ${formatMoney(amount, currency)}`)
        .join('，');
/** 登了账单以后，所对的那笔成本又变了什么；没变是空。 */
export function costChange({ cost, passedAmount }: Pick<SupplierBillLineRecord, 'cost' | 'passedAmount'>, currency: string): string {
  if (!cost) return '';
  if (cost.withdrawn) return cost.manual ? '所对的那笔成本已经撤下，不能再凭它付' : '所对的那笔成本已经不成立（那段运输作废了），不能再凭它付';
  const elsewhere = big(cost.passedAmount) - big(passedAmount);
  return [cost.replacedBy ? `我们后来改算成 ${formatMoney(cost.currentAmount ?? cost.amount, currency)}；要照新的付，请供应商重发一版再登` : '', elsewhere > 0n ? `别的账单上已经凭这笔成本通过 ${money(elsewhere, currency)}` : ''].filter(Boolean).join('；');
}

/** 这一行收的是哪票货的什么钱；没有对应成本的，照账单上写的说。 */
export const lineName = ({ cost, basis, feeItem }: Pick<SupplierBillLineRecord, 'cost' | 'basis' | 'feeItem'>, nameOf: (parcel: string) => string): string => `${cost ? lotText(cost.parcels, nameOf, cost.scope ?? '不分到货上') : (basis ?? '没有对应的成本')}，${feeItemLabel(feeItem)}`;

// ── 成本 ──

type Where = Pick<SupplierCostRecord, 'parcels' | 'declaration'>;
/** 一笔成本落在哪里：哪一票货、哪个报关批次，或者不分到货上。 */
export const costWhere = ({ parcels, declaration }: Where, nameOf: (parcel: string) => string): string => (declaration ? `报关批次 ${declaration}${parcels.length ? `（${parcels.length} 件）` : ''}` : lotText(parcels, nameOf, '不分到货上'));
export const costReason = ({ manual, reason }: Pick<SupplierCostRecord, 'manual' | 'reason'>): string => (manual ? (adjustmentKindLabels[reason] ?? labelFor(reason)) : labelFor(reason));
export const costName = (cost: Where & Pick<SupplierCostRecord, 'feeItem'>, nameOf: (parcel: string) => string): string => `${costWhere(cost, nameOf)}，${feeItemLabel(cost.feeItem)}`;

const costPills: Readonly<Record<string, Pill>> = {
  AWAITING_BILL: { label: '等账单', tone: 'info' },
  ON_BILL: { label: '在账单上', tone: 'info' },
  PAYABLE: { label: '审过该付', tone: 'good' },
  SUPPLIER_UNRECORDED: { label: '没记供应商', tone: 'warn' },
  WITHDRAWN: { label: '撤下了', tone: 'muted' },
};
export const costPill = ({ progress }: Pick<SupplierCostRecord, 'progress'>): Pill => costPills[progress] ?? { label: labelFor(progress), tone: 'muted' };
export const manualOptions = manualProgressCodes.map((value) => ({ value, label: costPills[value].label }));
/** 在哪张账单上；撤下的说为什么。 */
export const costNote = ({ progress, bills, withdrawalReason }: Pick<SupplierCostRecord, 'progress' | 'bills' | 'withdrawalReason'>): string =>
  progress === 'WITHDRAWN' ? (withdrawalReason ?? '') : [...new Set(bills.map(({ supplierBillNumber, claim }) => supplierBillNumber ?? claim))].join('、');

export const waitingNote = ({ manualCount, costCount }: Pick<UnbilledSupplierRecord, 'manualCount' | 'costCount'>): string => (!manualCount ? '' : manualCount === costCount ? '都是人工登的' : `其中人工登的 ${manualCount} 笔`);

// ── 应付 ──

type Payable = Pick<AuditedPayableRecord, 'settled' | 'paidAmount' | 'amount' | 'currency'>;
export const payablePill = ({ settled, paidAmount = '0' }: Payable): Pill => (settled ? { label: '付清了', tone: 'good' } : paidAmount === '0' ? { label: '没付', tone: 'info' } : { label: '付了一部分', tone: 'warn' });
export function payableNote({ settled, paidAmount, amount, currency }: Payable): string {
  const left = big(amount) - big(paidAmount);
  if (settled) return left < 0n ? `多付了 ${money(-left, currency)}` : '';
  return big(paidAmount) > 0n ? `还差 ${money(left, currency)}` : '';
}
export const payableOptions = [
  { value: 'open', label: '没付清的' },
  { value: 'settled', label: '付清了的' },
];
/** 应付单号；没有号的说它的内部标识。 */
export const payableName = payableLabel;

// ── 选单 ──

/** 往来单位当选项；同名的几家带上编号才分得开。 */
export function companyOptions(parties: ReadonlyMap<string, string>, listed: (id: string) => boolean = () => true): { value: string; label: string }[] {
  const seen = new Map<string, number>();
  for (const name of parties.values()) seen.set(name, (seen.get(name) ?? 0) + 1);
  return [...parties]
    .filter(([id]) => listed(id))
    .map(([value, name]) => ({ value, label: name !== value && (seen.get(name) ?? 0) > 1 ? `${name}（${value}）` : name }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh'));
}
