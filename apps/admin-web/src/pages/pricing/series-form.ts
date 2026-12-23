// 参考序列与价卡编辑器共用的两件小事：接着往下排版本号，把没写时区的日期认成一刻。
import { currentDisplayTimeZone, wallTimeStoredOf, wallTimeToRfc3339 } from '../moment';

/** 接着最新一版往下编的版本号：只认「字母 + 数字」这一种写法（v3 → v4），日期式的号猜不准，留空由人起。 */
export function nextVersionOf(latest: string, taken: readonly string[]): string {
  const match = /^([A-Za-z]*)(\d{1,6})$/.exec(latest);
  if (!match) return '';
  for (let number = Number(match[2]) + 1; ; number += 1) {
    const candidate = `${match[1]}${String(number).padStart(match[2].length, '0')}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 没写时区的日期与时刻按呈现时区算，只填到天的取那天零点：页面上所有时刻都按这个时区显示，照着公告填 11-30 的人要的就是
 * 这里的 11-30 零点。自己带了时区的原样交给服务端解。
 */
export function normalizeMoment(raw: string): string {
  const text = raw.trim();
  return wallTimeToRfc3339(dateOnly.test(text) ? `${text}T00:00:00` : wallTimeStoredOf(text), currentDisplayTimeZone()) ?? text;
}
