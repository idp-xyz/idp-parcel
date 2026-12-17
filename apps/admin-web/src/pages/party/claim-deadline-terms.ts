// 索赔期限一行怎么写、怎么念。规则里存的是引用串与日历串：起算事件是随产品发布的参考配置（REFCFG-1:…@版本），日历是带时区的自然日
// （NATURAL-DAYS:<IANA 时区>）。列表、预览摘要与表单都从这里取说法，免得同一条期限在几处念法不一。
//
// 截止日在系统里由可见性与异常那边算（visibility-exception 的 NaturalDaysDeadline），算法是：起算当天不算，从第二天起数满天数，到最后
// 一天结束为止。这里的例子照同一个算法举，只给人看，不参与任何判断。
//
// 纯函数，node:test 直接跑。

import { scopeLabels } from '../../vocabulary/status';
import { zoneWords } from '../document-numbering/rows';
import { formatInstant } from '../moment';
import { claimDeadlineKindLabels, labelOf } from './presentation';
import { noReferenceTitles, type ReferenceTitles } from './reference-titles';

export const claimMaterialDirectory = 'visibility-exception/claim-materials/';

const startEventDirectories: Readonly<Record<string, string>> = {
  FIRST_CLAIM: 'visibility-exception/first-claim-start-events/',
  MATERIAL_SUPPLEMENT: 'visibility-exception/material-supplement-start-events/',
  CONCLUSION_REVIEW: 'visibility-exception/conclusion-review-start-events/',
};

/** 这一种期限能从哪几件事起算，在参考配置的哪个目录里；还没选种类时没有。 */
export function startEventDirectoryOf(kind: string): string | null {
  return startEventDirectories[kind] ?? null;
}

const naturalDays = 'NATURAL-DAYS:';

export function naturalDaysCalendar(zone: string): string {
  return `${naturalDays}${zone}`;
}

