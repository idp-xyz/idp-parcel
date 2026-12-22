// 供应商协议责任条款里一行索赔期限怎么念、怎么举例。列表、预览摘要、发布表单与追偿详情取同一套说法。
// 截止日由可见性与异常那边算，算法与客户侧同一个：起算当天不算，到最后一天结束为止。
//
// 纯函数，node:test 直接跑。

import { zoneWords } from '../document-numbering/rows';
import { formatInstant } from '../moment';
import { claimCompensationText } from './claim-compensation-terms';
import { claimKindWord, dayWords, daysLater, lossClaimKind, maxExampleDays, naturalDaysZoneOf } from './claim-deadline-terms';
import { labelOf } from './presentation';
import type { SupplierClaimLimitPayload, SupplierLiabilityPayload } from './publication-draft-api';
import { noReferenceTitles, type ReferenceTitles } from './reference-titles';

export const supplierClaimStartLabels: Record<string, string> = {
  SERVICE: '承运或办理日',
  DELIVERY: '签收日',
};

export const supplierClaimReceiptLabels: Record<string, string> = {
  SENT: '以发出日为准',
  DELIVERED: '以送达日为准',
  ACKNOWLEDGED: '以对方确认收件日为准',
};

export const deliveryStart = 'DELIVERY';

/** 一行期限的内容，不带索赔类型：「签收日后 30 天内提出索赔，其中 7 天内先通知；以送达日为准，按中国标准时间」。 */
export function supplierClaimLimitTermsText(row: Omit<SupplierClaimLimitPayload, 'claimKind'>): string {
  const zone = naturalDaysZoneOf(row.calendar);
  const notice = row.noticeDays ? `，其中 ${row.noticeDays} 天内先通知` : '';
  return `${labelOf(supplierClaimStartLabels, row.startsFrom)}后 ${row.claimDays ?? '—'} 天内提出索赔${notice}；${labelOf(supplierClaimReceiptLabels, row.countsWhen)}，按${zone === null ? row.calendar : zoneWords(zone)}`;
}

export function supplierClaimLimitText(row: SupplierClaimLimitPayload, titles: ReferenceTitles = noReferenceTitles): string {
  return `${row.claimKind ? claimKindWord(row.claimKind, titles) : '全部类型'}：${supplierClaimLimitTermsText(row)}`;
}

/** 列表与预览里的责任条款，一行一句；整节没约定时是空数组。 */
export function supplierLiabilityLines(liability: SupplierLiabilityPayload | undefined, titles: ReferenceTitles = noReferenceTitles): string[] {
  return [
    ...(liability?.claimLimits ?? []).map((row) => supplierClaimLimitText(row, titles)),
    ...(liability?.compensations ?? []).map((row) => claimCompensationText(row, titles)),
  ];
}

const startWords: Record<string, string> = { SERVICE: '承运', DELIVERY: '签收' };

/** 照这一行从 `now` 那天起算举一个例子；有一格没填或系统算不了时没有例子。 */
export function supplierClaimLimitExample(row: SupplierClaimLimitPayload, now: Date): string | null {
  const zone = naturalDaysZoneOf(row.calendar);
  const start = startWords[row.startsFrom];
  const claimDays = row.claimDays;
  const usable = (days: number) => Number.isSafeInteger(days) && days > 0 && days <= maxExampleDays;
  if (zone === null || start === undefined || claimDays === undefined || !usable(claimDays)) return null;
  const from = formatInstant(now.toISOString(), { timeZone: zone, precision: 'day' });
  const last = (days: number) => {
    const day = daysLater(from, days);
    return `${day.slice(0, 4) === from.slice(0, 4) ? '' : `${day.slice(0, 4)} 年 `}${dayWords(day)} 24:00`;
  };
  const notice = row.noticeDays && usable(row.noticeDays) ? `最晚 ${last(row.noticeDays)}前通知，` : '最晚 ';
  return `当天不算，从第二天数起。例如 ${dayWords(from)}${start}，${notice}${last(claimDays)}前提出索赔（${zoneWords(zone, now)}）。`;
}

/**
 * 丢件没有签收，按签收起算的期限对它算不出来。给丢失单列的一行自己从签收起算，或管全部类型的一行从签收起算、又没有给丢失单列时，
 * 答那一行的下标。
 */
export function limitLeavingLossUncovered(rows: readonly Pick<SupplierClaimLimitPayload, 'claimKind' | 'startsFrom'>[]): number | null {
  const named = rows.findIndex((row) => row.claimKind === lossClaimKind);
  const at = named === -1 ? rows.findIndex((row) => !row.claimKind) : named;
  return at !== -1 && rows[at].startsFrom === deliveryStart ? at : null;
}
