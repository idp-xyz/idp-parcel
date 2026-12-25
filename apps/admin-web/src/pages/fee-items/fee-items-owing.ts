// 哪几项还有客户费用没进对账单。价格表停了或换了，先前算出来的费用照样等着几时算数、归在哪天，看价格表看不出来。

import type { ApiResult } from '../catalogue-api';
import { listSettlementCharges, registryConditions } from '../settlement/api';

/** 还没进对账单的几步。 */
const open = ['CONDITION_MISSING', 'AWAITING_BASIS', 'RATE_MISSING', 'READY', 'UNBILLED'];
/** 编码长，一次问得太多地址会放不下。 */
const atOnce = 40;

/** 一页里见到的就不再问，直到剩下的几项一笔都没有；有一次没答出来就整份重读。 */
export async function loadOwing(items: readonly string[]): Promise<ApiResult<string[]>> {
  const found: string[] = [];
  for (let start = 0; start < items.length; start += atOnce) {
    let left = items.slice(start, start + atOnce);
    while (left.length) {
      const answer = await listSettlementCharges(registryConditions('customer-charge', { filters: { feeItem: left, progress: open }, pageSize: 200 }));
      if (answer.kind !== 'outcome') return answer;
      const seen = new Set(answer.body.charges.map(({ feeItem }) => feeItem));
      const hit = left.filter((item) => seen.has(item));
      if (!hit.length) break;
      found.push(...hit);
      left = left.filter((item) => !seen.has(item));
    }
  }
  return { kind: 'outcome', status: 200, body: found };
}
