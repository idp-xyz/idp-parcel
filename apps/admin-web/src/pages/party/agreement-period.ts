import { currentDisplayTimeZone, wallTimeOf, wallTimeToRfc3339 } from '../moment';

// 按当地自然日移动，再让时区工具处理偏移。夏令时切换日不一定是 24 小时。
export function shiftDate(day: string, offset: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const d = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== day) return '';
  d.setUTCDate(d.getUTCDate() + offset);
  return d.getUTCFullYear() > 9999 || d.getUTCFullYear() < 1 ? '' : d.toISOString().slice(0, 10);
}
export function startOfDay(day: string) {
  return day ? day + 'T00:00:00' : '';
}
/** 新协议默认从哪一刻起：今天零点；合作更晚才开始的从合作开始那一刻起，零头进到下一秒，免得差几毫秒又早于它。 */
export function draftStart(now: Date, notBefore: string, zone: string) {
  const midnight = startOfDay(wallTimeOf(now, zone).slice(0, 10));
  const at = Date.parse(notBefore);
  const from = Number.isFinite(at) ? wallTimeOf(new Date(Math.ceil(at / 1000) * 1000), zone) : '';
  return from > midnight ? from : midnight;
}
export function afterLastDay(day: string) {
  return startOfDay(shiftDate(day, 1));
}
export function annualEnd(start: string) {
  const day = start.slice(0, 10);
  if (!shiftDate(day, 0)) return '';
  const year = Number(day.slice(0, 4)) + 1;
  const next = String(year).padStart(4, '0') + day.slice(4);
  return startOfDay(shiftDate(next, 0) || shiftDate(String(year) + '-02-28', 1));
}
export function midnight(wall: string) {
  return /^\d{4}-\d{2}-\d{2}T00:00(?::00(?:\.0+)?)?$/.test(wall);
}
export function lastDay(wall: string) {
  return midnight(wall) ? shiftDate(wall.slice(0, 10), -1) : wall.slice(0, 10);
}
export function localClock(instant: string, zone = currentDisplayTimeZone()) {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return '';
  const wall = wallTimeOf(date, zone);
  const fraction = instant.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1];
  return fraction && Number(fraction) ? wall + '.' + fraction : wall;
}
export function startLabel(value: string, zone = currentDisplayTimeZone()) {
  const wall = localClock(value, zone);
  return !wall ? '待填写' : midnight(wall) ? wall.slice(0, 10) : wall.replace('T', ' ');
}
export function endLabel(value?: string, zone = currentDisplayTimeZone()) {
  if (!value) return '长期有效';
  const wall = localClock(value, zone);
  if (!wall) return '待填写';
  return midnight(wall) ? lastDay(wall) : wall.replace('T', ' ') + ' 前';
}
export function periodText(start: string, end?: string, zone = currentDisplayTimeZone()) {
  const until = endLabel(end, zone);
  return startLabel(start, zone) + ' 至 ' + until + (end && midnight(localClock(end, zone)) ? '（含）' : '');
}
export function draftPeriodText(start: string, end: string, zone = currentDisplayTimeZone()) {
  const from = agreementInstant(start, zone);
  const to = agreementInstant(end, zone);
  if (!from || (end && !to)) return '请核对有效期';
  return periodText(from, to ?? undefined, zone);
}

/**
 * 按天填、存的是墙钟的格子。挑回原来那一天的，照旧用原来的时刻：册上记着几点几分，不能因为点了一下就挪走。
 */
export const wallStart = (day: string, opened = '') => (day && day === opened.slice(0, 10) ? opened : startOfDay(day));
export const wallEnd = (day: string, opened = '') => (day && opened && day === lastDay(opened) ? opened : afterLastDay(day));

/** 按天填的格子：读回来的时刻落在哪一天；`finalDay` 是含当天的最后一天。没有就是空串。 */
export const firstDay = (instant: string, zone: string) => (instant ? localClock(instant, zone).slice(0, 10) : '');
export const finalDay = (instant: string, zone: string) => (instant ? lastDay(localClock(instant, zone)) : '');
/** 填的那一天变成时刻：从那天零点起，到那天过完为止。日期没填全是空串。 */
export const dayStart = (day: string, zone: string) => (day && agreementInstant(startOfDay(day), zone)) || '';
export const dayEnd = (day: string, zone: string) => (day && agreementInstant(afterLastDay(day), zone)) || '';

// 读回的精确时刻可能含小数秒。只用整秒处理时区，原始小数部分原样保留。
export function agreementInstant(wall: string, zone = currentDisplayTimeZone()) {
  const [seconds, fraction] = wall.trim().split('.');
  if ((fraction !== undefined && !/^\d{1,9}$/.test(fraction)) || wall.split('.').length > 2) return null;
  const utc = wallTimeToRfc3339(seconds, zone);
  return utc && fraction ? utc.slice(0, -1) + '.' + fraction + 'Z' : utc;
}
