// 计量单位换算的页面纯逻辑：给一个数与它的单位，算出同类别里另一个单位的量。node:test 钉着。
//
// 换算系数是精确十进制文本（1 磅 = 0.45359237 千克），所以全程用 BigInt 的分数算，不经浮点：70 磅经浮点会算成
// 31.751465899999997 千克。除得尽的原样写全；除不尽的（千克折磅）才取近似，并如实标出是近似。

import type { UnitRecord } from './api';

interface Fraction {
  numerator: bigint;
  denominator: bigint;
}

/** 十进制文本 → 分数。可带千分位逗号；负数、指数写法、空串与别的都答 null。 */
function fractionOf(text: string): Fraction | null {
  const plain = text.trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(plain)) return null;
  const [whole, fraction = ''] = plain.split('.');
  return { numerator: BigInt(whole + fraction), denominator: 10n ** BigInt(fraction.length) };
}

/** 除得尽就写全的上限：小数位超过它还没除尽的，当作除不尽取近似。目录里最长的定义值是十二位小数。 */
const EXACT_DIGITS = 18;
/** 取近似时留几位有效数字。 */
const SIGNIFICANT_DIGITS = 6;

function grouped(whole: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** numerator / denominator 四舍五入到 digits 位小数，写成十进制文本（去尾零，整数部分带千分位）。 */
function decimalText(value: Fraction, digits: number): string {
  const scale = 10n ** BigInt(digits);
  const scaled = (value.numerator * scale * 2n + value.denominator) / (value.denominator * 2n);
  const text = scaled.toString().padStart(digits + 1, '0');
  const whole = text.slice(0, text.length - digits);
  const fraction = digits === 0 ? '' : text.slice(-digits).replace(/0+$/, '');
  return fraction === '' ? grouped(whole) : `${grouped(whole)}.${fraction}`;
}

export interface ConvertedQuantity {
  /** 换算后的量，十进制文本。 */
  text: string;
  /** 真即一位不差；假即除不尽、text 是四舍五入后的近似。 */
  exact: boolean;
}

/**
 * 把 amount 个 from 换成以 to 计的量。不同类别没有换算、amount 读不成非负十进制数、系数读不出，都答 null。
 */
export function convertQuantity(amount: string, from: UnitRecord, to: UnitRecord): ConvertedQuantity | null {
  if (from.category !== to.category) return null;
  const quantity = fractionOf(amount);
  const fromFactor = fractionOf(from.factorToBase);
  const toFactor = fractionOf(to.factorToBase);
  if (quantity === null || fromFactor === null || toFactor === null || toFactor.numerator === 0n) return null;
  const value: Fraction = {
    numerator: quantity.numerator * fromFactor.numerator * toFactor.denominator,
    denominator: quantity.denominator * fromFactor.denominator * toFactor.numerator,
  };
  // 除得尽：分母乘上 10 的若干次方之后能整除分子。
  const exactScale = 10n ** BigInt(EXACT_DIGITS);
  if ((value.numerator * exactScale) % value.denominator === 0n) {
    return { text: decimalText(value, EXACT_DIGITS), exact: true };
  }
  // 除不尽：留六位有效数字。整数部分已占掉几位，小数就少留几位（至少两位）；不足 1 的从第一个非零位数起。
  const whole = value.numerator / value.denominator;
  let digits: number;
  if (whole > 0n) {
    digits = Math.max(2, SIGNIFICANT_DIGITS - whole.toString().length);
  } else {
    let leadingZeros = 0;
    let probe = value.numerator * 10n;
    while (probe < value.denominator && leadingZeros < 40) {
      probe *= 10n;
      leadingZeros += 1;
    }
    digits = leadingZeros + SIGNIFICANT_DIGITS;
  }
  return { text: decimalText(value, digits), exact: false };
}

/** amount 能不能当换算的输入：空着不算错（还没填），填了读不成数才算。 */
export function quantityProblem(amount: string): string | null {
  if (amount.trim() === '') return null;
  return fractionOf(amount) === null ? '填一个不带负号的数，如 70 或 12.5。' : null;
}
