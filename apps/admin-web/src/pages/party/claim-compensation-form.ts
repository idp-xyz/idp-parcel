// 一行赔付规则的草稿：客户服务规则（赔给客户多少）与供应商协议（供应商赔我们多少）两张表单同一种行，草稿、路径、本地问题与载荷只写这一份。
// 比例填百分数、金额填主单位，换算在 claim-compensation-terms.ts。纯函数，node:test 直接跑。

import {
  amountInputOf,
  amountMinorOf,
  amountTextProblem,
  basisPointsOf,
  noGoodsValue,
  percentProblem,
  type CompensationTermsView,
  type ScaleOf,
} from './claim-compensation-terms';
import type { ClaimCompensationRulePayload } from './publication-draft-api';

/** 索赔类型（空即管全部类型）、按什么价值赔，比例与退运费填百分数，三格金额填主单位。 */
export interface ClaimCompensationDraft {
  claimKind: string;
  basis: string;
  ratio: string;
  currency: string;
  deductible: string;
  parcelCap: string;
  kilogramCap: string;
  freightRefund: string;
}

export function emptyClaimCompensationDraft(): ClaimCompensationDraft {
  return { claimKind: '', basis: '', ratio: '', currency: '', deductible: '', parcelCap: '', kilogramCap: '', freightRefund: '' };
}

/** 登记过的一行还原成人填的写法。 */
export function claimCompensationDraftOf(row: ClaimCompensationRulePayload, scaleOf?: ScaleOf): ClaimCompensationDraft {
  return {
    claimKind: row.claimKind ?? '',
    basis: row.basis,
    ratio: row.ratioBasisPoints ? String(row.ratioBasisPoints / 100) : '',
    currency: row.currency ?? '',
    deductible: amountInputOf(row.deductibleMinor, row.currency, scaleOf),
    parcelCap: amountInputOf(row.parcelCapMinor, row.currency, scaleOf),
    kilogramCap: amountInputOf(row.kilogramCapMinor, row.currency, scaleOf),
    freightRefund: row.freightRefundBasisPoints ? String(row.freightRefundBasisPoints / 100) : '',
  };
}

/** 这一行摆不摆货值那几格：选了按什么价值赔才有比例、免赔与上限可言，不赔货值的行只剩退运费。 */
export function compensationRowCoversGoods(row: Pick<ClaimCompensationDraft, 'basis'>): boolean {
  return row.basis !== '' && row.basis !== noGoodsValue;
}

const goodsTermKeys = ['ratioBasisPoints', 'currency', 'deductibleMinor', 'parcelCapMinor', 'kilogramCapMinor'] as const;

/** 一行认领的路径，也是 ClaimCompensationRow 显问题的路径；`path` 是这一行自己在载荷里的位置。 */
export function compensationRowPaths(row: ClaimCompensationDraft, path: string): string[] {
  const goods = compensationRowCoversGoods(row) ? goodsTermKeys.map((key) => `${path}.${key}`) : [];
  return [path, `${path}.claimKind`, `${path}.basis`, ...goods, `${path}.freightRefundBasisPoints`];
}

/** 换不成万分比与最小币单位的格；其余由服务端答。 */
export function compensationRowLocalProblems(row: ClaimCompensationDraft, path: string, scaleOf?: ScaleOf): Record<string, string[]> {
  const found: [string, string | null][] = [['freightRefundBasisPoints', percentProblem(row.freightRefund)]];
  if (compensationRowCoversGoods(row)) {
    found.push(
      ['ratioBasisPoints', percentProblem(row.ratio)],
      ['deductibleMinor', amountTextProblem(row.deductible, row.currency, scaleOf)],
      ['parcelCapMinor', amountTextProblem(row.parcelCap, row.currency, scaleOf)],
      ['kilogramCapMinor', amountTextProblem(row.kilogramCap, row.currency, scaleOf)],
    );
  }
  return Object.fromEntries(found.flatMap(([key, problem]) => (problem === null ? [] : [[`${path}.${key}`, [problem]]])));
}

/** 一行赔付草稿 → 载荷：没填的格不送；不赔货值的行不带货值那几格，草稿里留着的旧值不跟着出去。 */
export function claimCompensationPayloadOf(row: ClaimCompensationDraft, scaleOf?: ScaleOf): ClaimCompensationRulePayload {
  const item: ClaimCompensationRulePayload = { basis: row.basis.trim() };
  const put = <Key extends keyof ClaimCompensationRulePayload>(key: Key, value: ClaimCompensationRulePayload[Key] | '') => {
    if (value !== undefined && value !== '') item[key] = value;
  };
  put('claimKind', row.claimKind.trim());
  if (compensationRowCoversGoods(row)) {
    put('ratioBasisPoints', basisPointsOf(row.ratio));
    put('currency', row.currency.trim());
    put('deductibleMinor', amountMinorOf(row.deductible, row.currency, scaleOf));
    put('parcelCapMinor', amountMinorOf(row.parcelCap, row.currency, scaleOf));
    put('kilogramCapMinor', amountMinorOf(row.kilogramCap, row.currency, scaleOf));
  }
  put('freightRefundBasisPoints', basisPointsOf(row.freightRefund));
  return item;
}

/** 一行赔付草稿的说法，给例子用；还没选按什么赔时没有例子可举。 */
export function claimCompensationTermsOf(row: ClaimCompensationDraft, scaleOf?: ScaleOf): CompensationTermsView {
  return claimCompensationPayloadOf(row, scaleOf);
}
