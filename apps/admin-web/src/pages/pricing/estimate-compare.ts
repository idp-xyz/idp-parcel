// 试算对照：一件包裹拿去几张价卡上算，一列一张、一行一项费用。列照服务端交回的次序，不按金额排、不标哪张好——挑哪家归网络与路由。
import type { PriceCardStatusCode } from '../../vocabulary/price-card';
import type { ApiResult } from '../catalogue-api';
import type { EstimateEvaluationRecord, EstimateMoney, EstimateResponseBody, PriceCardRecord } from './api';
import type { EstimateDraft } from './estimate-form';
import { chargeLineAmount, chargeLineName } from './presentation';
import { priceCardStatus } from './price-card-content';
import { serviceProductsCollide } from './service-products';

/** 算哪边的价：给客户的、供应商的，或两边对着看。 */
export type EstimateSide = 'SELL' | 'BUY' | 'BOTH';
export interface EstimateAsk {
  key: string;
  draft: EstimateDraft;
}

/** 选了业务范围就按范围各问一次（两边都看是两次），指名的价卡一张问一次。 */
export function asksOf(draft: EstimateDraft, side: EstimateSide, cards: readonly string[]): EstimateAsk[] {
  const sides = draft.scope.trim() === '' ? [] : side === 'BOTH' ? ['SELL', 'BUY'] : [side];
  return [...sides.map((direction) => ({ key: direction, draft: { ...draft, card: '', direction } })), ...cards.map((card) => ({ key: card, draft: { ...draft, card } }))];
}

export interface EstimateColumn {
  /** `编号@版本`。 */
  key: string;
  id: string;
  version: string;
  /** 价格方向；册上没有这一版又没算出来时是空串。 */
  direction: string;
  scope: string;
  /** 那一版的内容摘要；册上没有是空串。 */
  digest: string;
  /** 照计价的那个时间，这一版停用了没有、开始了没有；册上没有这一版是空串。服务端对指名的价卡只看有效期，不说它已经让位。 */
  standing: PriceCardStatusCode | '';
  /** 只因为被指名才在这里；按范围也找得到的，去掉指名它还在。 */
  named: boolean;
  /** 这张卡还缺哪几格，服务端的缺项码。 */
  missing: readonly string[];
  evaluation?: EstimateEvaluationRecord;
}
export interface EstimateRow {
  key: string;
  label: string;
  cells: ReadonlyMap<string, EstimateMoney>;
}
/** 没算成的一问：没有价卡、撞版、没答到。 */
export interface EstimateMiss {
  key: string;
  answer: ApiResult<EstimateResponseBody>;
}
export interface EstimateComparison {
  columns: EstimateColumn[];
  rows: EstimateRow[];
  misses: EstimateMiss[];
  /** 按范围找到的售价卡里真下单会撞上的几张：试算逐卡各算一份，不替人挑，撞上也照样算得出。 */
  clash: string[];
  /** 按范围问的售价没有答成（几版撞上、没答到）：这时说不准真会按哪张收，差多少也就说不准。 */
  sellUnsure: boolean;
}

