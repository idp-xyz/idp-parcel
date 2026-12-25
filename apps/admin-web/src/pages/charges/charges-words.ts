// 客户费用页上怎么说（纯函数，node:test 直接跑）：各队是什么、走到哪了旁边补哪一句、几件货怎么叫、调整后收多少。

import { labelFor } from '../../vocabulary/status';
import type { Pill } from '../operations/handling-units';
import { currencyMinorScale } from '../refdata-names';
import type { CustomerChargeAdjustment, CustomerChargeRecord, SupplierExpectedCostRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel, parcelFromRef, sourceFactLabel } from '../settlement/ops-refs';
import { chargeProgressCodes, type ChargeTask } from './charges-address';

export const taskWords: Readonly<Record<ChargeTask, { text: string; why: string; none: string }>> = {
  confirm: { text: '要人确认', why: '要等的事已经到了，系统没有自己确认上，要人补一下；确认了才进得了对账单', none: '没有要人确认的费用' },
  rate: { text: '没登收费比例', why: '货没签收就结束了，按原费用收几成还没登；登好以后回到这里确认', none: '没有缺收费比例的费用' },
  condition: { text: '没登确认条件', why: '这些费用项目要等到什么事才算数还没登，不登就一直停在预估', none: '没有缺确认条件的费用' },
};

// ── 客户费用 ──

/** 没签收就结束了的几种结局。 */
const undeliveredEndings = new Set(['RETURN_COMPLETED', 'SERVICE_TERMINATED', 'PARCEL_LOST', 'REGULATORY_DISPOSITION_EXECUTED']);
export const endingOf = ({ confirmationBases }: Pick<CustomerChargeRecord, 'confirmationBases'>): string | undefined => confirmationBases.find(({ basisKind }) => undeliveredEndings.has(basisKind))?.basisKind;

const pills: Readonly<Record<string, Pill>> = {
  READY: { label: '要人确认', tone: 'warn' },
  RATE_MISSING: { label: '没登收费比例', tone: 'warn' },
  CONDITION_MISSING: { label: '没登确认条件', tone: 'warn' },
  AWAITING_BASIS: { label: '预估', tone: 'muted' },
  UNBILLED: { label: '已确认', tone: 'info' },
  BILLED: { label: '已出账', tone: 'good' },
  SUPERSEDED: { label: '不收了', tone: 'muted' },
};
/** 读口没给走到哪的，照阶段说。 */
export const progressPill = ({ progress, stage }: Pick<CustomerChargeRecord, 'progress' | 'stage'>): Pill => pills[progress ?? ''] ?? { label: labelFor(progress ?? stage), tone: 'muted' };
export const progressOptions = chargeProgressCodes.map((value) => ({ value, label: value === 'AWAITING_BASIS' ? '预估，等签收' : value === 'UNBILLED' ? '已确认，没出账' : pills[value].label }));

/** 要等签收才确认的，没签收就结束了要照比例收；别的费用等的是别的事，到了就确认。 */
export const awaitsDelivery = ({ requiredBasisKind }: Pick<CustomerChargeRecord, 'requiredBasisKind'>): boolean => requiredBasisKind === 'EFFECTIVE_DELIVERY_FINALIZED';

export function awaitedText(kind: string | undefined): string {
  if (!kind) return '';
  return kind === 'EFFECTIVE_DELIVERY_FINALIZED' ? '签收' : kind === 'WAREHOUSE_WORK_OCCURRED' ? '仓内作业做完' : labelFor(kind);
}
type Standing = Pick<CustomerChargeRecord, 'progress' | 'requiredBasisKind' | 'confirmationBases' | 'billedOn' | 'supersededBy'>;
export function progressNote(row: Standing): string {
  const ending = endingOf(row);
  switch (row.progress) {
    case 'READY':
      return ending && awaitsDelivery(row) ? `${labelFor(ending)}，收费比例登好了` : `${awaitedText(row.requiredBasisKind) || '要等的事到'}了，系统没确认上`;
    case 'RATE_MISSING':
      return ending ? `${labelFor(ending)}，没有签收` : '没有签收就结束了';
    case 'CONDITION_MISSING':
      return '要等到什么事才算数还没登';
    case 'AWAITING_BASIS':
      return `${awaitedText(row.requiredBasisKind)}以后自动确认`;
    case 'UNBILLED':
      return '还没出账';
    case 'BILLED':
      return row.billedOn ?? '';
    case 'SUPERSEDED':
      return row.supersededBy ? '后来重新算过，以新的为准' : '重新算下来不用收';
    default:
      return '';
  }
}

/** 这笔费用收的是哪几件货：形成它的计价请求指名的；没有的从来源事实里认。 */
export function parcelsOf(row: Pick<CustomerChargeRecord, 'parcels' | 'sourceFact' | 'confirmationBasis'>): string[] {
  if (row.parcels?.length) return row.parcels;
  const parcel = parcelFromRef(row.sourceFact) ?? parcelFromRef(row.confirmationBasis);
  return parcel ? [parcel] : [];
}
/** 认不出是哪件货的，说从哪件事算出来的。 */
export const originText = ({ sourceFact }: Pick<CustomerChargeRecord, 'sourceFact'>): string => sourceFactLabel(sourceFact) ?? '不按件收';
export const partyOf = ({ counterparty, pendingCounterparty }: Pick<CustomerChargeRecord, 'counterparty' | 'pendingCounterparty'>): string | undefined => counterparty ?? pendingCounterparty;

