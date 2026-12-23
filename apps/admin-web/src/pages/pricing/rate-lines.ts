// 登汇率与费率时那张表怎么填：一期一行，只填从哪天起和多少；到哪天跟着下一期走。粘贴、拖进来的两列表格也在这里认。
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import type { SeriesPeriodPayload } from './api';
import { agreementInstant, dayEnd, dayStart, finalDay, lastDay, midnight, localClock, shiftDate, startOfDay } from '../party/agreement-period';

export interface RateLine {
  /** 填的是墙钟：平时只有日期，精确到时刻的带钟点。 */
  from: string;
  /** 这一期自己的最后一天（精确到时刻时是止点）；空着就接到下一期，最后一期空着就一直用。 */
  until: string;
  value: string;
  evidence: string;
  /** 册上这一期写着的止点，正好接着下一期所以没摆出来；下一期去掉时要还给它，否则有期限的数就变成一直用。 */
  end?: string;
}
export const blankLine = (from = ''): RateLine => ({ from, until: '', value: '', evidence: '' });

export type RateIssues = Record<number, Partial<Record<keyof RateLine, string>>>;

const decimal = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;
const instantOf = (wall: string, zone: string) => (wall.length > 10 ? (agreementInstant(wall.length === 16 ? wall + ':00' : wall, zone) ?? '') : dayStart(wall, zone));
const endOf = (wall: string, zone: string) => (wall.length > 10 ? instantOf(wall, zone) : dayEnd(wall, zone));

/** 册上的时刻写成格子里的墙钟：零点只写日期，整分的不写秒，别的一位不少，写回去还是原来那一刻。 */
export const wallText = (instant: string, zone = currentDisplayTimeZone()) => {
  const wall = localClock(instant, zone);
  return midnight(wall) ? wall.slice(0, 10) : wall.replace(/^(.{16}):00$/, '$1');
};
/** 册上的几期铺回表里。止点正好是下一期起点的不写出来，免得改了起点忘了改它。 */
export function linesOf(periods: readonly SeriesPeriodPayload[], zone = currentDisplayTimeZone()): RateLine[] {
  const timed = periods.some((p) => !midnight(localClock(p.startsAt, zone)) || (!!p.endsAt && !midnight(localClock(p.endsAt, zone))));
  const lines = periods.map((p, i): RateLine => {
    const end = !p.endsAt ? '' : timed ? wallText(p.endsAt, zone).replace(/^(.{10})$/, '$1T00:00') : finalDay(p.endsAt, zone);
    const follows = !!p.endsAt && !!periods[i + 1] && Date.parse(periods[i + 1].startsAt) === Date.parse(p.endsAt);
    return { from: wallText(p.startsAt, zone), until: follows ? '' : end, value: p.value, evidence: p.evidenceRef ?? '', ...(follows ? { end } : {}) };
  });
  return evened(lines);
}
/** 表里有带钟点的，就整张按时刻填。 */
export const timedLines = (lines: readonly RateLine[]) => lines.some((l) => l.from.length > 10 || l.until.length > 10);
/** 在按天填与按时刻填之间换。最后一天含当天，写成时刻是次日零点；反过来零点到的退回前一天。 */
export function retime(lines: readonly RateLine[], timed: boolean): RateLine[] {
  const from = (wall: string) => (!timed ? wall.slice(0, 10) : wall.length === 10 ? wall + 'T00:00' : wall);
  const until = (wall: string) => (!wall ? '' : !timed ? lastDay(wall.length === 10 ? wall + 'T12:00' : wall) : wall.length === 10 ? shiftDate(wall, 1) + 'T00:00' : wall);
  return lines.map((l) => ({ ...l, from: from(l.from), until: until(l.until), ...(l.end ? { end: until(l.end) } : {}) }));
}
/** 有的带钟点、有的只有日期时一律按时刻摆：一张表只有一种格子，另一种填着也显示成空的。 */
export const evened = (lines: RateLine[]) => (timedLines(lines) ? retime(lines, true) : lines);
/** 去掉一行。接着它的上一期若在册上写着到哪天，把那天摆回来。 */
export function withoutLine(lines: readonly RateLine[], at: number): RateLine[] {
  const order = filledLines(lines);
  const before = order[order.indexOf(lines[at]) - 1];
  return lines.filter((_, i) => i !== at).map((l) => (l === before && !l.until && l.end ? { ...l, until: l.end } : l));
}

const empty = (l: RateLine) => !l.from && !l.until && !l.value.trim() && !l.evidence.trim();
/** 填过的几行按日期排好；一格都没填的不算。 */
export const filledLines = (lines: readonly RateLine[]) => lines.filter((l) => !empty(l)).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));

/**
 * 每一行哪格不对。`before` 是前面照旧带过来的几期：新的要接在它们后面，回头改旧的走更正。
 */
