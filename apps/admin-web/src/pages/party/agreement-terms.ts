import type { SupplierLiabilityPayload } from './publication-draft-api';
import type { SupplierAgreementRecord } from './api';
import type { ChargeConditionPayload } from './charge-conditions';

export const chargeEvents: Record<string, string> = {
  ACTUAL_FULFILLMENT: '实际履约',
  FAILED_ATTEMPT: '揽派失败',
  BOOKING: '订舱',
  CANCELLATION: '取消订舱',
  CUSTOMS_CLEARANCE: '报关放行',
};
export const billingUnits: Record<string, string> = {
  PER_SEGMENT: '按段',
  PER_PIECE: '按件',
  PER_ATTEMPT: '按趟',
  PER_BOOKING: '按订舱单',
  PER_DECLARATION: '按报关批次（票）',
};
export function chargeUnit(c: ChargeConditionPayload) {
  const unit = c.quantityForm ?? '';
  return !c.charged ? '不计费' : (billingUnits[unit] ?? unit);
}
export function chargeText(c: ChargeConditionPayload) {
  return (chargeEvents[c.reason] ?? c.reason) + ' · ' + chargeUnit(c);
}
export function chargeSummary(r: Pick<SupplierAgreementRecord, 'chargeConditions' | 'profile'>) {
  if (r.chargeConditions?.length) return r.chargeConditions.map(chargeText).join('，');
  return r.profile?.services.length === 1 && r.profile.services[0] === 'WAREHOUSING' ? '按仓储清单核对' : '未约定自动计费';
}
// 领域服务按类型重排规则，零运费返还和省略等价。选填上限仍区分零与未填。
export function liabilityKey(body?: SupplierLiabilityPayload) {
  const limits = (body?.claimLimits ?? [])
    .map((c) => JSON.stringify([c.claimKind ?? '', c.startsFrom, c.claimDays, c.noticeDays ?? 0, c.calendar, c.countsWhen]))
    .sort();
  const compensation = (body?.compensations ?? [])
    .map((c) =>
      JSON.stringify([
        c.claimKind ?? '',
        c.basis,
        c.ratioBasisPoints ?? 0,
        c.currency ?? '',
        c.deductibleMinor,
        c.parcelCapMinor,
        c.kilogramCapMinor,
        c.freightRefundBasisPoints ?? 0,
      ]),
    )
    .sort();
  return JSON.stringify([limits, compensation]);
}
export function pricingMode(plan: string) {
  return plan.includes('@') ? '锁价' : '随价';
}
export function planBrief(plans: readonly string[]) {
  const chosen = plans.filter(Boolean);
  if (!chosen.length) return '未指定';
  const modes = new Set(chosen.map(pricingMode));
  return (modes.size === 1 ? pricingMode(chosen[0]) : '混合定价') + (chosen.length > 1 ? ' · ' + chosen.length + ' 张' : '');
}
export function planRefs(r: SupplierAgreementRecord) {
  return [r.purchasePlan, ...(r.additionalPurchasePlans ?? [])].filter((v): v is string => !!v);
}
