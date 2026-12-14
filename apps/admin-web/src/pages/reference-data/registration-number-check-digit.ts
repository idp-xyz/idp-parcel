// 注册号校验位的页面纯逻辑：各算法叫什么，以及在页面这一侧先算一遍。node:test 钉着。
//
// 判号以服务端为准（参与方与商业领域的 RegistrationNumberCheckDigit，算法的出处写在那里）。页面这一侧只为「试一个号」
// 当场给答案：选了算法、填了号，不必先登记再去登记公司主体才知道选得对不对。两边各有一套已知答案的测试，取的是同一批号。

import { formatShapeOf } from './registration-number-format';

/** 算法原词 → 给人看的叫法。原词即服务端封闭集的原词；集外的（页面比服务端旧）原样显示。 */
export const checkDigitWords: Readonly<Record<string, { name: string; hint: string }>> = {
  CN_UNIFIED_SOCIAL_CREDIT: { name: '统一社会信用代码的校验码', hint: 'GB 32100-2015，18 位里最后一位是校验码' },
  JP_CORPORATE_NUMBER: { name: '日本法人番号的检查数字', hint: '13 位里最左一位是检查数字' },
  LUHN: { name: '卢恩算法', hint: '整个号都是数字、最右一位是校验位，如法国 SIREN' },
  FI_BUSINESS_ID: { name: '芬兰企业识别号的校验位', hint: '写作 7 位数字、连字符、1 位校验位' },
  ISO_7064_MOD_11_10: { name: 'ISO 7064 MOD 11,10', hint: '整个号都是数字、最右一位是校验位，如克罗地亚的 MBS 与 OIB' },
  SI_REGISTRATION_NUMBER: { name: '斯洛文尼亚主体登记号的校验位', hint: '前 7 位里最后一位是校验位，其后的 3 位标主体的各部分' },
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

const finlandBusinessIdWeights = [7, 9, 10, 5, 8, 4, 2];

function finlandBusinessIdPasses(text: string): boolean {
  if (!/^[0-9]{7}-[0-9]$/.test(text)) return false;
  const sum = finlandBusinessIdWeights.reduce((total, weight, position) => total + Number(text[position]) * weight, 0);
  const remainder = sum % 11;
  // 余 1 时 11 − 1 = 10 不是一位数字，这样的序号不发。
  if (remainder === 1) return false;
  return Number(text[8]) === (remainder === 0 ? 0 : 11 - remainder);
}

function iso7064Mod1110Passes(text: string): boolean {
  if (!/^[0-9]{2,}$/.test(text)) return false;
  let product = 10;
  for (const digit of text.slice(0, -1)) {
    const sum = (Number(digit) + product) % 10 || 10;
    product = (sum * 2) % 11;
  }
  return Number(text[text.length - 1]) === (11 - product) % 10;
}

const sloveniaRegistrationNumberWeights = [7, 6, 5, 4, 3, 2];

function sloveniaRegistrationNumberPasses(text: string): boolean {
  if (!/^[0-9]{7}(?:.{3})?$/.test(text)) return false;
  const remainder = sloveniaRegistrationNumberWeights.reduce((total, weight, position) => total + Number(text[position]) * weight, 0) % 11;
  // 余 0 的序号不发；余 1 时 11 − 1 = 10，校验位取 0。
  if (remainder === 0) return false;
  return Number(text[6]) === (11 - remainder) % 10;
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
    case 'FI_BUSINESS_ID':
      return finlandBusinessIdPasses(number);
    case 'ISO_7064_MOD_11_10':
      return iso7064Mod1110Passes(number);
    case 'SI_REGISTRATION_NUMBER':
      return sloveniaRegistrationNumberPasses(number);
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
    case 'ISO_7064_MOD_11_10':
      return !shape.digitsOnly ? 'ISO 7064 MOD 11,10 要求整个号都是数字，这条格式里有字母或固定文字，按它登记的号都会被校验位拦下。' : null;
    case 'SI_REGISTRATION_NUMBER':
      return shape.max < 7 || shape.min > 10 ? '斯洛文尼亚主体登记号是 7 位或 10 位，这条格式放不进它，按它登记的号都会被校验位拦下。' : null;
    case 'FI_BUSINESS_ID':
      // 形态固定是「7 位数字、连字符、1 位数字」；这里只粗看总长，细处由试号去验。
      return shape.min > 9 || shape.max < 9 ? '芬兰企业识别号写作 7 位数字、连字符、1 位校验位，共 9 个字符，这条格式放不进它，按它登记的号都会被校验位拦下。' : null;
    default:
      return null;
  }
}
