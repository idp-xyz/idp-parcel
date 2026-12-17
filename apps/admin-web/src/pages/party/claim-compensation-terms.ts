// 赔付规则一行怎么写、怎么念、怎么举例。规则里比例是万分比、金额是最小币单位；人读写的是百分数和主单位金额，换算都在这里，
// 列表、预览摘要、发布表单与索赔详情取同一套说法。
//
// 赔多少由结算那边算（settlement-accounting 的 ComputeClaimCompensation）：货值减免赔额，乘比例，再不超过每件与每公斤两道上限里低的
// 那道。这里的例子照同一个次序举，只给人看，不参与任何判断。
//
// 纯函数，node:test 直接跑。

import { currencyMinorScale } from '../refdata-names';
import { formatMoney, majorOfMinor, minorOfMajor } from '../settlement/money';
import { claimKindWord } from './claim-deadline-terms';
import { labelOf } from './presentation';
import { noReferenceTitles, type ReferenceTitles } from './reference-titles';

/** 按什么价值赔。客户服务规则与供应商协议同用这几个词，所以不说是谁来证明。词由服务端词表给，这里只配中文；不赔货值这一格决定表单摆不摆货值那几格。 */
export const compensationBasisLabels: Record<string, string> = {
  DECLARED_VALUE: '按客户申报的货值',
  PROVEN_VALUE: '按凭据证明的货值',
  NO_GOODS_VALUE: '不赔货值',
};

export const noGoodsValue = 'NO_GOODS_VALUE';

/** 金额的小数位从哪来；不传取基础数据币种目录。没读到时答 undefined，调用方不猜。 */
export type ScaleOf = (currency: string) => number | undefined;

const catalogueScale: ScaleOf = (currency) => currencyMinorScale(currency);

/** 万分比的屏上写法：5000 → 「50%」，1250 → 「12.5%」。 */
export function percentText(basisPoints: number): string {
  return `${basisPoints / 100}%`;
}

/** 人填的百分数 → 万分比；留空、读不出、小数多于两位时没有。 */
export function basisPointsOf(raw: string): number | undefined {
  const value = minorOfMajor(raw, 2);
  return value === null || value > BigInt(Number.MAX_SAFE_INTEGER) ? undefined : Number(value);
}

export function percentProblem(raw: string): string | null {
  return raw.trim() === '' || basisPointsOf(raw) !== undefined ? null : '写百分数，例如 50 或 12.5；小数至多两位';
}

/** 人填的主单位金额 → 最小币单位；留空、币种小数位没读到、读不出时没有。 */
export function amountMinorOf(raw: string, currency: string, scaleOf: ScaleOf = catalogueScale): number | undefined {
  const scale = scaleOf(currency.trim());
  const minor = scale === undefined || raw.trim() === '' ? null : minorOfMajor(raw, scale);
  return minor === null || minor > BigInt(Number.MAX_SAFE_INTEGER) ? undefined : Number(minor);
}

/** 免赔与上限三格的本地问题：只说换不成最小币单位的那几种，其余由服务端答。 */
export function amountTextProblem(raw: string, currency: string, scaleOf: ScaleOf = catalogueScale): string | null {
  if (raw.trim() === '' || amountMinorOf(raw, currency, scaleOf) !== undefined) return null;
  if (currency.trim() === '') return '先选币种';
  const scale = scaleOf(currency.trim());
  if (scale === undefined) return '这个币种的小数位还没读到，稍后再试';
  return scale === 0 ? '写金额，这个币种没有小数' : `写金额，例如 100.00；小数至多 ${scale} 位`;
}

/** 登记过的金额还原成输入框里的写法。小数位没读到时写明是最小单位：那样的字换不回去，表单会拦下，不会把 15000 当成一万五千元。 */
export function amountInputOf(minor: number | undefined, currency: string | undefined, scaleOf: ScaleOf = catalogueScale): string {
  if (!minor) return '';
  const scale = currency === undefined ? undefined : scaleOf(currency);
  return scale === undefined ? `${minor}（最小币单位）` : majorOfMinor(BigInt(minor), scale);
}

/** 一行赔付规则。金额在规则读口是数、在赔付核定读口是整数串，两种都收。 */
export interface CompensationTermsView {
  claimKind?: string;
  basis: string;
  ratioBasisPoints?: number;
  currency?: string;
  deductibleMinor?: number | string;
  parcelCapMinor?: number | string;
  kilogramCapMinor?: number | string;
  freightRefundBasisPoints?: number;
}

