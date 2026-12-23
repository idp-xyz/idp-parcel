// 信用额度按元填。册上只记最小货币单位的数额、不记币种，算占用时按结算那边的币种比；所以换算用哪种货币由填的人点明。
import type { SettlementPolicyRecord } from './api';
import { creditRatioBaseLabels, labelOf } from './presentation';
import { amountInputOf, amountMinorOf, amountTextProblem, basisPointsOf, percentProblem, type ScaleOf } from './claim-compensation-terms';

/** 这家公司的账期用着哪几种货币，用得多的在前。 */
export function creditCurrencies(policies: readonly Pick<SettlementPolicyRecord, 'method' | 'legalEntity' | 'currency'>[], legalEntity: string): string[] {
  const count = new Map<string, number>();
  for (const p of policies) if (p.method === 'TERMS' && (!legalEntity || p.legalEntity === legalEntity)) count.set(p.currency, (count.get(p.currency) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([currency]) => currency);
}

/** 填的金额换成最小货币单位的整数文本；换不了答原因。空着就是空着，0 是「不给信用」，两样不能混。 */
export function minorTextOf(raw: string, currency: string, scaleOf?: ScaleOf): { minor: string; issue?: string } {
  if (!raw.trim()) return { minor: '' };
  const issue = amountTextProblem(raw, currency, scaleOf);
  return issue !== null ? { minor: '', issue } : { minor: String(amountMinorOf(raw, currency, scaleOf)) };
}
export const majorTextOf = (minor: string, currency: string, scaleOf?: ScaleOf) =>
  !minor.trim() ? '' : Number(minor) === 0 ? '0' : currency ? amountInputOf(Number(minor), currency, scaleOf) : '';

/** 比例按百分数填；册上记万分数。 */
export function pointsTextOf(raw: string): { points: string; issue?: string } {
  const issue = percentProblem(raw);
  const points = basisPointsOf(raw);
  return issue !== null ? { points: '', issue } : { points: points === undefined ? '' : String(points) };
}
export const percentInputOf = (points: string) => (points.trim() ? String(Number(points) / 100) : '');

const grouped = (n: number, digits: number) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
/** 册上不记币种，只能按常见的两位小数念；日元这类没有小数的币种另写一句，免得读差一百倍。 */
export const creditLimitText = (minor: number) => (minor === 0 ? '0，不给信用' : `${grouped(minor / 100, 2)}（日元等没有小数的币种是 ${grouped(minor, 0)}）`);
/** 早先登的比例可以没写相对什么算，那种折不出额度，单独说明；认不得的基数码原样显。 */
export const creditRatioText = (points: number, base?: string) => (base ? `${labelOf(creditRatioBaseLabels, base)}的 ${points / 100}%` : `${points / 100}%，没写按什么算`);
