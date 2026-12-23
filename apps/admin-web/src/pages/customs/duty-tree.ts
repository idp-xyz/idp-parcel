// 「税费与扣货」左边那棵树怎么排、怎么筛：一个报关批次一组，底下摆各笔税费和各条扣货；有事要办的在前。
import { labelFor } from '../../vocabulary/status';
import type { ExternalResultBody } from './api';
import { customsSetupHash } from './customs-setup-address';
import { directionLabel } from './customs-tree';
import { dutyTasks, piecesOf, type BatchEntry, type DutyBook, type DutyEntry, type DutyTask, type HoldEntry, type StepStop } from './duty-book';

interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: boolean[];
  open?: boolean;
}
export type DutyRow = Place & { batch: BatchEntry } & ({ kind: 'batch' } | { kind: 'duty'; duty: DutyEntry } | { kind: 'hold'; hold: HoldEntry } | { kind: 'decision'; decision: ExternalResultBody });
export type DutyShow = 'batches' | 'list';

const plain = (part: string) => part.replace(/\|/g, '%7C');
export const batchKey = (batch: string) => `batch|${plain(batch)}`;
export const dutyKey = (batch: string, duty: string) => `duty|${plain(batch)}|${plain(duty)}`;
export const holdKey = (batch: string, hold: string) => `hold|${plain(batch)}|${plain(hold)}`;
export const decisionKey = (batch: string, source: string) => `decision|${plain(batch)}|${plain(source)}`;
/** 一行归哪一批，答那一批的键。 */
export const batchKeyOf = (key: string) => `batch|${key.split('|')[1] ?? ''}`;
/** 行的键指着哪一批、哪一笔、哪一条；册子重读以后照它再找。海关的决定写在它那一批里。 */
export function placeOf(book: DutyBook, key: string): { batch: BatchEntry; duty?: DutyEntry; hold?: HoldEntry } | null {
  const [kind, unit = '', id = ''] = key.split('|');
  const batch = book.byKey.get(unit.replace(/%7C/g, '|'));
  if (!batch) return null;
  if (kind === 'batch' || kind === 'decision') return { batch };
  const duty = kind === 'duty' ? batch.duties.find((one) => plain(one.duty) === id) : undefined;
  const hold = kind === 'hold' ? batch.holds.find((one) => plain(one.key) === id) : undefined;
  return duty || hold ? { batch, duty, hold } : null;
}

export const taskCount = (book: DutyBook, task: DutyTask) => book.batches.filter((batch) => batch.tasks.includes(task)).length;

const wordsOf = (phrase: string) => phrase.toLowerCase().split(/\s+/).filter(Boolean);
const has = (text: string, words: readonly string[]) => {
  const low = text.toLowerCase();
  return words.every((word) => low.includes(word));
};
export interface DutyFilter {
  phrase: string;
  task: DutyTask | '';
  /** 清关单关了、也没有事要办的也列。 */
  ended: boolean;
  /** 刚办好的那一批：办完就不在筛出来的里头了，右栏还开着时留着它，好接着办下一批。`rank` 是办之前排在哪一档，照旧摆在原处。 */
  keep?: { key: string; rank?: number };
}
type NameOf = (reference: string) => string;
const textOf = (batch: BatchEntry) => [batch.key, batch.waybill, batch.case?.documentNumber, batch.procedure, batch.direction && directionLabel(batch.direction), ...batch.parcels].filter(Boolean).join('\n');
const dutyText = (duty: DutyEntry, nameOf: NameOf) => {
  const told = duty.told ?? duty.before;
  const said = [told, duty.waiver].flatMap((row) => (row ? [nameOf(row.obligor), row.obligor, row.target, nameOf(row.target), row.requirement, row.noPayBasis] : []));
  return [duty.duty, duty.result?.rawSemantics, ...said, ...duty.checks.flatMap((check) => [check.funds, check.basis]), duty.duty && '税费', duty.waiver && '不用付'].filter(Boolean).join('\n');
};
const holdText = (hold: HoldEntry) => [hold.by === 'customs' ? '海关扣货' : '公司扣货', hold.id, hold.internal?.source, hold.internal?.basis, hold.internal?.condition, hold.decision?.rawSemantics, hold.regulatory?.decision, ...hold.items.map((item) => item.scope)].filter(Boolean).join('\n');

const decisionText = (row: ExternalResultBody) => ['海关决定', labelFor(row.layer ?? ''), row.source, row.rawSemantics].filter(Boolean).join('\n');

export const rankOf = (batch: BatchEntry) => (batch.tasks.length ? dutyTasks.indexOf(batch.tasks[0]) : batch.unheld.length ? 7 : batch.open ? 8 : 9);
const at = (batch: BatchEntry) => Date.parse(batch.unit?.formedAt ?? batch.holds[0]?.since ?? '') || 0;
/** 平时只列有税费、有扣货、或者该说要不要付税的；搜的时候每一批都找得到。 */
const matters = (batch: BatchEntry, ended: boolean) => batch.tasks.length > 0 || batch.unheld.length > 0 || ((batch.open || ended) && (batch.duties.length > 0 || batch.holds.length > 0 || batch.taxed.length > 0 || batch.stops.some((stop) => stop.unset)));
export const endedCount = (book: DutyBook) => book.batches.filter((batch) => !matters(batch, false) && matters(batch, true)).length;

