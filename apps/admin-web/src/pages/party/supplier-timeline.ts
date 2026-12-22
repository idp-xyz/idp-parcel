// 「供应商与采购」有效期视图的计算：同一编号的各版排成一行、按签约主体分组；时间尺；条上写哪几个字；右端能拖到哪几天。
// 续签从哪天接上，与续签表单同一个算法（agreement-options.ts 的 renewalDates），图上说的日子就是表单里填好的日子。纯函数，
// node:test 直接跑。

import { currentDisplayTimeZone } from '../moment';
import { renewalDates } from './agreement-options';
import { agreementInstant, annualEnd, endLabel, lastDay, localClock, midnight, shiftDate, startOfDay } from './agreement-period';
import { daysLeft, type SupplyAgreement, type SupplyNetwork } from './supplier-network';
import { selectionText, visibleAgreements, type LifeScale, type TreeFilter } from './supplier-tree';

const dayLength = 86400000;

// ── 时间尺 ──────────────────────────────────────────────────

const shiftMonth = (month: string, by: number) => {
  const count = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return String(Math.floor(count / 12)).padStart(4, '0') + '-' + String((count % 12) + 1).padStart(2, '0');
};
const monthOf = (at: number, zone: string) => localClock(new Date(at).toISOString(), zone).slice(0, 7);
/** 那一天的零点。个别地区换夏令时那天没有零点，按 UTC 的零点画，差不出一个像素。 */
const dayStart = (day: string, zone: string) => Date.parse(agreementInstant(startOfDay(day), zone) ?? day + 'T00:00:00Z');

/**
 * 照全部还用得上的协议定，不随筛选变：筛一下整张图就伸缩一次的话，刚看过的那一条会找不着。往前至多带半年、往后留出续一年的
 * 余地；三年以后才到期的不为它把别的都压短，那一条画到边上为止。
 */
export function timeScaleOf(network: SupplyNetwork, now: number, zone = currentDisplayTimeZone()): LifeScale {
  const running = network.agreements.filter((a) => !a.ended);
  const starts = running.map((a) => Date.parse(a.startsAt)).filter(Number.isFinite);
  const ends = running.flatMap((a) => (a.endsAt ? [Date.parse(a.endsAt)] : [])).filter(Number.isFinite);
  const from = Math.max(now - 183 * dayLength, Math.min(now - 10 * dayLength, ...starts));
  const latest = Math.min(now + 731 * dayLength, Math.max(now, ...ends));
  // 末日的零点算在前一个月里；收在季度头上，最后一格刻度才有一整格放字。
  let to = shiftMonth(monthOf(latest - 1, zone), 13);
  while ((Number(to.slice(5)) - 1) % 3) to = shiftMonth(to, 1);
  return { from: dayStart(monthOf(from, zone) + '-01', zone), to: dayStart(to + '-01', zone) };
}

export interface TimeTick {
  at: number;
  label: string;
  year: boolean;
}
/** every 是几个月一格。一月写年份，其余只写月份；图上总有一个一月，往前往后数得出是哪一年。 */
export function timeTicksOf(scale: LifeScale, every: number, zone = currentDisplayTimeZone()): TimeTick[] {
  const ticks: TimeTick[] = [];
  for (let month = monthOf(scale.from, zone); ; month = shiftMonth(month, 1)) {
    const at = dayStart(month + '-01', zone);
    if (at >= scale.to) return ticks;
    const number = Number(month.slice(5));
    if ((number - 1) % every) continue;
    const year = number === 1;
    ticks.push({ at, year, label: year ? month.slice(0, 4) + '年' : number + '月' });
  }
}

// ── 行 ──────────────────────────────────────────────────────

/** 一版画成一条。 */
export interface TimeBar {
  agreement: SupplyAgreement;
  /** 时间上重叠的各占一层，不互相盖住。 */
  lane: number;
  from: number;
  /** 长期有效的是无穷。 */
  to: number;
}
export interface TimeLine {
  kind: 'line';
  key: string;
  companyId: string;
  bars: TimeBar[];
  lanes: number;
  /** 点这一行打开哪一版。 */
  lead: SupplyAgreement;
  /** 续签接着哪一版往下：最后一版已发布、还用得上的。都结束了就没有。 */
  tail?: TimeBar;
}
export type TimeRow = { kind: 'company'; key: string; companyId: string; count: number } | TimeLine;