export function lineIssues(lines: readonly RateLine[], before: readonly SeriesPeriodPayload[] = [], zone = currentDisplayTimeZone()): RateIssues {
  const issues: RateIssues = {};
  const mark = (at: number, field: keyof RateLine, text: string) => void ((issues[at] ??= {})[field] ??= text);
  const last = before[before.length - 1];
  const order = lines.map((line, at) => ({ line, at })).filter(({ line }) => !empty(line)).sort((a, b) => (a.line.from < b.line.from ? -1 : a.line.from > b.line.from ? 1 : 0));
  if (!order.length) mark(0, 'value', '要填');
  order.forEach(({ line, at }, i) => {
    const from = instantOf(line.from, zone);
    if (!from) mark(at, 'from', '选从哪天起');
    else if (last && Date.parse(from) <= Date.parse(last.startsAt)) mark(at, 'from', '要晚于已经登过的最后一期，改旧的用「更正」');
    else if (last?.endsAt && i === 0 && Date.parse(from) < Date.parse(last.endsAt)) mark(at, 'from', '上一期还没到头，从它结束那天接着');
    if (!line.value.trim()) mark(at, 'value', '要填');
    else if (!decimal.test(line.value.trim())) mark(at, 'value', '只能填数字');
    const next = order[i + 1];
    if (next && line.from && next.line.from === line.from) mark(next.at, 'from', '和上一行同一天');
    if (line.until && from) {
      const until = endOf(line.until, zone);
      if (!until || Date.parse(until) <= Date.parse(from)) mark(at, 'until', '早于开始那天');
      else if (next?.line.from && Date.parse(until) > Date.parse(instantOf(next.line.from, zone))) mark(at, 'until', '压到下一期了');
    }
  });
  return issues;
}

/** 表里的几行写成送出去的几期：前面照旧的几期原样带上，最后那一期没写到哪天的，接到新一期开始。 */
export function periodsOf(lines: readonly RateLine[], before: readonly SeriesPeriodPayload[] = [], zone = currentDisplayTimeZone()): SeriesPeriodPayload[] {
  const own = filledLines(lines).map((l, i, all): SeriesPeriodPayload => {
    const end = l.until ? endOf(l.until, zone) : all[i + 1] ? instantOf(all[i + 1].from, zone) : '';
    return { startsAt: instantOf(l.from, zone), ...(end ? { endsAt: end } : {}), value: l.value.trim(), ...(l.evidence.trim() ? { evidenceRef: l.evidence.trim() } : {}) };
  });
  const kept = before.map(({ startsAt, endsAt, value, evidenceRef }, i) => {
    const end = endsAt ?? (i === before.length - 1 ? own[0]?.startsAt : undefined);
    return { startsAt, ...(end ? { endsAt: end } : {}), value, ...(evidenceRef ? { evidenceRef } : {}) };
  });
  return [...kept, ...own];
}

/** 两期之间空着没有数的那几段，从哪天到哪天（含）。 */
export function gapsIn(periods: readonly SeriesPeriodPayload[], zone = currentDisplayTimeZone()): { from: string; until: string }[] {
  return periods.flatMap((p, i) => {
    const next = periods[i + 1];
    return p.endsAt && next && Date.parse(p.endsAt) < Date.parse(next.startsAt) ? [{ from: localClock(p.endsAt, zone).slice(0, 10), until: finalDay(next.startsAt, zone) }] : [];
  });
}

const dateIn = (cell: string): string => {
  const found = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::\d{2})?)?$/.exec(cell.trim());
  if (!found) return '';
  const [, y, m, d, h, min] = found;
  const two = (n: string) => n.padStart(2, '0');
  const clock = h && !(Number(h) === 0 && min === '00') ? `T${two(h)}:${min}` : '';
  const day = `${y}-${two(m)}-${two(d)}`;
  return startOfDay(day) && !Number.isNaN(Date.parse(day)) ? day + clock : '';
};

/**
 * 从 Excel 复制来的、或 CSV 里的几行：头一列日期、第二列数值，第三列起是凭证编号；两个日期打头的，第二个是最后一天。
 * 百分号去掉；用制表符分列时，合规的千分位逗号去掉（`7,12` 是小数还是千分位说不准，报出来）。首行没有日期也没有数值的当表头跳过，
 * 其余认不出的报出来，不悄悄丢。
 */
export function parseRateTable(text: string): { lines: RateLine[]; skipped: string[] } {
  const lines: RateLine[] = [];
  const skipped: string[] = [];
  const rows = text.split(/\r?\n/).filter((row) => row.trim());
  rows.forEach((row, i) => {
    const tabbed = row.includes('\t');
    const cells = row.split(tabbed ? '\t' : /[,;，；]/).map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').trim());
    const from = dateIn(cells[0] ?? '');
    const until = dateIn(cells[1] ?? '');
    const rest = cells.slice(until ? 2 : 1);
    const raw = (rest[0] ?? '').replace(/%$/, '').trim();
    const value = tabbed && /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw) ? raw.replace(/,/g, '') : raw;
    if (from && decimal.test(value)) lines.push({ from, until, value, evidence: rest.slice(1).filter(Boolean).join(' ') });
    else if (i > 0 || from || /\d/.test(raw)) skipped.push(row.trim());
  });
  return { lines: evened(lines), skipped };
}

export const todayIn = (zone = currentDisplayTimeZone()) => wallTimeOf(new Date(), zone).slice(0, 10);
