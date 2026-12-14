// 注册号校验位的页面纯逻辑：各算法叫什么，以及在页面这一侧先算一遍。node:test 钉着。
//
// 判号以服务端为准（参与方与商业领域的 RegistrationNumberCheckDigit，算法的出处写在那里）。页面这一侧只为「试一个号」
// 当场给答案：选了算法、填了号，不必先登记再去登记公司主体才知道选得对不对。两边各有一套已知答案的测试，取的是同一批号。

import { formatShapeOf } from './registration-number-format';

/** 算法原词 → 给人看的叫法。原词即服务端封闭集的原词；集外的（页面比服务端旧）原样显示。 */
export const checkDigitWords: Readonly<Record<string, { name: string; hint: string }>> = {
  CN_UNIFIED_SOCIAL_CREDIT: { name: '统一社会信用代码的校验码', hint: 'GB 32100-2015，18 位里最后一位是校验码' },
  JP_CORPORATE_NUMBER: { name: '日本法人番号的检查数字', hint: '13 位里最左一位是检查数字' },
  LUHN: { name: '卢恩算法', hint: '整个号都是数字、最右一位是校验位，如法国 SIREN / SIRET、瑞典组织号' },
};

export function checkDigitName(algorithm: string): string {
  return checkDigitWords[algorithm]?.name ?? algorithm;
}

const unifiedSocialCreditCharset = '0123456789ABCDEFGHJKLMNPQRTUWXY';
const unifiedSocialCreditWeights = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

function unifiedSocialCreditPasses(text: string): boolean {
  if (text.length !== 18) return false;
  let sum = 0;
  for (const [position, weight] of unifiedSocialCreditWeights.entries()) {
    const value = unifiedSocialCreditCharset.indexOf(text[position]);
    if (value < 0) return false;
    sum += value * weight;
  }
  // 余数为 0 时 31 − 0 不在字符集里，规则取 0。
  return text[17] === unifiedSocialCreditCharset[(31 - (sum % 31)) % 31];
}

function japanCorporateNumberPasses(text: string): boolean {
  if (!/^[0-9]{13}$/.test(text)) return false;
  let sum = 0;
  for (let fromRight = 1; fromRight <= 12; fromRight += 1) {
    sum += Number(text[13 - fromRight]) * (fromRight % 2 === 0 ? 2 : 1);
  }
  return Number(text[0]) === 9 - (sum % 9);
}

function luhnPasses(text: string): boolean {
  if (!/^[0-9]{2,}$/.test(text)) return false;
  let sum = 0;
  for (let fromRight = 0; fromRight < text.length; fromRight += 1) {
    let value = Number(text[text.length - 1 - fromRight]);
    if (fromRight % 2 === 1) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
  }
  return sum % 10 === 0;
}

/** 这个号的校验位对不对。不核对（空串）答 true；页面不认识的算法答 null（没法在这一侧算，由服务端判）。 */
export function checkDigitPasses(algorithm: string, number: string): boolean | null {
  switch (algorithm) {
    case '':
      return true;
    case 'CN_UNIFIED_SOCIAL_CREDIT':
      return unifiedSocialCreditPasses(number);
    case 'JP_CORPORATE_NUMBER':
      return japanCorporateNumberPasses(number);
    case 'LUHN':
      return luhnPasses(number);
    default:
      return null;
  }
}

/**
 * 选的算法与号的格式对不对得上；对不上时说为什么，对得上或看不出来（格式读不成、算法不认识）交回 null。
 *
 * 服务端先看格式再算校验位，算法遇到自己认不得的形状一律答不合格——所以「带字母前缀的格式配卢恩算法」登记得上，
 * 登上之后这一类的号却一个也过不了。这种配法没有人是故意的，表单上当场拦下。
 */
export function checkDigitFormatFault(algorithm: string, format: string): string | null {
  if (algorithm === '' || format.trim() === '') return null;
  const shape = formatShapeOf(format);
  if (shape === null) return null;
  switch (algorithm) {
    case 'CN_UNIFIED_SOCIAL_CREDIT':
      return shape.min > 18 || shape.max < 18 ? '统一社会信用代码是 18 位，这条格式放不进 18 位的号，按它登记的号都会被校验位拦下。' : null;
    case 'JP_CORPORATE_NUMBER':
      return shape.min > 13 || shape.max < 13 || !shape.digitsOnly ? '日本法人番号是 13 位数字，这条格式不是，按它登记的号都会被校验位拦下。' : null;
    case 'LUHN':
      return !shape.digitsOnly ? '卢恩算法要求整个号都是数字，这条格式里有字母或固定文字，按它登记的号都会被校验位拦下。' : null;
    default:
      return null;
  }
}
