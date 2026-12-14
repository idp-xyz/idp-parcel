// 收款账户两格的当场提示：账号像 IBAN 时核它的校验位，SWIFT / BIC 看形状。都只是提醒，不拦保存——账号的形状各国各行
// 不一样，领域层有意不判（收款账户照录入原样存），页面只在两种全球统一、算得出对错的写法上帮人挡一下抄错。

import type { RegistrationNumberHint } from './registration-number-hint';

/** IBAN 的形状：两位国家码、两位校验位、其后 11 至 30 位字母数字（ISO 13616）。中间的空格不算。 */
const ibanShape = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;

/** 前四位挪到末尾、字母换成 10 至 35，整串对 97 取余得 1 即校验位对（ISO 7064 MOD 97-10）。 */
function ibanCheckPasses(compact: string): boolean {
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** 账号不像 IBAN（国内账号、纯数字账号）时不说话。 */
export function accountNumberHintOf(accountNumber: string): RegistrationNumberHint | null {
  const compact = accountNumber.replace(/\s+/g, '').toUpperCase();
  if (!ibanShape.test(compact)) return null;
  return ibanCheckPasses(compact)
    ? { tone: 'good', text: '是 IBAN，校验位对得上。' }
    : { tone: 'warn', text: '看着是 IBAN，但校验位对不上：多半抄错了一位，请对着开户资料重核。' };
}

/** SWIFT / BIC：4 位银行代码、2 位国家码、2 位地区码，可再带 3 位分行码（ISO 9362）。 */
const bicShape = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;

export function swiftCodeHintOf(swiftCode: string): RegistrationNumberHint | null {
  const typed = swiftCode.trim();
  if (typed === '' || bicShape.test(typed.toUpperCase())) return null;
  return { tone: 'warn', text: 'SWIFT / BIC 通常是 8 位或 11 位：4 位银行代码、2 位国家码、2 位地区码，可再带 3 位分行码。' };
}