const lineKey = (a: SupplyAgreement) => a.record.objectId + '\u0000' + a.companyId;

function barOf(agreement: SupplyAgreement): TimeBar {
  const { retiredAt } = agreement.record;
  // 同起点重发的旧版整段退役，册上的截止还是原来那天；照那天画，会像是两版同时在用。
  const ends = [agreement.endsAt, agreement.ended ? retiredAt : undefined].flatMap((at) => (at ? [Date.parse(at)] : []));
  return { agreement, lane: 0, from: Date.parse(agreement.startsAt), to: Math.min(Infinity, ...ends) };
}

/** 先看眼下在用的，其次是到期没续的、没到日子的、还在审批的，都没有才是结束了的。 */
const standing = (a: SupplyAgreement) => (a.ended ? 4 : a.draft ? 3 : a.state === '待生效' ? 2 : a.lapsed ? 1 : 0);

function timeLineOf(key: string, versions: readonly SupplyAgreement[], hits: ReadonlySet<SupplyAgreement>, scale: LifeScale): TimeLine {
  const all = versions.map(barOf).sort((a, b) => a.from - b.from || a.to - b.to || a.agreement.key.localeCompare(b.agreement.key, 'en', { numeric: true }));
  // 找的是哪一版就点开哪一版：筛「在走审批」时点进去该是审批稿，不是还在用的旧版。
  const lead = all.filter((b) => hits.has(b.agreement)).reduce((best, b) => (standing(b.agreement) <= standing(best.agreement) ? b : best));
  const bars = all.filter((b) => b === lead || !b.agreement.ended || b.to > scale.from);
  const lanes: number[] = [];
  for (const bar of bars) {
    const free = lanes.findIndex((end) => end <= bar.from);
    bar.lane = free < 0 ? lanes.length : free;
    lanes[bar.lane] = bar.to;
  }
  return { kind: 'line', key, companyId: lead.agreement.companyId, bars, lanes: lanes.length, lead: lead.agreement, tail: bars.filter((b) => !b.agreement.draft && !b.agreement.ended).pop() };
}

export function timeRowsOf(network: SupplyNetwork, filter: TreeFilter, scale: LifeScale): TimeRow[] {
  const hits = new Set(visibleAgreements(network, filter));
  const wanted = new Set([...hits].map(lineKey));
  const versions = new Map<string, SupplyAgreement[]>();
  for (const a of network.agreements) {
    const key = lineKey(a);
    if (!wanted.has(key)) continue;
    const list = versions.get(key);
    if (list) list.push(a);
    else versions.set(key, [a]);
  }
  const groups = new Map<string, TimeLine[]>(network.companies.map((c) => [c.entityId, []]));
  for (const [key, list] of versions) {
    const line = timeLineOf(key, list, hits, scale);
    const group = groups.get(line.companyId);
    if (group) group.push(line);
    else groups.set(line.companyId, [line]);
  }
  return [...groups].flatMap(([companyId, group]): TimeRow[] => (group.length ? [{ kind: 'company', key: 'company:' + companyId, companyId, count: group.length }, ...group.sort(lineOrder)] : []));
}

/** 先到期的在前，长期有效的在后；都结束了的放最后，刚结束的在前。 */
function lineOrder(a: TimeLine, b: TimeLine): number {
  const end = (line: TimeLine) => (line.tail ?? line.bars[line.bars.length - 1]).to;
  const sooner = end(a) === end(b) ? 0 : end(a) - end(b);
  return Number(a.lead.ended) - Number(b.lead.ended) || (a.lead.ended ? -sooner : sooner) || a.key.localeCompare(b.key, 'en', { numeric: true });
}

/** 整行都结束了、眼下没列出来的有几份。还在用的协议下面的旧版一直画着，不算在内。 */
export function endedLineCount(network: SupplyNetwork, companyId: string): number {
  const scoped = network.agreements.filter((a) => !companyId || a.companyId === companyId);
  const running = new Set(scoped.filter((a) => !a.ended).map(lineKey));
  return new Set(scoped.map(lineKey).filter((key) => !running.has(key))).size;
}

