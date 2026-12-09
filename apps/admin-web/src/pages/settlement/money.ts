// 金额的屏上写法。放在纯 .ts 里是为了 node:test 能直接钉：测试链按 CommonJS 发射，引 tsx 就得把 React 带进来。

import { currencyMinorScale, currentRefdataNames, type RefdataNames } from '../refdata-names';

/**
 * 最小币单位的整数串原样加千分位，不换单位。只给刻意要露出最小单位的地方用（技术详情里的「最小币单位」一格）；
 * 非纯数字的串原样回显。
 */
export function formatMinorAmount(amount: string | undefined, currency: string): string {
  if (amount === undefined) return '';
  const grouped = /^-?\d+$/.test(amount) ? amount.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : amount;
  return currency ? `${grouped} ${currency}` : grouped;
}

/**
 * 金额按币种的主单位写：传输用的是最小币单位的十进制计数串，小数位取基础数据币种目录（currencyMinorScale），页面不替币种猜。
 * 不换算会把 9100（91.00 元）写成「9,100 CNY」，财务照着读就差了一百倍。目录还没读到、码不在目录里、或串不是整数时，
 * 退回最小单位的写法。
 *
 * currency 为空串时只出数、不带币种码；这时用 scaleCurrency 指明按哪个币种的小数位换算（同一行已在别处写了币种码的格）。
 */
export function formatMoney(
  amount: string | undefined,
  currency: string,
  scaleCurrency: string = currency,
  names: RefdataNames = currentRefdataNames(),
): string {
  if (amount === undefined) return '';
  const scale = scaleCurrency ? currencyMinorScale(scaleCurrency, names) : undefined;
  if (scale === undefined || !Number.isInteger(scale) || scale < 0 || scale > 3 || !/^-?\d+$/.test(amount)) {
    return formatMinorAmount(amount, currency);
  }
  const negative = amount.startsWith('-');
  const digits = negative ? amount.slice(1) : amount;
  const padded = digits.padStart(scale + 1, '0');
  const whole = scale === 0 ? padded : padded.slice(0, -scale);
  const fraction = scale === 0 ? '' : padded.slice(-scale);
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = `${negative ? '-' : ''}${fraction === '' ? grouped : `${grouped}.${fraction}`}`;
  return currency ? `${text} ${currency}` : text;
}

/** 最小币单位的整数串是不是正数。0、全零串与非整数串都不算——「已扣多少」这种格靠它分辨「没扣」与「扣了一部分」。 */
export function isPositiveMinorAmount(amount: string | undefined): boolean {
  return amount !== undefined && /^\d+$/.test(amount) && /[1-9]/.test(amount);
}
