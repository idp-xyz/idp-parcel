// 账单行选「对的是哪一笔预期成本」时，下拉里每一项摆成人认得出的样子：包裹 · 段或报关批次 · 供应商 · 费用项目 · 金额。只摆内部
// 版本标识与协议引用，人只能去别的页一笔笔对；抽成纯函数是为了在 node:test 里钉住每一格翻得出、翻不出时显什么。
import type { SupplierExpectedCostRecord } from './api';
import { formatMoney } from './money';
import { feeItemLabel } from './ops-refs';
import { adjustmentKindLabels, adjustmentVersionPrefix } from './supplier-cost-adjustments';

/** 下拉上方那句提示：每一项的几段依次是什么。 */
export const expectedCostOptionHint = '包裹 · 段或报关批次 · 供应商 · 费用项目 · 金额';

/**
 * 成员是包裹或集装单元的标识：一件直接摆，多件摆头一件再说一共几件。读不到发生项时成员缺席，如实说；人工登记的整月费用本来就
 * 没有包裹，说它不分到包裹。
 */
export function costMembersText(cost: Pick<SupplierExpectedCostRecord, 'version' | 'occurrenceMembers'>): string {
  const members = cost.occurrenceMembers;
  if (!members || members.length === 0) return cost.version.startsWith(adjustmentVersionPrefix) ? '不分到包裹' : '包裹未读到';
  return members.length === 1 ? members[0] : `${members[0]} 等 ${members.length} 件`;
}

/**
 * 段或批次那一格：实际履约发生项的依据指一个运输段，摆「段 …」；报关费摆它的报关批次；别的发生项（失败尝试等）摆它的范围；人工
 * 登记的没有发生项，摆它是哪一种、指着哪个报关批次。都没有就说没读到，不拿协议引用充数。
 */
export function costScopeText(
  cost: Pick<SupplierExpectedCostRecord, 'version' | 'occurrenceReason' | 'occurrenceScope' | 'occurrenceBasis'>,
): string {
  if (cost.version.startsWith(adjustmentVersionPrefix)) {
    const kind = `人工登记（${adjustmentKindLabels[cost.occurrenceReason] ?? cost.occurrenceReason}）`;
    return cost.occurrenceScope ? `${kind} 报关批次 ${cost.occurrenceScope}` : kind;
  }
  if (!cost.occurrenceScope) return cost.occurrenceReason === 'CUSTOMS_CLEARANCE' ? '报关批次未读到' : '段未读到';
  if (cost.occurrenceReason === 'CUSTOMS_CLEARANCE') return `报关批次 ${cost.occurrenceScope}`;
  return cost.occurrenceBasis?.startsWith('FULFILLMENT-SEGMENT/') ? `段 ${cost.occurrenceScope}` : `范围 ${cost.occurrenceScope}`;
}

export function expectedCostOptionLabel(cost: SupplierExpectedCostRecord, supplierName: (id: string) => string): string {
  return [
    costMembersText(cost),
    costScopeText(cost),
    cost.supplier ? supplierName(cost.supplier) : '供应商未记',
    feeItemLabel(cost.feeItem),
    formatMoney(cost.settlementAmount, cost.settlementCurrency),
  ].join(' · ');
}
