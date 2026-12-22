import { wallTimeOf, wallTimeToRfc3339 } from '../../pages/moment';

// 时刻一格的两头换算（纯 TypeScript，node:test 直接测）。表单里存的、报文里发的都是带时区的 RFC 3339；人在页上看到与选的
// 是页面显示时区下的墙钟时间。两头在这里换，表单的校验与装配不用知道输入框长什么样。

/** 存着的时刻在给定时区下的墙钟写法，给 datetime-local 当值；空的、解析不了的都交回空串——输入框显示为未填。 */
export function instantWallTime(stored: string, timeZone: string): string {
  const text = stored.trim();
  if (text === '') return '';
  const instant = new Date(text);
  return Number.isNaN(instant.getTime()) ? '' : wallTimeOf(instant, timeZone);
}

/**
 * 输入框交回的墙钟时间换成存的写法；没填全（浏览器交回空串）就是空。年份不足四位的也算没填全：用键盘敲年份时浏览器逐位
 * 交回「0002」「0020」「0202」，其中「0202 年」换得成一个时刻，存下它等于把人敲到一半的东西当成了答案。
 */
export function instantFromWallTime(wallTime: string, timeZone: string): string {
  if (wallTime === '' || Number(wallTime.slice(0, 4)) < 1000) return '';
  return wallTimeToRfc3339(wallTime, timeZone) ?? '';
}

/** 日期或时间只填了一部分：浏览器这时交回空串，表单里记这一个词，不成时刻，提交时会被拦，不会当成没填。 */
export const incompleteInstant = '未填全';

/** 此刻，到秒。 */
export function instantNowText(now: Date = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
