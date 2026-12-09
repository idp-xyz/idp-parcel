import { formatMinorAmount } from '../settlement/money';

// 最小币单位整数串按币种目录的小数位写成主单位。小数位只来自目录（currencyMinorScale），这里不替币种猜。
// 目录还没读到、这码不在目录里、或金额不是整数串时，交回最小币单位的写法。

/**
 * 已经是主单位的十进制金额（试算记下的费用行），按目录的小数位补齐尾零、加千分位，与同页的合计写法对齐。只补不舍：
 * 小数位比目录多的、不是十进制数的、目录小数位没读到的，照原样写。
 */
export function decimalMoney(amount: string, currency: string, scale: number | undefined): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount);
  const plain = currency ? `${amount} ${currency}` : amount;
  if (!match || scale === undefined || !Number.isInteger(scale) || scale < 0 || scale > 3) return plain;
  const fraction = match[3] ?? '';
  if (fraction.length > scale) return plain;
  const grouped = match[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = scale === 0 ? grouped : `${grouped}.${fraction.padEnd(scale, '0')}`;
  return currency ? `${match[1]}${body} ${currency}` : `${match[1]}${body}`;
}

/** scale 是目录上的最小币单位小数位。缺席时不换算。 */
export function majorUnitMoney(amount: string | undefined, currency: string, scale: number | undefined): string {
  if (amount === undefined) return '';
  if (scale === undefined || !Number.isInteger(scale) || scale < 0 || scale > 3 || !/^-?\d+$/.test(amount)) {
    return formatMinorAmount(amount, currency);
  }
  const negative = amount.startsWith('-');
  const digits = negative ? amount.slice(1) : amount;
  const padded = digits.padStart(scale + 1, '0');
  const whole = scale === 0 ? padded : padded.slice(0, -scale);
  const fraction = scale === 0 ? '' : padded.slice(-scale);
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = fraction === '' ? grouped : `${grouped}.${fraction}`;
  const text = `${negative ? '-' : ''}${body}`;
  return currency ? `${text} ${currency}` : text;
}