/** `turned` 里是收起来的那几批。 */
export function dutyRows(book: DutyBook, filter: DutyFilter, turned: ReadonlySet<string>, nameOf: NameOf): DutyRow[] {
  const rank = (batch: BatchEntry) => (batch.key === filter.keep?.key ? filter.keep.rank : undefined) ?? rankOf(batch);
  const words = wordsOf(filter.phrase);
  const kept = book.batches
    .flatMap((batch) => {
      const kept = batch.key === filter.keep?.key;
      if (!kept && (filter.task ? !batch.tasks.includes(filter.task) : !words.length && !matters(batch, filter.ended))) return [];
      const own = textOf(batch);
      const lines = [...batch.duties.map((duty) => ({ duty, text: dutyText(duty, nameOf) })), ...batch.holds.map((hold) => ({ hold, text: holdText(hold) })), ...batch.unheld.map((decision) => ({ decision, text: decisionText(decision) }))];
      if (kept) return [{ batch, wanted: lines }];
      const wanted = has(own, words) ? lines : lines.filter((line) => has(`${own}\n${line.text}`, words));
      return wanted.length || has(own, words) ? [{ batch, wanted }] : [];
    })
    .sort((a, b) => rank(a.batch) - rank(b.batch) || at(b.batch) - at(a.batch) || a.batch.key.localeCompare(b.batch.key));
  const rows: DutyRow[] = [];
  kept.forEach(({ batch, wanted }, i) => {
    const key = batchKey(batch.key);
    const open = wanted.length ? !turned.has(key) : undefined;
    rows.push({ kind: 'batch', key, batch, level: 0, position: i + 1, siblings: kept.length, last: i === kept.length - 1, guides: [], open });
    if (!open) return;
    wanted.forEach((line, j) => {
      const place = { batch, level: 1, position: j + 1, siblings: wanted.length, last: j === wanted.length - 1, guides: [] };
      if ('duty' in line) rows.push({ ...place, kind: 'duty', duty: line.duty, key: dutyKey(batch.key, line.duty.duty) });
      else if ('hold' in line) rows.push({ ...place, kind: 'hold', hold: line.hold, key: holdKey(batch.key, line.hold.key) });
      else rows.push({ ...place, kind: 'decision', decision: line.decision, key: decisionKey(batch.key, line.decision.source) });
    });
  });
  return rows;
}

/** 一步在格子里怎么写。 */
export function stopWords(stop: StepStop | undefined): { text: string; tone: 'bad' | 'warn' | 'quiet' } {
  if (!stop) return { text: '', tone: 'quiet' };
  if (stop.held) return { text: stop.some ? `扣 ${stop.some} 件` : '扣着', tone: 'bad' };
  if (stop.unset) return { text: '规则没定', tone: 'warn' };
  return stop.tax ? { text: '等税费', tone: 'warn' } : { text: '不拦', tone: 'quiet' };
}
export const batchTitle = (batch: BatchEntry) => (batch.kind === 'loose' && batch.waybill ? batch.waybill : batch.key);
export function batchNote(batch: BatchEntry): string {
  if (batch.kind === 'loose') return batch.waybill ? `包裹 ${batch.key}，还没进报关批次` : '还没进报关批次';
  const many = batch.parcels.length > 1 ? `${batch.parcels.length} 件` : '';
  return [batch.direction && directionLabel(batch.direction), batch.waybill && `运单 ${batch.waybill}`, many, batch.live ? (batch.open ? '' : '清关单已关') : '已换成别的批次'].filter(Boolean).join(' · ');
}

/** 一笔税费叫什么：海关原文；人工录进来的编号去掉系统加的前缀。 */
export const sourceText = (source: string) => source.replace(/^MANUAL\//, '');
export const dutyTitle = (duty: DutyEntry) => (duty.duty ? duty.result?.rawSemantics?.trim() || sourceText(duty.duty) : '不用付税');
export const holdTitle = (hold: HoldEntry) => (hold.by === 'customs' ? '海关扣货' : '公司扣货');
export const holdReason = (hold: HoldEntry) => (hold.internal ? hold.internal.basis : hold.decision?.rawSemantics?.trim() || sourceText(hold.regulatory?.decision ?? ''));
export const decisionTitle = (row: ExternalResultBody) => row.rawSemantics?.trim() || sourceText(row.source);
/** 税费规则没定的，去「清关设置」哪儿定：这一批另登了放行检查的找这一批，不然找这种清关方式。 */
export const ruleHash = (batch: BatchEntry) => customsSetupHash('sides', batch.stops.some((stop) => stop.unset === 'batch') ? batch.key : batch.procedure);
/** 这一条其实是在哪一批里扣的：同一件货出口、进口各在一批里，扣了那一批，这一批也走不了。就扣在这一批的答空串。 */
export const heldFrom = (batch: BatchEntry, hold: HoldEntry) => hold.items.find((item) => item.scope !== batch.key && !batch.parcels.includes(item.scope))?.scope ?? '';
/** 扣货那一行某一步怎么写：拦着、还没说准、已经放了。 */
export function holdStep(batch: BatchEntry, hold: HoldEntry, step: string): { text: string; tone: 'bad' | 'warn' | 'quiet' } {
  const all = hold.items.filter((item) => item.step === step);
  const open = hold.open.filter((item) => item.step === step);
  if (!all.length) return { text: '', tone: 'quiet' };
  if (!open.length) return { text: '放了', tone: 'quiet' };
  const sure = open.filter((item) => !item.unsure);
  if (!sure.length) return { text: '还没说准', tone: 'warn' };
  const pieces = piecesOf(sure);
  return { text: pieces < batch.parcels.length ? `拦 ${pieces} 件` : '拦', tone: 'bad' };
}