/** 日历串里的时区；不是自然日的写法、或时区名认不出时答 null，那样的日历系统算不了日。 */
export function naturalDaysZoneOf(calendar: string): string | null {
  if (!calendar.startsWith(naturalDays)) return null;
  const zone = calendar.slice(naturalDays.length);
  if (zone === '') return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

export const firstClaimKind = 'FIRST_CLAIM';
export const lossClaimKind = 'LOSS';

/** 索赔类型叫什么：随产品的几种查词典，租户自己登记的查 `names`（名字并在引用串 → 标题那张表里），都没有就照原样显。 */
export function claimKindWord(code: string, names: ReferenceTitles = noReferenceTitles): string {
  return scopeLabels('claim-kind')[code] ?? names.get(code) ?? code;
}

/** 随产品就有的几种索赔类型。 */
export const standardClaimKinds: readonly string[] = Object.keys(scopeLabels('claim-kind'));

export interface ClaimDeadlineTerms {
  kind: string;
  claimKind?: string;
  startEvent: string;
  days?: number;
  calendar: string;
}

export function daysLater(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
}

export function dayWords(day: string): string {
  const [, month, date] = day.split('-').map(Number);
  return `${month} 月 ${date} 日`;
}

/**
 * 列表与摘要里的一行：「客户首次索赔期限（丢失）：接单后 30 天，按中国标准时间」。起算事件或日历是早先手写的词时照原样显出来并点明系统
 * 算不出截止日——要给这条规则发新版的人得看得见是哪一条。参考配置还没读回时不说算不出：那一刻分不清是手写的还是没读到名称。
 */
export function claimDeadlineText(row: ClaimDeadlineTerms, titles: ReferenceTitles): string {
  const zone = naturalDaysZoneOf(row.calendar);
  const title = titles.get(row.startEvent);
  const name = labelOf(claimDeadlineKindLabels, row.kind);
  const subject = row.claimKind ? `${name}（${claimKindWord(row.claimKind, titles)}）` : name;
  const calendar = zone === null ? `日历 ${row.calendar}` : `按${zoneWords(zone)}`;
  const known = titles.size === 0 || title !== undefined;
  return `${subject}：${title ?? `${row.startEvent} `}后 ${row.days ?? '—'} 天，${calendar}${known && zone !== null ? '' : '（系统算不出截止日）'}`;
}

/** 最低材料一行：「丢失：索赔函、商业发票」。 */
export function minimumMaterialsText(row: { claimKind: string; materials: readonly string[] }, titles: ReferenceTitles): string {
  const names = row.materials.map((material) => titles.get(material) ?? material);
  return `${claimKindWord(row.claimKind, titles)}：${names.length === 0 ? '无' : names.join('、')}`;
}

const kindOrder = ['FIRST_CLAIM', 'MATERIAL_SUPPLEMENT', 'CONCLUSION_REVIEW'];

/**
 * 几行索赔期限按办事的先后排：先提出索赔，再补充资料，最后申请复核。读口按期限代码的字母序给，照那个次序念，复核会排在最前面。
 * 同一种的几行照原来的次序；不认得的种类排在最后。
 */
export function inClaimOrder<T extends { kind: string }>(rows: readonly T[]): T[] {
  const rank = (kind: string) => {
    const at = kindOrder.indexOf(kind);
    return at === -1 ? kindOrder.length : at;
  };
  return [...rows].sort((a, b) => rank(a.kind) - rank(b.kind));
}

const actions: Readonly<Record<string, string>> = {
  FIRST_CLAIM: '提出索赔',
  MATERIAL_SUPPLEMENT: '补齐资料',
  CONCLUSION_REVIEW: '申请复核',
};

// 一百年。再长的天数不举例子，免得多敲一个零举出五位数的年份；天数合不合理由发布人定。
export const maxExampleDays = 36_500;

/** 照这一行的填法举一个例子，从 `now` 那天起算；三格没填全、或有一格系统算不了时没有例子。 */
export function claimDeadlineExample(row: ClaimDeadlineTerms, titles: ReferenceTitles, now: Date): string | null {
  const zone = naturalDaysZoneOf(row.calendar);
  const title = titles.get(row.startEvent);
  const days = row.days;
  if (zone === null || title === undefined || days === undefined || !Number.isSafeInteger(days) || days <= 0 || days > maxExampleDays) return null;
  const start = formatInstant(now.toISOString(), { timeZone: zone, precision: 'day' });
  const last = daysLater(start, days);
  const year = last.slice(0, 4) === start.slice(0, 4) ? '' : `${last.slice(0, 4)} 年 `;
  return `当天不算，从第二天数起。例如 ${dayWords(start)}${title}，最晚 ${year}${dayWords(last)} 24:00（${zoneWords(zone, now)}）前${actions[row.kind] ?? '办理'}。`;
}

const deliveredIdentifier = 'visibility-exception/first-claim-start-events/DELIVERED';

function startsOnDelivery(startEvent: string): boolean {
  return startEvent.startsWith(`REFCFG-1:${deliveredIdentifier}@`);
}

/**
 * 丢件没有签收，按签收起算的期限对它算不出来。管全部类型的那一行从签收起算、又没有给丢失单列一行时答那一行的下标，表单在那里提一句；
 * 随客户合同适用的版本不提——它没写丢失就是沿用产品那一版的，那一版里可能已经单列了。
 */
export function rowLeavingLossUncovered(
  rows: readonly Pick<ClaimDeadlineTerms, 'kind' | 'claimKind' | 'startEvent'>[],
  appliesToContract: boolean,
): number | null {
  if (appliesToContract) return null;
  const firstClaims = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.kind === firstClaimKind);
  if (firstClaims.some(({ row }) => row.claimKind === lossClaimKind)) return null;
  return firstClaims.find(({ row }) => !row.claimKind && startsOnDelivery(row.startEvent))?.index ?? null;
}

/** 给丢失单列的一行自己也选了签收：同样算不出。 */
export function lossStartsOnDelivery(row: Pick<ClaimDeadlineTerms, 'kind' | 'claimKind' | 'startEvent'>): boolean {
  return row.kind === firstClaimKind && row.claimKind === lossClaimKind && startsOnDelivery(row.startEvent);
}
