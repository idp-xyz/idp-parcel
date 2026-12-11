// 账单行选「对的是哪一笔预期成本」时，下拉里每一项摆成人认得出的样子：包裹 · 段或范围 · 供应商 · 费用项目 · 金额。只摆内部
// 版本标识与协议引用，人只能去别的页一笔笔对；抽成纯函数是为了在 node:test 里钉住每一格翻得出、翻不出时显什么。
import type { SupplierExpectedCostRecord } from './api';
import { formatMoney } from './money';
import { feeItemLabel } from './ops-refs';
import { adjustmentKindLabels, adjustmentVersionPrefix } from './supplier-cost-adjustments';

/** 下拉上方那句提示：每一项的几段依次是什么。 */
export const expectedCostOptionHint = '包裹 · 段 · 供应商 · 费用项目 · 金额';

/** 成员是包裹或集装单元的标识：一件直接摆，多件摆头一件再说一共几件。读不到发生项时成员缺席，如实说。 */
function membersWords(members: readonly string[] | undefined): string {
  if (!members || members.length === 0) return '包裹未读到';
  return members.length === 1 ? members[0] : `${members[0]} 等 ${members.length} 件`;
}

/**
 * 段或范围那一格：实际履约发生项的依据指一个运输段，摆「段 …」；别的发生项（失败尝试等）摆它的范围；调整成本没有发生项，
 * 摆它是哪一种调整。都没有就说没读到，不拿协议引用充数。
 */
function scopeWords(cost: SupplierExpectedCostRecord): string {
  if (cost.version.startsWith(adjustmentVersionPrefix)) return `调整成本（${adjustmentKindLabels[cost.occurrenceReason] ?? cost.occurrenceReason}）`;
  if (cost.occurrenceScope && cost.occurrenceBasis?.startsWith('FULFILLMENT-SEGMENT/')) return `段 ${cost.occurrenceScope}`;
  if (cost.occurrenceScope) return `范围 ${cost.occurrenceScope}`;
  return '段未读到';
}

export function expectedCostOptionLabel(cost: SupplierExpectedCostRecord, supplierName: (id: string) => string): string {
  return [
    membersWords(cost.occurrenceMembers),
    scopeWords(cost),
    cost.supplier ? supplierName(cost.supplier) : '供应商未记',
    feeItemLabel(cost.feeItem),
    formatMoney(cost.settlementAmount, cost.settlementCurrency),
  ].join(' · ');
}
