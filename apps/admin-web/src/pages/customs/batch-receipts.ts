// 清关批量办理里的回执（纯函数，node:test 直接跑）：一张单一行，填了哪几格就登哪几步；清单可以整份贴进来。

import { formatInstant } from '../catalogue-view';
import { wallTimeToRfc3339 } from '../moment';
import { parcelNoOf } from '../shipment-request/ref-no';
import type { ReceiptRow } from './batch-plan';

/** 一张单的回执。raw 是从清单上贴过来的那一行，作为回执原文留下。 */
export interface ReceiptEntry {
  number: string;
  lodgedAt: string;
  acceptedAt: string;
  releasedAt: string;
  raw: string;
}

export interface ReceiptShared {
  /** 所凭原件：这一批回执从哪份清单、哪封邮件来。 */
  original: string;
  /** 空着就照各单自己带出来的。 */
  role: string;
}

export const emptyReceipt: ReceiptEntry = { number: '', lodgedAt: '', acceptedAt: '', releasedAt: '', raw: '' };

export function receiptBlank(entry: ReceiptEntry): boolean {
  return entry.lodgedAt === '' && entry.acceptedAt === '' && entry.releasedAt === '';
}

/** 这一张要登的还差什么。 */
export function receiptGaps(row: ReceiptRow, entry: ReceiptEntry, shared: ReceiptShared): string[] {
  const gaps = [...row.gaps];
  if (receiptBlank(entry)) return [...gaps, '填回执上的时间，或粘贴回执清单'];
  const answered = (entry.acceptedAt !== '' && !row.accepted) || entry.releasedAt !== '';
  // 清单上常连先前登过的几步一起列着：没有一步要新登的不算可以办，免得什么都没送却说办好了。
  if (!answered && (row.sent || entry.lodgedAt === '')) return [...gaps, '清单上的这几步都登过了，等下一步的回执'];
  for (const [label, at] of [
    ['递交时间', entry.lodgedAt],
    ['受理时间', entry.acceptedAt],
    ['放行时间', entry.releasedAt],
  ]) {
    if (at !== '' && Number.isNaN(Date.parse(at))) gaps.push(`${label}没填全`);
  }
  if (!row.sent && entry.lodgedAt === '' && answered) gaps.push('还没记过递交，先填递交时间');
  if (answered && entry.number === '') gaps.push('填受理号');
  if (answered && (shared.role || row.role) === '') gaps.push('填发出机构');
  if (shared.original === '') gaps.push('填所凭原件');
  return gaps;
}

export type ReceiptLayer = 'BUSINESS_ACCEPTANCE' | 'RELEASE_RESULT';

/** 回执原文：贴进来的照原样留；手填的把填的几格写成一句，原件另有引用可查。 */
export function receiptText(entry: ReceiptEntry, layer: ReceiptLayer): string {
  if (entry.raw !== '') return entry.raw;
  return layer === 'RELEASE_RESULT'
    ? `受理号 ${entry.number}，${formatInstant(entry.releasedAt)} 放行`
    : `受理号 ${entry.number}，${formatInstant(entry.acceptedAt)} 受理`;
}

type ReceiptField = 'key' | 'number' | 'lodgedAt' | 'acceptedAt' | 'releasedAt';
const receiptOrder: readonly ReceiptField[] = ['key', 'number', 'lodgedAt', 'acceptedAt', 'releasedAt'];
// 从窄到宽认：「受理号」在「受理」前，否则号会被当成时间；认单号的放最后，「运单放行时间」这样的表头才不会被当成单号。
const headerWords: readonly [RegExp, ReceiptField][] = [
  [/受理号|报关单号|回执号|entry\s*no/i, 'number'],
  [/递交|提交/, 'lodgedAt'],
  [/受理/, 'acceptedAt'],
  [/放行/, 'releasedAt'],
  [/清关单|运单|包裹|批次|单号/, 'key'],
];

function headerOf(cells: readonly string[]): (ReceiptField | undefined)[] | null {
  const columns = cells.map((cell) => headerWords.find(([word]) => word.test(cell))?.[1]);
  return columns.includes('key') && columns.includes('number') ? columns : null;
}

/** 清单上的时刻：带时区的照认，没带的按页面显示的时区读。认不出交回 null。 */
export function receiptInstant(text: string, timeZone: string): string | null {
  if (/T.*(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const instant = new Date(text);
    return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
  }
  const wall = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T](\d{1,2})(:\d{2}(?::\d{2})?)$/.exec(text);
  if (!wall) return null;
  const two = (digits: string) => digits.padStart(2, '0');
  return wallTimeToRfc3339(`${wall[1]}-${two(wall[2])}-${two(wall[3])}T${two(wall[4])}${wall[5]}`, timeZone);
}

/** 一张单在清单上可能写成哪几种：清关单号、报关批次、包裹号，与关务义务后面带的那个运单号。 */
function namesOf(row: ReceiptRow): string[] {
  const { obligation, parcels } = row.record;
  const slash = obligation.lastIndexOf('/');
  return [row.number, row.record.case, row.unit, ...(slash > 0 ? [obligation.slice(slash + 1)] : []), ...parcels.flatMap(({ parcel }) => [parcel, parcelNoOf(parcel)])];
}

/**
 * 把报关行或单一窗口给的回执清单贴进来，一行一张。列照表头认，没有表头按「单号、受理号、递交、受理、放行」的顺序。认不出的
 * 行逐行说为什么；同一个运单号对得上出口与进口两张时不挑，要写清关单号。
 */
export function parseReceipts(
  text: string,
  rows: readonly ReceiptRow[],
  timeZone: string,
): { entries: Map<string, ReceiptEntry>; problems: string[] } {
  const entries = new Map<string, ReceiptEntry>();
  const problems: string[] = [];
  let columns: readonly (ReceiptField | undefined)[] = receiptOrder;

  const read = (line: string): string | null => {
    const cells = line.split(line.includes('\t') ? '\t' : /[,，;；]| {2,}/).map((cell) => cell.trim());
    const header = headerOf(cells);
    if (header) {
      columns = header;
      return null;
    }
    const cellOf = (field: ReceiptField) => cells[columns.indexOf(field)] ?? '';
    const name = cellOf('key');
    const matched = rows.filter((row) => namesOf(row).includes(name));
    if (matched.length === 0) return `「${name}」不在等回执的清关单里`;
    if (matched.length > 1) return `「${name}」对得上 ${matched.map((row) => row.number).join('、')}，改写清关单号`;
    const [row] = matched;
    if (entries.has(row.key)) return `${row.number} 前面已经有一行`;
    const entry: ReceiptEntry = { ...emptyReceipt, number: cellOf('number'), raw: line.trim() };
    for (const field of ['lodgedAt', 'acceptedAt', 'releasedAt'] as const) {
      const cell = cellOf(field);
      if (cell === '') continue;
      const instant = receiptInstant(cell, timeZone);
      if (instant === null) return `时间「${cell}」认不出，写成 2026-12-23 14:05`;
      entry[field] = instant;
    }
    entries.set(row.key, entry);
    return null;
  };

  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === '') return;
    const problem = read(line);
    if (problem !== null) problems.push(`第 ${index + 1} 行：${problem}`);
  });
  return { entries, problems };
}
