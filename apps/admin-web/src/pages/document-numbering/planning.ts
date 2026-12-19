import type { DocumentNumberingReadBody, RuleVersionRecord, TimeZoneVersionRecord, PreviewBody } from './api';
import { formatPartsOf } from './format-builder';
import { compareEnablementTimes as compare } from '../reference-data/enablement';
import { wallTimeToRfc3339, wallTimeOf, zoneOffsetMinutes } from '../moment';
import { wallTimeIn } from './rows';

type Version = RuleVersionRecord | TimeZoneVersionRecord;
export function pendingVersions<T extends Version>(versions: T[], at: string) {
  return versions
    .filter((v) => !v.withdrawal && compare(v.effectiveFrom, at) > 0)
    .sort((a, b) => compare(a.effectiveFrom, b.effectiveFrom));
}
export function zoneAt(body: DocumentNumberingReadBody, at?: string) {
  if (!at) return body.numberingTimeZone.timeZone;
  return body.numberingTimeZoneVersions
    .filter((v) => !v.withdrawal && compare(v.effectiveFrom, at) <= 0)
    .sort((a, b) => compare(b.effectiveFrom, a.effectiveFrom))[0]?.timeZone;
}
export function effectiveTime(wall: string | null, zone: string, now: string) {
  if (wall === null) return { instant: undefined, error: '' };
  const instant = wall && exactWallTime(wall, zone);
  if (!instant) return { error: wall ? '此时间无效或处于时区跳时、重复时段，请换一个时间。' : '请填写生效日期和时间。' };
  if (compare(instant, now) <= 0) return { error: '请选择未来时间。要从现在起使用，请选立即生效。' };
  return { instant, error: '' };
}
export function nextBoundary(at: string, zone: string, kind: 'day' | 'month' | 'year') {
  const [y, m, d] = wallTimeIn(new Date(at), zone).slice(0, 10).split('-').map(Number);
  const date = new Date(
    Date.UTC(kind === 'year' ? y + 1 : y, kind === 'year' ? 0 : kind === 'month' ? m : m - 1, kind === 'day' ? d + 1 : 1),
  );
  return date.toISOString().slice(0, 10) + 'T00:00';
}
export function widthOf(template: string) {
  const sequence = formatPartsOf(template).find((part) => part.kind === 'sequence');
  return sequence?.kind === 'sequence' ? sequence.digits : null;
}
export function sequenceWarning(template: string, value: number) {
  const digits = widthOf(template);
  if (!digits || String(value).length <= digits) return '';
  return '流水已超出 ' + digits + ' 位，编号可能变长，请核对条码和对接系统的长度限制。';
}
export function previewEligible(view: PreviewBody | undefined, confirmed: boolean) {
  return view?.outcome === 'PREVIEW_RENDERED' && !!view.review && (!view.overlaps?.length || confirmed);
}
export function reasonText(reason: string, note: string) {
  const text = note.trim();
  return !reason || (reason === '其他' && !text) ? '' : text ? reason + ' · ' + text : reason;
}
export const reasons = ['系统初始化', '企业品牌调整', '业务流程调整', '客户或承运商要求', '原系统编号迁移', '编号规则纠正', '其他'];
export function templateChoices(original: string, tokens: string[]) {
  const prefix = original.split('{')[0];
  return [
    { label: '每日', value: prefix + '{yyyy}{mm}{dd}{seq:6}' },
    { label: '每月', value: prefix + '{yyyy}{mm}{seq:6}' },
    { label: '每年', value: prefix + '{yyyy}{seq:6}' },
    { label: '连续', value: prefix + '{seq:8}' },
    ...tokens.map((token) => ({ label: '按业务代码', token, value: prefix + '{' + token + '}-{yyyy}{mm}{dd}-{seq:6}' })),
  ];
}

// 计划只接受能唯一映射到实际时刻的当地时间，避免换季时跳过或重复的钟点被静默改写。
export function exactWallTime(wall: string, zone: string) {
  const instant = wallTimeToRfc3339(wall, zone);
  if (!instant) return null;
  const expected = wall.length === 16 ? wall + ':00' : wall;
  const time = Date.parse(instant);
  if (wallTimeOf(new Date(time), zone) !== expected) return null;
  const offset = zoneOffsetMinutes(new Date(time), zone);
  for (const shift of [-86400000, 86400000]) {
    const delta = offset - zoneOffsetMinutes(new Date(time + shift), zone);
    if (delta && wallTimeOf(new Date(time + delta * 60000), zone) === expected) return null;
  }
  return instant;
}

// 当地日历可能没有午夜零点。仅在日期变化后刷新，不能把前一晚当成下一次边界。
export function nextLocalDay(at: string, zone: string) {
  const start = Date.parse(at);
  const day = wallTimeIn(new Date(start), zone).slice(0, 10);
  let low = start,
    high = start + 36 * 3600000;
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2);
    if (wallTimeIn(new Date(mid), zone).slice(0, 10) > day) high = mid;
    else low = mid;
  }
  return high;
}
