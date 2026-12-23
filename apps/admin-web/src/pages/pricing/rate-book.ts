// 「汇率与燃油费率」左边那一棵：一项此刻差哪一步、归哪一类、怎么筛。旧不旧、该不该登只听服务端的（series-values 的 valueStandingOf 把它说成话）。
import type { ReferenceSeriesCoverageRecord } from './api';

export type RateTask = 'review' | 'gap' | 'returned' | 'due' | 'unscheduled';
export type RateState = RateTask | 'using' | 'idle';

/** 要办的事摆出来的先后：等着算不出账的排在提醒前面。 */
export const rateTasks: readonly RateTask[] = ['review', 'gap', 'returned', 'due', 'unscheduled'];

/**
 * 一项此刻轮到谁办哪一步。有新登的在等复核就先复核它：这时再登一版，会把等着的那一版里的数值漏掉。
 * 按期公布的金额只在旺季有数，两段之间空着不算断。
 */
export function rateStateOf(row: ReferenceSeriesCoverageRecord): RateState {
  if (row.unreviewedVersionCount > 0) return 'review';
  if (row.returnedVersionCount > 0) return 'returned';
  switch (row.standing) {
    case 'NOT_IN_FORCE':
      return 'gap';
    case 'OUT_OF_PERIOD':
      return row.kind !== 'PUBLISHED_AMOUNT' && row.previousPeriod ? 'gap' : 'idle';
    case 'OVERDUE':
      return 'due';
    case 'UNSCHEDULED':
      return 'unscheduled';
    case 'CURRENT':
      return 'using';
    default:
      return row.inForce ? 'using' : 'gap';
  }
}

export const rateKey = (row: { seriesId: string; kind: string }) => `${row.kind}:${row.seriesId}`;
const kindOrder = ['EXCHANGE_RATE', 'FUEL_RATE', 'PUBLISHED_AMOUNT'];

interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: boolean[];
  open?: boolean;
}
export type RateRow = Place & ({ kind: 'group'; rate: string; count: number } | { kind: 'series'; rate: string; series: ReferenceSeriesCoverageRecord });
export interface RateGroup {
  rate: string;
  series: ReferenceSeriesCoverageRecord[];
}

/** 按种类分组，筛过以后还剩哪几项。空格隔开的几个词要同时满足；`said` 给出界面上写着的字（种类、状态）。 */
export function rateGroups(
  rows: readonly ReferenceSeriesCoverageRecord[],
  filter: { phrase: string; task: RateTask | '' },
  said: (row: ReferenceSeriesCoverageRecord) => string,
): RateGroup[] {
  const words = filter.phrase.toLowerCase().split(/\s+/).filter(Boolean);
  const kept = rows.filter((row) => {
    if (filter.task && rateStateOf(row) !== filter.task) return false;
    const text = `${row.seriesId}\n${said(row)}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const kinds = [...kindOrder, ...kept.map((row) => row.kind).filter((kind) => !kindOrder.includes(kind))];
  return [...new Set(kinds)].flatMap((rate) => {
    const series = kept.filter((row) => row.kind === rate).sort((a, b) => a.seriesId.localeCompare(b.seriesId));
    return series.length ? [{ rate, series }] : [];
  });
}

export const groupKey = (rate: string) => 'kind:' + rate;

export function rateRows(groups: readonly RateGroup[], closed: ReadonlySet<string>): RateRow[] {
  const rows: RateRow[] = [];
  groups.forEach(({ rate, series }, i) => {
    const key = groupKey(rate);
    const open = !closed.has(key);
    rows.push({ kind: 'group', key, rate, count: series.length, level: 0, position: i + 1, siblings: groups.length, last: i === groups.length - 1, guides: [], open });
    if (!open) return;
    series.forEach((row, j) => {
      rows.push({ kind: 'series', key: rateKey(row), rate, series: row, level: 1, position: j + 1, siblings: series.length, last: j === series.length - 1, guides: [] });
    });
  });
  return rows;
}

/** 复核完这一项接着看哪一项：排在它后面的先，后面没有了从头来。 */
export function nextToReview(rows: readonly ReferenceSeriesCoverageRecord[], after: string | null): { row: ReferenceSeriesCoverageRecord; left: number } | null {
  const waiting = rows.filter((row) => rateStateOf(row) === 'review');
  const at = waiting.findIndex((row) => rateKey(row) === after);
  const others = [...waiting.slice(at + 1), ...waiting.slice(0, Math.max(at, 0))];
  return others.length ? { row: others[0], left: others.length } : null;
}
