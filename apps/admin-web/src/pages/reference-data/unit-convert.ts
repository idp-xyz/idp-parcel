// 换算只使用十进制文本和整数分数。显示取近似的结果不回填给计价，也不用来做下一次换算。
import type { UnitRecord } from './api';

interface Fraction {
  numerator: bigint;
  denominator: bigint;
}

const maxDigits = 48;
const significantDigits = 6;

export function quantityProblem(amount: string): string | null {
  const text = amount.trim();
  if (!text) return null;
  if (text.length > maxDigits * 2 || text.replace(/\D/g, '').length > maxDigits) return `最多输入 ${maxDigits} 位数字，含小数部分。`;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) {
    return text.includes(',') ? '逗号只用于千分位，小数请用点。例如 1.2 或 1,000.25。' : '请输入非负数，例如 70 或 12.5。';
  }
  return null;
}

function fractionOf(amount: string): Fraction | null {
  if (!amount.trim() || quantityProblem(amount)) return null;
  const [whole, fraction = ''] = amount.trim().replace(/,/g, '').split('.');
  return { numerator: BigInt(whole + fraction), denominator: 10n ** BigInt(fraction.length) };
}

// 最简分数的分母只含 2 和 5 时一定能除尽，所需小数位等于两者指数中较大的一个。
function exactPlaces({ numerator, denominator }: Fraction): number | null {
  let a = numerator;
  let b = denominator;
  while (b) [a, b] = [b, a % b];
  let rest = denominator / a;
  let places = 0;
  while (rest % 2n === 0n || rest % 5n === 0n) {
    if (rest % 2n === 0n) rest /= 2n;
    if (rest % 5n === 0n) rest /= 5n;
    places++;
  }
  return rest === 1n ? places : null;
}

// 用分子和分母的十进制长度定位首个有效数字。位数为负时需要在整数部分进位。
function roundedPlaces({ numerator, denominator }: Fraction): number {
  const power = numerator.toString().length - denominator.toString().length;
  const scale = 10n ** BigInt(Math.abs(power));
  const below = power < 0 ? numerator * scale < denominator : numerator < denominator * scale;
  return significantDigits - 1 - power + (below ? 1 : 0);
}

function decimalText({ numerator, denominator }: Fraction, places: number): string {
  const scale = 10n ** BigInt(Math.abs(places));
  if (places < 0) denominator *= scale;
  else numerator *= scale;
  const rounded = (numerator * 2n + denominator) / (denominator * 2n);
  const digits = Math.max(places, 0);
  const text = (places < 0 ? rounded * scale : rounded).toString().padStart(digits + 1, '0');
  const whole = text.slice(0, text.length - digits).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = digits === 0 ? '' : text.slice(-digits).replace(/0+$/, '');
  return fraction === '' ? whole : `${whole}.${fraction}`;
}

export interface ConvertedQuantity {
  text: string;
  exact: boolean;
}

export function convertQuantity(amount: string, from: UnitRecord, to: UnitRecord): ConvertedQuantity | null {
  if (from.category !== to.category || from.baseUnit !== to.baseUnit) return null;
  const quantity = fractionOf(amount);
  const source = fractionOf(from.factorToBase);
  const target = fractionOf(to.factorToBase);
  if (!quantity || !source?.numerator || !target?.numerator) return null;
  const value = {
    numerator: quantity.numerator * source.numerator * target.denominator,
    denominator: quantity.denominator * source.denominator * target.numerator,
  };
  const exact = exactPlaces(value);
  return { text: decimalText(value, exact ?? roundedPlaces(value)), exact: exact !== null };
}