// ── 条 ──────────────────────────────────────────────────────

export type BarTone = 'on' | 'next' | 'warn' | 'draft' | 'past';
export const barToneOf = (a: SupplyAgreement): BarTone => (a.ended ? 'past' : a.draft ? 'draft' : a.due || a.lapsed ? 'warn' : a.state === '待生效' ? 'next' : 'on');

/** 到期提醒从哪一刻开始；关了提醒、长期有效、已经过期或还没发布的没有。 */
export function reminderFrom({ agreement: a, to }: TimeBar): number | null {
  const days = a.record.profile?.reminderDays ?? 30;
  return to === Infinity || !days || a.draft || a.ended || a.lapsed ? null : to - days * dayLength;
}

/** 条上写的字，从全到简，摆不下全的就换后面的。 */
export function barTextsOf(a: SupplyAgreement, now: number): string[] {
  const { version } = a.record;
  const head = a.state === '已生效' ? version : version + ' ' + a.state;
  if (a.ended) return [head, version];
  const full = head + ' · ' + (a.endsAt ? '至 ' + endLabel(a.endsAt).slice(0, 10) : '长期');
  const texts = [...(a.due ? [`${full}，还剩 ${daysLeft(a, now)} 天`] : []), full, head, version];
  return texts.filter((text, i) => texts.indexOf(text) === i);
}

const textWidth = (text: string) => [...text].reduce((width, c) => width + (c.charCodeAt(0) < 0x2000 ? 6.8 : 12), 0);
/** 条里放得下就写在条里，放不下写到右边的空处，两处都不够就换短的。宽度是像素，去掉了边距。 */
export function placeBarText(texts: readonly string[], inside: number, outside: number): { text: string; outside: boolean } | null {
  for (const text of texts) {
    const width = textWidth(text);
    if (width <= inside) return { text, outside: false };
    if (width <= outside) return { text, outside: true };
  }
  return null;
}

// ── 拖动续签 ────────────────────────────────────────────────

/** 右端拖得动的那一版：续得了，图上右边又还有一个月以上的地方。issueOf 答续不了的缘由，续得了答空串。 */
export function pullableBar({ tail }: TimeLine, scale: LifeScale, issueOf: (a: SupplyAgreement) => string): TimeBar | null {
  return tail && tail.to < scale.to - 30 * dayLength && !issueOf(tail.agreement) ? tail : null;
}

export interface RenewalStop {
  /** 含末日。 */
  until: string;
  at: number;
}
export interface RenewalReach {
  /** 原协议到哪天。 */
  until: string;
  endsAt: number;
  /** 新版从哪一刻起。 */
  startsAt: number;
  startDay: string;
  startText: string;
  /** 原协议已经过期，新版从今天起，接不上原来的截止日。 */
  lapsed: boolean;
  stops: RenewalStop[];
}

/** 右端拖得到的日子：每个月末，和正好续满一年、两年的那天——签约按月按年的多，逐日停的话对不准。短于一周的不算续签。 */
export function renewalReachOf(a: SupplyAgreement, scale: LifeScale, now: number, zone = currentDisplayTimeZone()): RenewalReach {
  const { effectiveStartsAt: starts } = renewalDates(a.record, new Date(now), zone);
  const startDay = starts.slice(0, 10);
  const stops = new Map<string, number>();
  const add = (end: string) => {
    const at = dayStart(end, zone);
    if (at > scale.to) return false;
    const until = shiftDate(end, -1);
    if (until >= shiftDate(startDay, 6)) stops.set(until, at);
    return true;
  };
  for (let month = shiftMonth(startDay.slice(0, 7), 1); add(month + '-01'); month = shiftMonth(month, 1));
  for (let end = annualEnd(starts); end && add(end.slice(0, 10)); end = annualEnd(end));
  const endsAt = Date.parse(a.endsAt ?? '');
  return {
    until: lastDay(localClock(a.endsAt ?? '', zone)),
    endsAt,
    startsAt: Date.parse(agreementInstant(starts, zone) ?? '') || dayStart(startDay, zone),
    startDay,
    startText: midnight(starts) ? startDay : starts.replace('T', ' '),
    lapsed: endsAt <= now,
    stops: [...stops].map(([until, at]) => ({ until, at })).sort((x, y) => x.at - y.at),
  };
}