const signed = ({ direction, settlementAmount }: Pick<CustomerChargeAdjustment, 'direction' | 'settlementAmount'>): bigint => (direction === 'CREDIT' ? -BigInt(settlementAmount) : BigInt(settlementAmount));
/** 费用连同它的几笔调整，此刻一共收多少。 */
export const netOf = ({ settlementAmount, adjustments }: Pick<CustomerChargeRecord, 'settlementAmount' | 'adjustments'>): bigint => adjustments.reduce((net, each) => net + signed(each), BigInt(settlementAmount));
/**
 * 再登一笔调整以后一共收多少。照货的结局打过折的，纠错改的是打折前的数：系统随后按同一比例重算（四舍五入到最小单位，再加让利，不低于零），
 * 这里照同一个算法先算给人看，不能拿打折前的数加减。比例没有读到答 null。
 */
export function netAfter(row: Pick<CustomerChargeRecord, 'settlementAmount' | 'adjustments'>, kind: string, change: bigint): bigint | null {
  const rated = row.adjustments.filter((each) => each.kind === 'FINAL_OUTCOME_RATE');
  if (kind !== 'PRICING_CORRECTION' || !rated.length) return netOf(row) + change;
  const rate = rated[rated.length - 1].finalOutcomeRateBps;
  if (rate === undefined) return null;
  const sum = (of: string) => row.adjustments.reduce((total, each) => (each.kind === of ? total + signed(each) : total), 0n);
  const net = ((BigInt(row.settlementAmount) + sum('PRICING_CORRECTION') + change) * BigInt(rate) + 5000n) / 10000n + sum('COMMERCIAL_CONCESSION');
  return net > 0n ? net : 0n;
}
/** 照哪几次重新计价调过差额，各调了多少。称重变了系统自己会照新的一次调，人再照它登就是调两遍。 */
export function correctedBy(row: Pick<CustomerChargeRecord, 'adjustments' | 'settlementCurrency'>): ReadonlyMap<string, string> {
  const by = new Map<string, string>();
  for (const each of row.adjustments) if (each.evaluation) by.set(each.evaluation, [by.get(each.evaluation), adjustmentAmount(each, row.settlementCurrency)].filter(Boolean).join('、'));
  return by;
}
/** 金额格没填对时怎么说：例子照这个币种的小数位写。 */
export function amountIssue(currency: string): string {
  const scale = currencyMinorScale(currency);
  return scale === 0 ? `写大于 0 的金额，${currency} 没有小数` : `写大于 0 的金额，例如 12.${'5'.padEnd(scale ?? 2, '0')}`;
}
/** 金额下面那一句：原币多少、调整后多少。 */
export function amountNote(row: Pick<CustomerChargeRecord, 'originalCurrency' | 'originalAmount' | 'settlementCurrency' | 'settlementAmount' | 'adjustments'>): string {
  return [
    row.originalCurrency === row.settlementCurrency ? '' : `原币 ${formatMoney(row.originalAmount, row.originalCurrency)}`,
    row.adjustments.length ? `调整后 ${formatMoney(netOf(row).toString(), row.settlementCurrency)}` : '',
  ]
    .filter(Boolean)
    .join('，');
}
export const chargeName = (row: Pick<CustomerChargeRecord, 'feeItem' | 'settlementAmount' | 'settlementCurrency'>): string => `${feeItemLabel(row.feeItem)} ${formatMoney(row.settlementAmount, row.settlementCurrency)}`;

// ── 调整 ──

export const adjustmentAmount = (adjustment: Pick<CustomerChargeAdjustment, 'direction' | 'settlementAmount'>, currency: string): string => `${adjustment.direction === 'CREDIT' ? '减收' : '加收'} ${formatMoney(adjustment.settlementAmount, currency)}`;
const percent = (bps: number) => `${bps / 100}%`;
export function adjustmentWhy({ kind, authorization, finalOutcomeRateBps }: Pick<CustomerChargeAdjustment, 'kind' | 'authorization' | 'finalOutcomeRateBps'>): string {
  switch (kind) {
    case 'PRICING_CORRECTION':
      return '重新计价后的差额';
    case 'COMMERCIAL_CONCESSION':
      return `给客户让利${authorization ? `，凭 ${authorization}` : ''}`;
    case 'FINAL_OUTCOME_RATE':
      return finalOutcomeRateBps === undefined ? '照货的结局计收' : finalOutcomeRateBps === 0 ? '照货的结局，不收' : `照货的结局，按原费用收 ${percent(finalOutcomeRateBps)}`;
    default:
      return labelFor(kind);
  }
}

// ── 预期成本 ──

type CostStanding = Pick<SupplierExpectedCostRecord, 'withdrawn' | 'priorVersion' | 'replacedBy'>;
export const costPill = ({ withdrawn, priorVersion, replacedBy }: CostStanding): Pill =>
  replacedBy ? { label: '后来改过', tone: 'muted' } : withdrawn ? { label: '不成立了', tone: 'bad' } : priorVersion ? { label: '改过的', tone: 'info' } : { label: '头一版', tone: 'muted' };
/** 这一版为什么换了前一版。 */
const corrections: Readonly<Record<string, string>> = { OCCURRENCE_SUPERSEDED: '凭的那件事后来更正过', OCCURRENCE_INVALIDATED: '凭的那件事后来作废了', MEASUREMENT_CHANGED: '重新称过、量过' };
export const costNote = ({ withdrawn, correctionReason }: Pick<SupplierExpectedCostRecord, 'withdrawn' | 'correctionReason'>): string => (withdrawn ? corrections.OCCURRENCE_INVALIDATED : correctionReason ? (corrections[correctionReason] ?? correctionReason) : '');