/** `at` 是计价的那个时间。 */
export function comparisonOf(answers: readonly { ask: EstimateAsk; answer: ApiResult<EstimateResponseBody> }[], cards: readonly PriceCardRecord[], at: Date): EstimateComparison {
  const register = new Map(cards.map((c) => [`${c.planId}@${c.planVersion}`, c]));
  const columns = new Map<string, EstimateColumn>();
  const misses: EstimateMiss[] = [];
  const clash = new Set<string>();
  let sellUnsure = false;
  for (const { ask, answer } of answers) {
    if (answer.kind !== 'outcome' || answer.body.outcome !== 'FORMED') {
      misses.push({ key: ask.key, answer });
      if (ask.key === 'SELL' && !(answer.kind === 'outcome' && answer.body.outcome === 'PRICE_CARD_NOT_CONFIGURED')) sellUnsure = true;
      continue;
    }
    if (ask.key === 'SELL') {
      const found = answer.body.candidates.flatMap(({ plan }) => register.get(`${plan.id}@${plan.version}`) ?? []);
      for (const one of found) if (found.some((other) => other !== one && serviceProductsCollide(one.serviceProducts, other.serviceProducts))) clash.add(`${one.planId}@${one.planVersion}`);
    }
    for (const { plan, missing, evaluation } of answer.body.candidates) {
      const key = `${plan.id}@${plan.version}`;
      const card = register.get(key);
      // 按范围找到、又被指名的是同一张，只摆一列。
      if (columns.has(key)) continue;
      columns.set(key, { key, id: plan.id, version: plan.version, direction: evaluation?.direction ?? card?.direction ?? '', scope: card?.scope ?? '', digest: card?.contentDigest ?? '', standing: card ? priceCardStatus(card, at) : '', named: ask.key === key, missing: missing ?? [], evaluation });
    }
  }
  const all = [...columns.values()].sort((a, b) => sideRank(a) - sideRank(b));
  const rows = new Map<string, { label: string; cells: Map<string, EstimateMoney> }>();
  for (const column of all) {
    const seen = new Map<string, number>();
    for (const line of column.evaluation?.chargeLines ?? []) {
      const label = chargeLineName(line);
      // 一张卡上同名的两行各占一行，不并成一个数。
      const nth = (seen.get(label) ?? 0) + 1;
      seen.set(label, nth);
      const key = `${label}#${nth}`;
      const row = rows.get(key) ?? { label, cells: new Map<string, EstimateMoney>() };
      row.cells.set(column.key, chargeLineAmount(line));
      rows.set(key, row);
    }
  }
  return { columns: all, rows: [...rows].map(([key, row]) => ({ key, ...row })), misses, clash: [...clash], sellUnsure };
}

/** 给客户的在左、供应商的在右，别的在后；同一边保持服务端的次序。 */
const sideRank = (column: EstimateColumn) => (column.direction === 'SELL' ? 0 : column.direction === 'BUY' ? 1 : 2);

/**
 * 供应商的价和给客户的价差多少。只有一张售价、两边都算完、币种一样才算得出；说不准时不给。差额只是减一下，不代表这票的毛利：
 * 税、赔付与分摊都不在里面。
 */
export function gapToSell(columns: readonly EstimateColumn[], column: EstimateColumn): EstimateMoney | null {
  const sells = columns.filter((c) => c.direction === 'SELL');
  const sell = sells.length === 1 ? sells[0].evaluation?.total : undefined;
  const cost = column.direction === 'BUY' ? column.evaluation?.total : undefined;
  if (!sell || !cost || sell.currency !== cost.currency) return null;
  return { amount: minus(sell.amount, cost.amount), currency: sell.currency };
}

/** 十进制串相减：金额不走浮点。 */
export function minus(a: string, b: string): string {
  const scale = Math.max(...[a, b].map((v) => v.split('.')[1]?.length ?? 0));
  const whole = (v: string) => {
    const [head, tail = ''] = v.replace('-', '').split('.');
    return BigInt(head + tail.padEnd(scale, '0')) * (v.startsWith('-') ? -1n : 1n);
  };
  const left = whole(a) - whole(b);
  const digits = (left < 0n ? -left : left).toString().padStart(scale + 1, '0');
  return (left < 0n ? '-' : '') + (scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits);
}

/**
 * 按范围找不到售价卡时，是不是因为在用的都写明了产品：没指定产品就只用没写明的，指定了别的产品也用不上它们。答那几个产品，没有这种
 * 价卡答空。
 */
export function productsAskedFor(cards: readonly PriceCardRecord[], scope: string, at: Date): string[] {
  return [...new Set(cards.filter((c) => c.direction === 'SELL' && c.scope === scope && priceCardStatus(c, at) === 'IN_FORCE').flatMap((c) => c.serviceProducts ?? []))];
}

/** 粘进来的一串尺寸：`40x30x20`、`40*30*20 cm`、`40×30×20厘米`。认不出答 null。 */
export function sidesOf(pasted: string): { length: string; width: string; height: string; lengthUnit?: string } | null {
  const found = /^\s*(\d+(?:\.\d+)?)\s*[x×*✕ ]\s*(\d+(?:\.\d+)?)\s*[x×*✕ ]\s*(\d+(?:\.\d+)?)\s*(cm|厘米|公分|in|inch|英寸|")?\s*$/i.exec(pasted);
  if (!found) return null;
  const [, length, width, height, unit = ''] = found;
  const lengthUnit = /cm|厘米|公分/i.test(unit) ? 'CM' : unit ? 'IN' : undefined;
  return { length, width, height, ...(lengthUnit ? { lengthUnit } : {}) };
}
