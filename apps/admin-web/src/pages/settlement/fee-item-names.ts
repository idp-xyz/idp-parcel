// 费用项目的名称（费用项目目录，GET /settlement-fee-items）：各页把「IDP-FEE-FREIGHT」显示成「运费」。名称是租户在结算参数页
// 「费用项目」那本册上起的；页面只改显示，请求与表单里的值仍是编码。
//
// 查不到按编码显示：目录读不回来（没有授予、依赖故障）、还没起名（迁移收进来的编码）、目录之外的编码，都示出编码本身——一次
// 读不到不能当成「没有这个项目」。本文件是纯函数，node:test 钉着；取数与订阅在 use-fee-item-names.ts。

import type { ApiResult } from '../catalogue-api';

export interface FeeItemRecord {
  feeItem: string;
  /** 缺席：迁移收进来、还没起名的编码。 */
  name?: string;
  revision: number;
  registeredAt: string;
}

export interface FeeItemListResponseBody {
  outcome: string;
  items: FeeItemRecord[];
}

/** 编码 → 名称；只收起了名的。 */
export type FeeItemNames = ReadonlyMap<string, string>;

export const emptyFeeItemNames: FeeItemNames = new Map();

let currentNames: FeeItemNames = emptyFeeItemNames;

export function currentFeeItemNames(): FeeItemNames {
  return currentNames;
}

export function setCurrentFeeItemNames(names: FeeItemNames): void {
  currentNames = names;
}

/** 目录的答复折成名表；读不回答 null（调用方不拿空表盖掉已有的）。 */
export function feeItemNamesFromAnswer(answer: ApiResult<FeeItemListResponseBody>): FeeItemNames | null {
  if (answer.kind !== 'outcome') return null;
  return new Map(answer.body.items.filter((item) => item.name).map((item) => [item.feeItem, item.name as string]));
}

/** 费用项目的显示名：起了名的显示名称，否则显示编码。 */
export function feeItemLabel(code: string, names: FeeItemNames = currentNames): string {
  return names.get(code) || code;
}

/** 名称连编码：配置页与技术详情里人要对得上编码时用，例如「运费（IDP-FEE-FREIGHT）」。没起名就是编码本身。 */
export function feeItemWithCode(code: string, names: FeeItemNames = currentNames): string {
  const name = names.get(code);
  return name ? `${name}（${code}）` : code;
}
