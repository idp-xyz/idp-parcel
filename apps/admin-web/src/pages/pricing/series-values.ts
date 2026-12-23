// 汇率与费率的数值怎么写给人看：带单位的数值、与上一期差多少、此刻够不够用、一版里每期与对照版本差在哪。
//
// 判断「旧不旧、该不该登」的规则只在服务端（domain.AssessSeriesValue），这里只把它的答案说成话。复核的人与登记的人看的是同一套写法，
// 所以层级、右栏与登记表单都从这里取。

import { currentDisplayTimeZone, formatInstant, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import type { StatusTone } from '../../vocabulary/status';
import { untilText } from '../party/party-network';
import type {
  ReferenceSeriesCoverageRecord,
  ReferenceSeriesRecord,
  SeriesPeriodRecord,
  SeriesPublicationSchedule,
} from './api';

// ---- 数值与差 ----

/** 燃油费率在引擎里是百分数（基数乘它再除以一百），所以写成 20.25%，不写裸数。 */
export function seriesValueText(kind: string, value: string, currency?: string): string {
  if (kind === 'FUEL_RATE') return `${value}%`;
  if (kind === 'PUBLISHED_AMOUNT' && currency) return `${value} ${currency}`;
  return value;
}

interface Scaled {
  digits: bigint;
  scale: number;
}

function scaledOf(text: string): Scaled | null {
  const match = /^([+-]?)(\d*)(?:\.(\d+))?$/.exec(text.trim());
  if (!match || (match[2] === '' && match[3] === undefined)) return null;
  const fraction = match[3] ?? '';
  const digits = BigInt(`${match[2] || '0'}${fraction}`);
  return { digits: match[1] === '-' ? -digits : digits, scale: fraction.length };
}

/** 两个十进制文本之差，逐位算；经浮点算会把 20.5 − 20.25 之外的许多差显示成一长串尾数。解不出时是 null。 */
export function decimalDifference(current: string, previous: string): string | null {
  const left = scaledOf(current);
  const right = scaledOf(previous);
  if (left === null || right === null) return null;
  const scale = Math.max(left.scale, right.scale);
  const difference = left.digits * 10n ** BigInt(scale - left.scale) - right.digits * 10n ** BigInt(scale - right.scale);
  const magnitude = (difference < 0n ? -difference : difference).toString().padStart(scale + 1, '0');
  const whole = magnitude.slice(0, magnitude.length - scale);
  const fraction = scale === 0 ? '' : magnitude.slice(magnitude.length - scale).replace(/0+$/, '');
  const text = fraction === '' ? whole : `${whole}.${fraction}`;
  return difference < 0n ? `-${text}` : text;
}

/** 与上一期差多少。费率差是百分点；汇率与金额另给相对变化，差值的大小要对着本数才看得出。 */
export function valueChangeText(kind: string, value: string, previous: string, currency?: string): string {
  const difference = decimalDifference(value, previous);
  if (difference === null) return '';
  if (/^-?0$/.test(difference)) return '持平';
  const signed = difference.startsWith('-') ? difference : `+${difference}`;
  if (kind === 'FUEL_RATE') return `${signed} 个百分点`;
  const unit = kind === 'PUBLISHED_AMOUNT' && currency ? ` ${currency}` : '';
  const base = Number(previous);
  if (!Number.isFinite(base) || base === 0) return `${signed}${unit}`;
  const share = (Number(difference) / Math.abs(base)) * 100;
  return `${signed}${unit}（${share > 0 ? '+' : ''}${share.toFixed(2)}%）`;
}

/**
 * 像是填错的数值，提醒核对、不拦：燃油费率填成了小数（0.2 会按 0.2% 收，少一百倍），或与上一期差出十倍（多半是小数点错位）。
 * 十倍不是告警阈值，是「不可能是真实变动」的量级；多大的变动算异常由租户自己判断，这里不设。
 */
export function valueCaution(kind: string, value: string, previous?: string): string | null {
  const number = Number(value);
  if (value.trim() === '' || !Number.isFinite(number)) return null;
  if (kind === 'FUEL_RATE' && number > 0 && number < 1) {
    const percent = Number((number * 100).toFixed(6));
    return `会按 ${value}% 计费；如果来源公布的是 ${percent}%，要填 ${percent}`;
  }
  const before = Number(previous);
  if (previous === undefined || !Number.isFinite(before) || before === 0 || number === 0) return null;
  const ratio = Math.abs(number / before);
  return ratio >= 10 || ratio <= 0.1 ? `和上一期 ${previous} 差了十倍以上，检查小数点` : null;
}

// ---- 时刻 ----

/** 零点起的只写日期，其余写到分。期次多半从某天零点起，一列「00:00」只会让真正带钟点的那几行认不出来。 */
export function periodMomentText(value: string): string {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;
  const midnight = wallTimeOf(instant, currentDisplayTimeZone()).endsWith('T00:00:00');
  return formatInstant(value, { precision: midnight ? 'day' : 'minute' });
}

const DAY = 86_400_000;

function elapsedText(since: string, asOf: string): string {
  const days = Math.floor((Date.parse(asOf) - Date.parse(since)) / DAY);
  return days >= 1 ? `已过 ${days} 天` : '就在今天';
}

// ---- 此刻够不够用 ----

export interface ValueStanding {
  label: string;
  tone: StatusTone;
  detail: string;
}

/** 按期公布的金额只在旺季这类时段有期次，窗外没有期次是正常的，不说「过期」。 */
function outOfPeriod(record: ReferenceSeriesCoverageRecord): ValueStanding {
  const { previousPeriod: before, upcomingPeriod: after } = record;
  if (record.kind === 'PUBLISHED_AMOUNT') {
    return {
      label: '不在公布期内',
      tone: 'muted',
      detail: after ? `下一段从 ${periodMomentText(after.startsAt)} 起` : '来源公布了新的一段再登',
    };
  }
  if (before === undefined) {
    return { label: '还没开始', tone: 'info', detail: after ? `第一期从 ${periodMomentText(after.startsAt)} 起` : '' };
  }
  const ended = before.endsAt ? `上一期用${untilText(before.endsAt)}` : '';
  return after
    ? { label: '中间断档', tone: 'bad', detail: `${ended}，下一期 ${periodMomentText(after.startsAt)} 才开始，中间的计费算不出来` }
    : { label: '已过期', tone: 'bad', detail: `${ended}，之后的计费算不出来` };
}

/** 新一期没到位的这段时间拿什么计价：旺季已过的金额登了周期也会算漏登，那时并没有旧数值在用。 */
function meanwhile(record: ReferenceSeriesCoverageRecord): string {
  return record.currentPeriod === undefined ? '现在没有可用的数值' : '计价还在用旧数值';
}

/** 有新登的在等复核、或被退回了，先说它：旧的还新鲜也轮不到再登，得先把这一步办了。 */
export function valueStandingOf(record: ReferenceSeriesCoverageRecord, asOf: string): ValueStanding {
  const using = record.currentPeriod !== undefined;
  if (record.unreviewedVersionCount > 0) {
    return using ? { label: '新数值等复核', tone: 'warn', detail: `${meanwhile(record)}，复核通过后换成新的` } : { label: '等复核', tone: 'warn', detail: '复核通过后才参与计价' };
  }
  if (record.returnedVersionCount > 0) {
    return using ? { label: '新登的被退回', tone: 'warn', detail: `${meanwhile(record)}，更正后另登一版` } : { label: '已退回', tone: 'bad', detail: '更正后另登一版，再请人复核' };
  }
  switch (record.standing) {
    case 'NOT_IN_FORCE':
      return { label: '没有可用的数值', tone: 'bad', detail: '' };
    case 'OUT_OF_PERIOD':
      return outOfPeriod(record);
    case 'OVERDUE':
      return {
        label: '该登新一期',
        tone: 'warn',
        detail: record.nextDueAt
          ? `${periodMomentText(record.nextDueAt)} 就该有新一期，${elapsedText(record.nextDueAt, asOf)}；${meanwhile(record)}`
          : meanwhile(record),
      };
    case 'CURRENT':
      return { label: '在用', tone: 'good', detail: record.nextDueAt ? `下一期 ${periodMomentText(record.nextDueAt)}` : '不定期公布，不提醒' };
    case 'UNSCHEDULED':
      return {
        label: '没定公布周期',
        tone: 'muted',
        detail: record.nextDueAt ? `在用，用${untilText(record.nextDueAt)}` : '在用，但旧了系统看不出来，也不会提醒',
      };
    default:
      return { label: '—', tone: 'muted', detail: '' };
  }
}

// ---- 公布周期 ----

export const publicationCadences = ['WORKDAY', 'DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'IRREGULAR'] as const;

export const publicationCadenceLabels: Record<string, string> = {
  WORKDAY: '每个工作日',
  DAILY: '每天',
  WEEKLY: '每周',
  MONTHLY: '每月',
  QUARTERLY: '每季',
  IRREGULAR: '不定期',
};

export function scheduleText(schedule: SeriesPublicationSchedule | undefined): string {
  if (schedule === undefined) return '没定';
  const label = publicationCadenceLabels[schedule.cadence] ?? schedule.cadence;
  if (schedule.cadence === 'IRREGULAR') return `${label}，不提醒`;
  return schedule.graceDays > 0 ? `${label}，晚 ${schedule.graceDays} 天内不算漏` : label;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** 公历上走一步，取那一天零点；与服务端 SeriesPublicationSchedule.NextDue 同一算法（月末夹到当月最后一天，工作日跳过周末）。 */
function stepDate(date: string, cadence: string): string | null {
  const [year, month, day] = date.split('-').map(Number);
  const plusDays = (days: number) => new Date(Date.UTC(year, month - 1, day + days));
  const plusMonths = (months: number) => {
    const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last)));
  };
  let next: Date;
  switch (cadence) {
    case 'DAILY':
      next = plusDays(1);
      break;
    case 'WORKDAY':
      next = plusDays(1);
      for (let days = 2; next.getUTCDay() === 0 || next.getUTCDay() === 6; days += 1) next = plusDays(days);
      break;
    case 'WEEKLY':
      next = plusDays(7);
      break;
    case 'MONTHLY':
      next = plusMonths(1);
      break;
    case 'QUARTERLY':
      next = plusMonths(3);
      break;
    default:
      return null;
  }
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

/** 漏登的期数多到这个数以上时不逐期铺开：每天公布的汇率停了几个月，要补的是最近一期，不是几十行空格。 */
const mostMissedStarts = 8;

/**
 * 登下一期时替人排好的起点：从末期起点按周期推，到此刻为止漏了几期就给几个；一期没漏就给即将到来的那一个。漏得太多只给最近一个。
 * 没定周期、不定期的给空，由人填。
 */
export function missedStarts(lastStartsAt: string, schedule: SeriesPublicationSchedule | undefined, asOf: string): string[] {
  if (schedule === undefined) return [];
  const now = Date.parse(asOf);
  const starts: string[] = [];
  let date: string | null = wallTimeOf(new Date(lastStartsAt), schedule.timeZone).slice(0, 10);
  for (;;) {
    date = stepDate(date, schedule.cadence);
    const instant = date === null ? null : wallTimeToRfc3339(`${date}T00:00:00`, schedule.timeZone);
    if (date === null || instant === null) return starts;
    if (Date.parse(instant) > now) return starts.length > 0 ? collapsed(starts) : [instant];
    starts.push(instant);
  }
}

function collapsed(starts: string[]): string[] {
  return starts.length > mostMissedStarts ? starts.slice(-1) : starts;
}

// ---- 各版本 ----

export interface VersionStanding {
  label: string;
  tone: StatusTone;
  note?: string;
  mayReview: boolean;
  mayCorrect: boolean;
}

/**
 * 一版走到哪一步、还能对它做什么。在用版本按复核通过的先后挑，所以之后已有版本通过时，不给「复核」：此刻通过旧版，旧数值会
 * 顶掉在用的。通过过的版本再记一条「退回」并不把它撤下来，因此按有没有通过过判，通过的也不再给「复核」——数值错了走更正。
 */
export function versionStandingOf(row: ReferenceSeriesRecord): VersionStanding {
  const latest = row.laterVersion === undefined;
  if (row.approvedReviewCount > 0) {
    return row.laterApprovedVersion
      ? { label: '已通过', tone: 'muted', note: `已由 ${row.laterApprovedVersion} 替代`, mayReview: false, mayCorrect: false }
      : { label: '已通过', tone: 'good', note: latest ? undefined : `之后登了 ${row.laterVersion}，还没通过`, mayReview: false, mayCorrect: latest };
  }
  if (row.laterApprovedVersion) {
    return {
      label: row.reviewCount === 0 ? '没复核过' : '已退回',
      tone: 'muted',
      note: `之后的 ${row.laterApprovedVersion} 已通过，这一版不用再看`,
      mayReview: false,
      mayCorrect: false,
    };
  }
  if (row.reviewCount === 0) return { label: '待复核', tone: 'warn', mayReview: true, mayCorrect: latest };
  return latest
    ? { label: '已退回', tone: 'bad', note: '等登记人更正', mayReview: true, mayCorrect: true }
    : { label: '已退回', tone: 'muted', note: `之后登了 ${row.laterVersion}`, mayReview: false, mayCorrect: false };
}

function byRegistration(left: ReferenceSeriesRecord, right: ReferenceSeriesRecord): number {
  return Date.parse(right.registeredAt) - Date.parse(left.registeredAt);
}

/**
 * 点「去复核」时该看哪一版：等复核的里面最新的那一版；它带着全部期次，先前几版通过了也会马上被它替代。登记的人已经另登一版更正掉的
 * 不算，那是他自己说错了的。
 */
export function versionToReview(versions: readonly ReferenceSeriesRecord[]): ReferenceSeriesRecord | undefined {
  const corrected = new Set(versions.map((row) => row.priorVersion));
  return [...versions].sort(byRegistration).find((row) => row.reviewCount === 0 && !row.laterApprovedVersion && !corrected.has(row.seriesVersion));
}

/** 在用的那一版：通过过、之后登的又没有一版通过。 */
export const versionInForce = (versions: readonly ReferenceSeriesRecord[]) => versions.find((row) => row.approvedReviewCount > 0 && !row.laterApprovedVersion);

/**
 * 复核时拿什么对照：它之前最近通过的那一版。更正的若是没通过过的一版，也不拿那一版对照：那一版里新加的数没有人点过头，
 * 照它说「一样」就把没人核对过的数放过去了。
 */
export function versionToCompare(
  target: ReferenceSeriesRecord,
  versions: readonly ReferenceSeriesRecord[],
): ReferenceSeriesRecord | undefined {
  return versions
    .filter((row) => row.seriesVersion !== target.seriesVersion && row.approvedReviewCount > 0 && Date.parse(row.registeredAt) <= Date.parse(target.registeredAt))
    .sort(byRegistration)[0];
}

/** 期次以外改了什么：来源、币种、汇率口径换了，每期数值一样也不是同一回事。 */
export function headChanges(target: ReferenceSeriesRecord, base: ReferenceSeriesRecord | undefined): string[] {
  if (!base) return [];
  const basisOf = (row: ReferenceSeriesRecord) => [row.quoteBasisId, row.quoteBasisVersion].filter(Boolean).join(' ');
  const pairs: [string, string, string][] = [
    ['来源', base.sourceIdentifier, target.sourceIdentifier],
    ['币种', base.currency ?? '', target.currency ?? ''],
    ['汇率口径', basisOf(base), basisOf(target)],
  ];
  return pairs.flatMap(([what, was, now]) => (was === now ? [] : [`${what}从「${was || '没写'}」改成「${now || '没写'}」`]));
}

/** 一期与对照版本比：新加的、改了什么、没变。没有对照版本时不说。 */
export interface PeriodReading extends SeriesPeriodRecord {
  /** 同一版里它前面那一期。 */
  previousValue?: string;
  against?: { kind: 'NEW' } | { kind: 'SAME' } | { kind: 'CHANGED'; was: SeriesPeriodRecord; valueChanged: boolean; endChanged: boolean; evidenceChanged: boolean };
}

const sameInstant = (left: string | undefined, right: string | undefined) =>
  left === right || (left !== undefined && right !== undefined && Date.parse(left) === Date.parse(right));

export function readPeriods(
  periods: readonly SeriesPeriodRecord[],
  base?: readonly SeriesPeriodRecord[],
): { rows: PeriodReading[]; removed: SeriesPeriodRecord[] } {
  const rows = periods.map((period, index): PeriodReading => {
    const reading: PeriodReading = { ...period, previousValue: periods[index - 1]?.value };
    if (base === undefined) return reading;
    const was = base.find((other) => sameInstant(other.startsAt, period.startsAt));
    if (was === undefined) return { ...reading, against: { kind: 'NEW' } };
    const valueChanged = decimalDifference(period.value, was.value) !== '0';
    // 原来一直用着的末期，接上新的一期自然收在它开始那天，不算改过。
    const follows = was.endsAt === undefined && sameInstant(period.endsAt, periods[index + 1]?.startsAt);
    const endChanged = !follows && !sameInstant(period.endsAt, was.endsAt);
    const evidenceChanged = (period.evidenceRef ?? '') !== (was.evidenceRef ?? '');
    return { ...reading, against: valueChanged || endChanged || evidenceChanged ? { kind: 'CHANGED', was, valueChanged, endChanged, evidenceChanged } : { kind: 'SAME' } };
  });
  const removed = (base ?? []).filter((was) => !periods.some((period) => sameInstant(period.startsAt, was.startsAt)));
  return { rows, removed };
}

export function againstText(reading: PeriodReading, kind: string, currency?: string): string {
  switch (reading.against?.kind) {
    case 'NEW':
      return '新加的一期';
    case 'SAME':
      return '没变';
    case 'CHANGED': {
      const { was, valueChanged, endChanged, evidenceChanged } = reading.against;
      const parts: string[] = [];
      if (valueChanged) parts.push(`数值原来是 ${seriesValueText(kind, was.value, currency)}`);
      if (endChanged) parts.push(was.endsAt ? `原来用${untilText(was.endsAt)}` : '原来没写到哪天');
      if (evidenceChanged) parts.push(was.evidenceRef ? `公告编号原来是 ${was.evidenceRef}` : '原来没有公告编号');
      return parts.join('；');
    }
    default:
      return '';
  }
}