function money(minor: number | string | undefined, currency: string | undefined): string | null {
  return minor === undefined || Number(minor) === 0 ? null : formatMoney(String(minor), currency ?? '');
}

/** 一行赔付规则的内容，不带索赔类型：「按客户申报的货值赔 100%，免赔 5.00 USD，每件最多 100.00 USD；运费退 50%」。 */
export function compensationTermsText(terms: CompensationTermsView): string {
  const refund = terms.freightRefundBasisPoints ?? 0;
  if (terms.basis === noGoodsValue) return refund === 0 ? '不赔' : `不赔货值；运费退 ${percentText(refund)}`;
  const deductible = money(terms.deductibleMinor, terms.currency);
  const perParcel = money(terms.parcelCapMinor, terms.currency);
  const perKilogram = money(terms.kilogramCapMinor, terms.currency);
  const goods = [
    `${labelOf(compensationBasisLabels, terms.basis)}赔 ${percentText(terms.ratioBasisPoints ?? 0)}`,
    deductible && `先减免赔 ${deductible}`,
    perParcel && `每件最多 ${perParcel}`,
    perKilogram && `每公斤最多 ${perKilogram}`,
  ].filter(Boolean);
  return `${goods.join('，')}；${refund === 0 ? '不退运费' : `运费退 ${percentText(refund)}`}`;
}

/** 列表与摘要里的一行：「丢失：按客户申报的货值赔 100%，每件最多 100.00 USD；运费退 100%」。 */
export function claimCompensationText(terms: CompensationTermsView, titles: ReferenceTitles = noReferenceTitles): string {
  return `${terms.claimKind ? claimKindWord(terms.claimKind, titles) : '全部类型'}：${compensationTermsText(terms)}`;
}

function shareOf(amount: bigint, basisPoints: number): bigint {
  return (amount * BigInt(basisPoints) * 2n + 10000n) / 20000n;
}

const exampleKilograms = 2n;

/**
 * 用一件两公斤的包裹把这一行走一遍，让人看得见免赔和两道上限谁先起作用。只在写了免赔或上限时举：只有一个比例的行，例子说的就是
 * 规则本身。
 */
export function compensationExample(terms: CompensationTermsView, scaleOf: ScaleOf = catalogueScale): string | null {
  const currency = terms.currency ?? '';
  const scale = currency === '' ? undefined : scaleOf(currency);
  const ratio = terms.ratioBasisPoints ?? 0;
  const [deductible, perParcel, perKilogram] = [terms.deductibleMinor, terms.parcelCapMinor, terms.kilogramCapMinor].map((minor) => BigInt(minor ?? 0));
  if (terms.basis === noGoodsValue || terms.basis === '' || scale === undefined || ratio <= 0 || ratio > 10000) return null;
  if (deductible === 0n && perParcel === 0n && perKilogram === 0n) return null;
  const show = (minor: bigint) => formatMoney(minor.toString(), '', currency);
  const loss = 10n ** BigInt(scale) * 200n;
  const left = loss > deductible ? loss - deductible : 0n;
  const shared = shareOf(left, ratio);
  const steps = [`货值 ${show(loss)} ${currency}、重 ${exampleKilograms} 公斤的一件：`];
  const base = deductible > 0n ? `减免赔 ${show(deductible)} 后是 ${show(left)}，` : '';
  steps.push(`${base}赔 ${percentText(ratio)} 是 ${show(shared)}`);
  const byWeight = perKilogram * exampleKilograms;
  const caps = [
    perParcel > 0n ? { amount: perParcel, words: `每件最多 ${show(perParcel)}` } : null,
    perKilogram > 0n ? { amount: byWeight, words: `${exampleKilograms} 公斤最多 ${show(byWeight)}` } : null,
  ].filter((cap): cap is { amount: bigint; words: string } => cap !== null);
  for (const cap of caps) steps.push(`，${cap.words}`);
  const payable = caps.reduce((least, cap) => (cap.amount < least ? cap.amount : least), shared);
  steps.push(`，所以赔 ${show(payable)} ${currency}。`);
  return `例如${steps.join('')}`;
}
