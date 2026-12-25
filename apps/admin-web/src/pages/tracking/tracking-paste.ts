// 从承运商给的表格里贴几行：认出单号、时间，剩下的是承运商的说法。纯逻辑，不带 React。
//
// 认不准的一律留空、把原字交给人看，不猜：时间错几小时，照它定下的起算时间就跟着错；单号认错，别的货的轨迹会记到这件货上，而录上的单号
// 更正不了。

import { wallTimeToRfc3339 } from '../moment';
import type { EntryLine } from './tracking-draft';

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthWord = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const half = '上午|下午|凌晨|早上|中午|晚上';
const clock = `(?:(?<early>${half}) ?)?(?<hour>\\d{1,2}):(?<minute>\\d{2})(?::(?<second>\\d{2})(?:\\.\\d+)?)?(?: ?(?<late>[ap]\\.?m\\b\\.?|${half}))?`;
const timeForms: readonly { form: RegExp; day: (found: RegExpExecArray) => [string, number | string, string] }[] = [
  { form: new RegExp(`(\\d{4}) ?[-/.年] ?(\\d{1,2}) ?[-/.月] ?(\\d{1,2}) ?日?,? ?T?${clock}`, 'i'), day: (f) => [f[1], f[2], f[3]] },
  { form: new RegExp(`${monthWord} (\\d{1,2}),? (\\d{4}),?(?: at)? ${clock}`, 'i'), day: (f) => [f[3], months.indexOf(f[1].toLowerCase()) + 1, f[2]] },
  { form: new RegExp(`(\\d{1,2}) ${monthWord},? (\\d{4}),?(?: at)? ${clock}`, 'i'), day: (f) => [f[3], months.indexOf(f[2].toLowerCase()) + 1, f[1]] },
];
const bareClock = clock.replace(/\(\?<\w+>/g, '(');
/** 像时间却认不准的：月日分不清先后的，只有日子或只有钟点的。 */
const vague = new RegExp(`\\d{1,4}[-/.]\\d{1,2}[-/.]\\d{1,4}(?: ${bareClock})?|(?<!\\d)${bareClock}`, 'i');

/** 上下午写着的钟点折成二十四小时；对不上的（上午 13 点、晚上 12 点）答空。 */
function hourOf(hour: number, mark: string | undefined): number | null {
  if (!mark) return hour;
  if (mark === '中午') return hour === 11 || hour === 12 ? hour : null;
  const after = /^(?:p|下午|晚上)/i.test(mark);
  if (hour > 12 || hour === 0) return after === hour > 12 ? hour : null;
  if (mark === '晚上' && hour === 12) return null;
  return (hour % 12) + (after ? 12 : 0);
}

/**
 * 单子上写的时区：数是比世界时早几小时，字是照哪一地的钟（那里有夏令时），`chosen` 是照表单上选的。一样写法几处都在用的列出各处的时差，选的
 * 时区正好是其中一处才算认出来；CST 只认美国中部，中国的钟点与它同名而差十四小时，选着的又往往就是起头那个。
 */
const zones: Readonly<Record<string, number | string | readonly number[]>> = {
  UTC: 0, GMT: 0, Z: 0,
  EST: -5, EDT: -4, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8, HST: -10,
  ET: 'America/New_York', CT: 'America/Chicago', MT: 'America/Denver', PT: 'America/Los_Angeles',
  Eastern: 'America/New_York', Central: 'America/Chicago', Mountain: 'America/Denver', Pacific: 'America/Los_Angeles',
  CET: 1, CEST: 2, EET: 2, EEST: 3, MSK: 3, GST: 4, PKT: 5, ICT: 7, WIB: 7,
  SGT: 8, HKT: 8, MYT: 8, PHT: 8, AWST: 8, JST: 9, KST: 9, AEST: 10, AEDT: 11, NZST: 12, NZDT: 13,
  CST: [-6], IST: [5.5, 2, 1], BST: [1, 6],
  北京时间: 8, 香港时间: 8, 新加坡时间: 8, 世界时: 0, 格林尼治时间: 0,
  美东时间: 'America/New_York', 美中时间: 'America/Chicago', 美西时间: 'America/Los_Angeles', 太平洋时间: 'America/Los_Angeles',
  当地时间: 'chosen', 本地时间: 'chosen', 'Local Time': 'chosen', 'local time': 'chosen',
};
const longest = (names: readonly string[]) => [...names].sort((a, b) => b.length - a.length).join('|');
const region = ['Eastern', 'Central', 'Mountain', 'Pacific'];
const zoneNames = Object.keys(zones).filter((name) => !region.includes(name));
const offset = '[+-]\\d{1,2}(?::?\\d{2})?(?![\\d:])';
const zoneMark = (names: readonly string[]) => `(?:(?:UTC|GMT|utc|gmt) ?(?<behind>${offset})|(?<region>${region.join('|')})(?: Standard| Daylight)? Time|(?<name>${longest(names)}|utc|gmt)(?![A-Za-z]))`;
const zoneAfter = new RegExp(`^ ?[(（[]?(?:${zoneMark([...zoneNames, 'z'])}|(?<bare>${offset}))[)）\\]]?`);
/** 写在时间前面的、写在表头上的：两个字母的不认，那多半是州名。 */
const spelled = zoneNames.filter((name) => name.length > 2);
const zoneBefore = new RegExp(`(?<![A-Za-z])${zoneMark(spelled)}[:：]? ?$`);
const zoneInHead = new RegExp(`(?<![A-Za-z])${zoneMark(spelled)}`);

interface ZoneMark {
  text: string;
  zone: number | string | readonly number[] | null;
}
function markOf(found: RegExpExecArray | null): ZoneMark | null {
  if (!found) return null;
  const { behind, bare, region: where, name } = found.groups ?? {};
  const written = behind ?? bare;
  if (!written) return { text: found[0], zone: zones[where ?? (/^(?:utc|gmt|z)$/.test(name) ? name.toUpperCase() : name)] };
  const [, sign, hours, minutes = '00'] = /^([+-])(\d{1,2}):?(\d{2})?$/.exec(written) ?? [];
  // 前面没写 UTC 的一位数、没有哪里在用的时差，不当时区。
  const sound = (behind || hours.length === 2) && Number(hours) <= 14 && ['00', '30', '45'].includes(minutes);
  return { text: found[0], zone: sound ? (sign === '-' ? -1 : 1) * (Number(hours) + Number(minutes) / 60) : null };
}

const hourMs = 3_600_000;
/** 某地钟面上的一刻换成时刻；没有这一天、时区认不准的答空。 */
function momentOf(wall: string, mark: ZoneMark | null, chosen: string): string {
  const plain = wallTimeToRfc3339(wall, 'UTC');
  const own = wallTimeToRfc3339(wall, chosen);
  if (!plain || !own) return '';
  const zone = mark ? mark.zone : 'chosen';
  if (zone === null) return '';
  if (typeof zone === 'string') return zone === 'chosen' ? own : (wallTimeToRfc3339(wall, zone) ?? '');
  if (typeof zone === 'number') return new Date(Date.parse(plain) - zone * hourMs).toISOString().replace('.000Z', 'Z');
  return zone.includes((Date.parse(plain) - Date.parse(own)) / hourMs) ? own : '';
}

/** 一行字里写的时间；`at` 空着就是认不准。自己带着时区的照它，没带的照表头上写的，都没有才按选的 `chosen` 算。 */
function timeIn(line: string, chosen: string, head: ZoneMark | null): { text: string; at: string; said: string } | null {
  for (const { form, day } of timeForms) {
    const found = form.exec(line);
    if (!found) continue;
    const [year, month, date] = day(found);
    const { early, late, hour, minute, second = '00' } = found.groups ?? {};
    const after = markOf(zoneAfter.exec(line.slice(found.index + found[0].length)));
    const before = after ? null : markOf(zoneBefore.exec(line.slice(0, found.index)));
    const text = (before?.text ?? '') + found[0] + (after?.text ?? '');
    const two = (value: number | string) => String(value).padStart(2, '0');
    const sharp = early && late && early !== late ? null : hourOf(Number(hour), early ?? late);
    const own = after ?? before;
    const at = sharp === null ? '' : momentOf(`${year}-${two(month)}-${two(date)}T${two(sharp)}:${minute}:${second}`, own ?? head, chosen);
    return { text, at, said: own || !head ? text.trim() : `${text.trim()} ${head.text.trim()}` };
  }
  const [unsure] = vague.exec(line) ?? [];
  return unsure ? { text: unsure, at: '', said: unsure } : null;
}

const digits = (text: string) => text.match(/\d/g)?.length ?? 0;
const trimmed = (text: string) => text.replace(/^[\s|,;，；'"]+|[\s|,;，；'"]+$/g, '');
const numberLike = (token: string) => /^[A-Z0-9][A-Z0-9-]{6,}$/i.test(token) && digits(token) >= 4 && !/^\d{4}-\d{1,2}-\d{1,2}$/.test(token);
/** 表格把长数字写成了科学计数，尾数已经丢了。 */
const rounded = /^\d+(?:\.\d+)?E\+\d+$/i;
/** 一格里的单号中间带空格的连起来：全是数字的，或四个一组的大写字母与数字。 */
function joined(cell: string): string {
  const solid = cell.replace(/ /g, '');
  return /^[\d ]{12,}$/.test(cell) || (/^[A-Z0-9]{1,4}(?: [A-Z0-9]{2,4}){2,}$/.test(cell) && solid.length >= 10 && digits(solid) * 2 >= solid.length) ? solid : cell;
}
const cellsOf = (row: string) => row.replace(/：/g, ':').split('\t').map((cell) => joined(cell.trim().replace(/\s+/g, ' ')));

/** 单号在第几列：几行认得出单号的，它们多半在的那一列；一行都认不出的看表头。不是表格、没有这一列的答 -1。 */
function numberColumn(table: readonly (readonly string[])[]): number {
  const votes = new Map<number, number>();
  for (const cells of table) {
    const at = cells.length > 1 ? cells.findIndex((cell) => numberLike(trimmed(cell))) : -1;
    if (at >= 0) votes.set(at, (votes.get(at) ?? 0) + 1);
  }
  const [most] = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return most ? most[0] : table[0]?.length > 1 ? table[0].findIndex((cell) => /单号|tracking|waybill|\bawb\b/i.test(cell) && !digits(cell)) : -1;
}

interface Found {
  number: string;
  /** 看着是单号那一格，却认不出是哪个号。 */
  odd: string;
}
/** 没有单号那一列时从字里找。`before`、`behind` 是时间前后的字。 */
function numberIn(before: string, behind: string): Found {
  const parts = [before, behind].map((part) => part.split(/[\s|,;，；]+/).map(trimmed).filter(Boolean));
  const words = parts.flat();
  const number = words.find(numberLike);
  if (number) return { number, odd: '' };
  const stray = words.find((word) => rounded.test(word) || (/[/_]/.test(word) && digits(word) >= 4));
  if (stray) return { number: '', odd: stray };
  if (digits(before) >= 4 || (parts[0].length === 1 && digits(before))) return { number: '', odd: trimmed(before) };
  const [first = ''] = parts[1];
  return { number: '', odd: digits(first) >= 4 || (parts[1].length === 1 && digits(first)) ? first : '' };
}

/** 从表格贴来的几行。那一格空着、或整张都没有单号的，跟着上一行；写着却认不出的留空。表头那一行不要。 */
export function linesFrom(text: string, zone: string, newKey: () => string, credential = ''): EntryLine[] {
  const table = text.split(/\r?\n/).filter((row) => row.trim()).map(cellsOf);
  const column = numberColumn(table);
  const reading = (cells: readonly string[], head: ZoneMark | null) => {
    const own = column >= 0 && cells.length > 1 ? trimmed(cells[column] ?? '') : null;
    // 日子和钟点分在两格的，格子并成一行就连上了。
    const flat = (own === null ? cells : cells.filter((_, index) => index !== column)).join(' ').replace(/\s+/g, ' ');
    const time = timeIn(flat, zone, head);
    const start = time ? flat.indexOf(time.text) : 0;
    const [before, behind] = time ? [flat.slice(0, start), flat.slice(start + time.text.length)] : ['', flat];
    const plain = own !== null && digits(own) > 0 && /^[A-Z0-9][A-Z0-9 _/.-]*$/i.test(own);
    const { number, odd }: Found = own === null ? numberIn(before, behind) : { number: plain ? own : '', odd: plain ? '' : own };
    const rest = own === null ? `${before} ${behind}`.replace(number || odd, ' ') : `${before} ${behind}`;
    return { number, odd, time, status: trimmed(rest.replace(/\s+/g, ' ')) };
  };
  const known = ({ number, time }: ReturnType<typeof reading>) => !!number || !!time;
  const topped = table.length > 1 && !known(reading(table[0], null)) && known(reading(table[1], null));
  const head = topped ? markOf(zoneInHead.exec(table[0].join(' '))) : null;
  let last = credential;
  return (topped ? table.slice(1) : table).map((cells) => {
    const { number, odd, time, status } = reading(cells, head);
    // 认不出的那一行底下空着的，跟的是它，不是更上面那一行。
    last = number || (odd ? '' : last);
    return { key: newKey(), credential: last, at: time?.at ?? '', status, ...(time && !time.at ? { raw: time.said } : {}), ...(odd ? { odd } : {}) };
  });
}
