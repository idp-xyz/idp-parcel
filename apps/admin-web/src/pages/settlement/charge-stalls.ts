import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { rowsOfRegister, stallCauseText, type SettlementParameterRow } from './parameters';

// 客户费用页上「停着没算出来的」那一句：费用册是空的不等于没有费用要收——计费停在缺参数上时一笔都不会进册。停着的在
// 结算参数页的「待处理」签，这里只数客户费用那一侧（停因来源以 SELL_ 起头的），按停因合计，并指过去。

/** 结算参数页把签放进地址查询串的键。 */
export const SETTLEMENT_PARAMETERS_TAB_PARAM = 'tab';
/** 待处理签的签名。 */
export const STALLS_TAB = 'stalls';

/** 去结算参数页待处理签的地址。 */
export const settlementStallsHash = hashWithQueryValue('#/settlement-parameters', SETTLEMENT_PARAMETERS_TAB_PARAM, STALLS_TAB);

/** 地址上点名的签；不在这一页的签里就是没点名。 */
export function settlementParametersTabOf(hash: string, tabs: readonly string[]): string | undefined {
  const tab = hashQueryValue(hash, SETTLEMENT_PARAMETERS_TAB_PARAM);
  return tabs.includes(tab) ? tab : undefined;
}

export function customerChargeStallsOf(rows: readonly SettlementParameterRow[]): SettlementParameterRow[] {
  return rowsOfRegister(rows, 'billing-stall').filter((row) => (row.fields.source ?? '').startsWith('SELL_'));
}

/** 「有 N 笔客户费用停着没算出来：停因（几笔）；…」。没有停着的答 undefined。 */
export function customerChargeStallNote(stalls: readonly SettlementParameterRow[]): string | undefined {
  if (stalls.length === 0) return undefined;
  const counts = new Map<string, number>();
  for (const row of stalls) {
    const cause = stallCauseText(row.fields.cause);
    counts.set(cause, (counts.get(cause) ?? 0) + 1);
  }
  const causes = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([cause, count]) => `${cause}（${count} 笔）`)
    .join('；');
  return `有 ${stalls.length} 笔客户费用停着没算出来：${causes}。补登对应的参数之后会自己续办，不用逐件重推。`;
}

/** 客户费用册为空时的那一句：有停着的就说停着，不说「收寄、签收之后会自动算出来」。 */
export function customerChargeEmptyDescription(stalls: readonly SettlementParameterRow[]): string {
  const note = customerChargeStallNote(stalls);
  return note
    ? `${note}去「结算参数」的「待处理」看停在哪一格。`
    : '运单收寄、签收之后系统会按价格表自动算出费用，这里会随之出现；页面不会预置任何费用。';
}