/** 离指针最近的那一天；还没拖过起点到第一站的一半，当没拖。 */
export function renewalStopNear(reach: RenewalReach, at: number): RenewalStop | null {
  if (at <= reach.startsAt) return null;
  let best: RenewalStop | null = null;
  let gap = at - reach.startsAt;
  for (const stop of reach.stops) {
    const away = Math.abs(stop.at - at);
    if (away > gap) break;
    best = stop;
    gap = away;
  }
  return best;
}

/** 两头都算在内的一段有多长：几年几个月零几天。 */
export function spanText(from: string, until: string): string {
  const end = shiftDate(until, 1);
  const after = (months: number) => {
    const month = shiftMonth(from.slice(0, 7), months);
    // 一月三十一日往后一个月没有三十一日，落在下月头一天。
    return shiftDate(month + from.slice(7), 0) || shiftMonth(month, 1) + '-01';
  };
  let months = 0;
  while (after(months + 1) <= end) months += 1;
  const days = Math.round((Date.parse(end) - Date.parse(after(months))) / dayLength);
  const years = Math.floor(months / 12);
  return [years ? years + ' 年' : '', months % 12 ? (months % 12) + ' 个月' : '', days ? days + ' 天' : ''].filter(Boolean).join(' ');
}

/** 跟着指针走的那两行字。at 是指针落在哪一刻。 */
export function renewalWords(reach: RenewalReach, stop: RenewalStop | null, at: number): { title: string; note: string; tone?: 'go' | 'no' } {
  if (stop)
    return {
      title: '续签到 ' + stop.until,
      note: (reach.lapsed ? '原协议已到期，新版从今天起' : `新版从 ${reach.startText} 接上`) + `，共 ${spanText(reach.startDay, stop.until)}`,
      tone: 'go',
    };
  return at < reach.endsAt - 4 * dayLength
    ? { title: '至 ' + reach.until, note: '向右拖是续签；提前结束要走终止协议', tone: 'no' }
    : { title: '至 ' + reach.until, note: '向右拖，续签到新的截止日' };
}

// ── 光标 ────────────────────────────────────────────────────

/** 光标记的是选中的写法（selectionText）：一家主体，或某一版协议。 */
export const timeRowSpot = (row: TimeRow) => selectionText(row.kind === 'company' ? { kind: 'company', id: row.companyId } : { kind: 'agreement', id: row.lead.key })!;
export const timeRowAt = (rows: readonly TimeRow[], spot: string | null) =>
  spot === null ? -1 : rows.findIndex((r) => (r.kind === 'company' ? timeRowSpot(r) === spot : r.bars.some((b) => 'agreement:' + b.agreement.key === spot)));

/** 上下换行，左右在同一份协议的几版之间走。到头不绕回。 */
export function timeStep(rows: readonly TimeRow[], spot: string | null, key: string, page = 10): string | null {
  if (!rows.length) return null;
  const at = timeRowAt(rows, spot);
  const to = (index: number) => timeRowSpot(rows[Math.max(0, Math.min(rows.length - 1, index))]);
  if (key === 'Home') return to(0);
  if (key === 'End') return to(rows.length - 1);
  if (at < 0) return key.startsWith('Arrow') || key.startsWith('Page') ? to(key === 'ArrowUp' ? rows.length - 1 : 0) : null;
  if (key === 'ArrowDown') return to(at + 1);
  if (key === 'ArrowUp') return to(at - 1);
  if (key === 'PageDown') return to(at + page);
  if (key === 'PageUp') return to(at - page);
  const row = rows[at];
  if (row.kind === 'company' || (key !== 'ArrowLeft' && key !== 'ArrowRight')) return null;
  const next = row.bars[row.bars.findIndex((b) => 'agreement:' + b.agreement.key === spot) + (key === 'ArrowLeft' ? -1 : 1)];
  return next ? 'agreement:' + next.agreement.key : null;
}
