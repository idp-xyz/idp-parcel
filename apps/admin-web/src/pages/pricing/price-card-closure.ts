import type { PriceCardRecord } from './api';
import { formatInstant } from '../moment';
import { dayText } from '../party/party-network';
import { priceCardStatus } from './price-card-content';
import { serviceProductsCollide } from './service-products';

/** 这一次收尾的落点：是哪一种、让位给哪一版。 */
export interface ClosureAction {
  kind: 'cut' | 'retire';
  successor: PriceCardRecord;
}

const moment = (value: string | undefined): number => (value === undefined || value === '' ? Number.NaN : Date.parse(value));

const lives = (row: PriceCardRecord, now: Date) => ['IN_FORCE', 'NOT_YET'].includes(priceCardStatus(row, now));
const endOf = (row: PriceCardRecord) => {
  const end = selectionEnd(row);
  return Number.isNaN(end) ? Infinity : end;
};

/** 这一版此刻能被选中的那一段的终点：适用期再被册上的截止点截一刀（截止只增不改，取最后一条）。缺席即开放式。 */
function selectionEnd(row: PriceCardRecord): number {
  const to = moment(row.effectiveTo);
  const cut = moment(row.selectionEndsAt);
  if (Number.isNaN(to)) return cut;
  if (Number.isNaN(cut)) return to;
  return Math.min(to, cut);
}

/**
 * 这一版此刻该露哪一种收尾入口，null 是不露。判据镜像领域门
 * （internal/parcelpricing/domain/price_card_closure.go）：同一方案的两个不同版本、问同一计价范围、方向与目的，都没结束；
 * 截止要后继的起点严格落在旧版的选用区间之内，退役要后继的起点不晚于旧版，两种都要后继盖到旧版选用段的尽头。
 * 还没开始的也算：明年的价今年就登好，旧版用到哪天可以先定下来，等它开始那天再办就已经撞上了。
 */
export function closureActionFor(row: PriceCardRecord, siblings: readonly PriceCardRecord[], now: Date): ClosureAction | null {
  if (!lives(row, now)) return null;
  const candidates = siblings.filter(
    (other) =>
      other.planId === row.planId &&
      other.planVersion !== row.planVersion &&
      other.scope === row.scope &&
      other.direction === row.direction &&
      other.purpose === row.purpose,
  );
  const oldStart = moment(row.effectiveFrom);
  const oldEnd = endOf(row);
  for (const successor of candidates) {
    if (!lives(successor, now)) continue;
    const start = moment(successor.effectiveFrom);
    if (start > oldStart && start < oldEnd && endOf(successor) >= oldEnd) return { kind: 'cut', successor };
  }
  for (const successor of candidates) {
    if (!lives(successor, now)) continue;
    if (moment(successor.effectiveFrom) <= oldStart && endOf(successor) >= oldEnd) return { kind: 'retire', successor };
  }
  return null;
}

/** 先登的让位给后登的；反过来的那一头是「停用这一版、改回旧的」，少见，但也办得到。 */
export const yieldsToNewer = (row: PriceCardRecord, action: ClosureAction): boolean => Date.parse(row.registeredAt) <= Date.parse(action.successor.registeredAt);

/** 日子有重叠、又会在同一次选价里撞上的两版：`row` 该让给 `successor`。`action` 空是让不了，接它的那一版比它早到期。 */
export interface Clash {
  row: PriceCardRecord;
  successor: PriceCardRecord;
  action: ClosureAction | null;
  /** 从哪一刻起选不出一版；已经撞上了的不晚于此刻。 */
  from: number;
}

/**
 * 同一张价卡的各版里撞上的头一对，近的在前。各管各的产品、或一版指名产品一版接其余的，选价时本来就分得开，不催。
 * 谁让谁：接的那一版还没开始，就让现在用的用到它开始；都开始了，先登的让给后登的。
 */
export function clashOf(versions: readonly PriceCardRecord[], now: Date): Clash | undefined {
  const live = versions.filter((v) => lives(v, now)).sort((a, b) => moment(a.registeredAt) - moment(b.registeredAt) || moment(a.effectiveFrom) - moment(b.effectiveFrom));
  const found = live.flatMap((older, i) =>
    live.slice(i + 1).flatMap((newer): Clash[] => {
      if (older.scope !== newer.scope || older.direction !== newer.direction || older.purpose !== newer.purpose || !serviceProductsCollide(older.serviceProducts, newer.serviceProducts)) return [];
      const from = Math.max(moment(older.effectiveFrom), moment(newer.effectiveFrom));
      if (from >= Math.min(endOf(older), endOf(newer))) return [];
      const waits = moment(older.effectiveFrom) > Math.max(moment(newer.effectiveFrom), now.getTime());
      const [row, successor] = waits ? [newer, older] : [older, newer];
      return [{ row, successor, action: closureActionFor(row, [row, successor], now), from }];
    }),
  );
  return found.sort((a, b) => a.from - b.from)[0];
}

/** 撞在哪、该怎么办，一句。 */
export function clashText({ row, successor, action, from }: Clash, now: Date): string {
  const both = from > now.getTime() ? `${successor.planVersion} 从 ${dayText(new Date(from).toISOString())} 起用，那天起和 ${row.planVersion} 撞上，算价时选不出一版。` : `${row.planVersion} 和 ${successor.planVersion} 都在用，算价时选不出一版。`;
  return action ? both : `${both}${successor.planVersion} 比 ${row.planVersion} 早到期，接不住它：另出一版到期不早于它的，或者停用 ${successor.planVersion}、改回 ${row.planVersion}。`;
}

/** 领域门的几种原因换成中文，认 `internal/parcelpricing/domain/price_card_closure.go` 里各错误的原句；没收录的原样带出。 */
const refusals: readonly (readonly [string, string])[] = [
  ['the named price card version is not on the register', '找不到这两版里的一版，刷新后再看'],
  ['is priced on another scope, direction or purpose', '两版的业务范围、给谁用或用途不一样，接不上'],
  ['the predecessor or the successor is already retired', '两版里有一版已经停用了，刷新后再看'],
  ["the successor's start is not strictly inside", '新版的开始日不在旧版的有效期里'],
  ['the successor starts after the predecessor', '新版比旧版晚开始，刷新后再办一次'],
  ["does not reach the end of the predecessor's selection", '新版比旧版早到期，后面那段日子没有价卡管；先出一版到期更晚的'],
  ['already retired in favour of another', '这一版已经让位给别的版本了，刷新后再看'],
];

/** 办完说清旧版用到哪一刻、之后按哪一版；没办成说原因。 */
export function closureAnswerNote(
  kind: ClosureAction['kind'],
  version: string,
  body: { outcome: string; cause?: string; selectionEndsAt?: string; successorVersion?: string; retiredAt?: string },
): string {
  if (body.outcome === 'NOT_ACCEPTED') {
    const cause = body.cause ?? '';
    return `没有办成：${refusals.find(([words]) => cause.includes(words))?.[1] ?? (cause || '系统没有说明原因')}。`;
  }
  if (body.outcome !== 'REGISTERED' && body.outcome !== 'ALREADY_REGISTERED') return `系统答复：${body.outcome}`;
  const at = kind === 'cut' ? body.selectionEndsAt : body.retiredAt;
  const again = body.outcome === 'ALREADY_REGISTERED' ? '之前已经办过了：' : '办好了：';
  return `${again}${version} 用到 ${at ? formatInstant(at) : '现在'}，之后按 ${body.successorVersion ?? '接它的那一版'} 算。`;
}
