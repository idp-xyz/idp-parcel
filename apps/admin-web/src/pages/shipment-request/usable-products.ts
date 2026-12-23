// 替客户录单时「服务产品」那一格的候选：这一户此刻哪些产品接得了、其余差什么。判法全在服务端（checkAcceptanceOf，与接单时
// 同一套），这里只把答复摆成候选与说明。读不到、没登接单依据、或一个都接不了时退回手填：依据补齐之前运单照样可以先录进来。
import type { ApiResult } from '../catalogue-api';
import type { AcceptanceCheckListResponseBody } from '../party/api';
import { checkGroups, gapText } from '../party/customer-cover';

export type ProductChoices =
  | { kind: 'noCustomer' }
  | { kind: 'reading' }
  /** 从 usable 里选；unusable 一句一种缘故。 */
  | { kind: 'pick'; usable: string[]; unusable: UnusableProducts[] }
  /** 照客户的说法手填，why 说清为什么没有得选。 */
  | { kind: 'type'; why: string };

export interface UnusableProducts {
  products: string[];
  why: string;
}

const typedAnyway = '先照客户的说法填；运单会停在待受理，补齐后再继续。';

export function productChoicesOf(customerAccountId: string, answer: ApiResult<AcceptanceCheckListResponseBody> | null): ProductChoices {
  if (customerAccountId.trim() === '') return { kind: 'noCustomer' };
  if (answer === null) return { kind: 'reading' };
  if (answer.kind !== 'outcome') return { kind: 'type', why: '这次没读到这个客户能用哪些产品，照客户的说法填。' };
  const check = answer.body.checks.find((c) => c.customerAccountId === customerAccountId);
  if (!check || check.results.length === 0) return { kind: 'type', why: `这个客户还没登接单依据，${typedAnyway}` };
  const groups = checkGroups(check);
  const usable = groups.filter((g) => g.ready);
  const unusable = groups.filter((g) => !g.ready).map((g) => ({ products: g.products, why: gapText(g) }));
  // 接单依据不看产品，或范围里一个在用的产品都没有：答复里没有产品可选。
  if (!check.results.some((r) => r.serviceProduct)) {
    return { kind: 'type', why: usable.length ? '这个客户接单不分产品，照客户的说法填。' : `这个客户现在接不了单（${unusable[0].why}），${typedAnyway}` };
  }
  if (usable.length === 0) return { kind: 'type', why: `这个客户现在没有能用的产品（${[...new Set(unusable.map((u) => u.why))].join('；')}），${typedAnyway}` };
  return { kind: 'pick', usable: usable.flatMap((g) => g.products), unusable };
}

const named = 3;

/** 用不了的那些，一种缘故一句；产品多了只点前几个的名。 */
export function unusableText(unusable: readonly UnusableProducts[], nameOf: (id: string) => string): string {
  return unusable.map(({ products, why }) => `${products.slice(0, named).map(nameOf).join('、')}${products.length > named ? ` 等 ${products.length} 个` : ''}：${why}`).join('；');
}
