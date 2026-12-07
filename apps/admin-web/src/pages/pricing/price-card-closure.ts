import type { PriceCardRecord } from './api';
import { formatInstant } from '../moment';
import { priceCardStatus } from './price-card-content';

/** 这一次收尾的落点：是哪一种、让位给哪一版。 */
export interface ClosureAction {
  kind: 'cut' | 'retire';
  successor: PriceCardRecord;
}

const moment = (value: string | undefined): number => (value === undefined || value === '' ? Number.NaN : Date.parse(value));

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
 * （internal/parcelpricing/domain/price_card_closure.go）：同一方案的两个不同版本、问同一计价范围、方向与目的；
 * 截止要旧版与后继此刻都可选、且后继的起点严格落在旧版的选用区间之内；退役要后继的起点不晚于旧版、
 * 并且盖到旧版选用段的尽头。页面只露入口、不预判答案：条件不满足时领域照样答未受理，页面照实说。
 */
export function closureActionFor(row: PriceCardRecord, siblings: readonly PriceCardRecord[], now: Date): ClosureAction | null {
  if (priceCardStatus(row, now) !== 'IN_FORCE') return null;
  const candidates = siblings.filter(
    (other) =>
      other.planId === row.planId &&
      other.planVersion !== row.planVersion &&
      other.scope === row.scope &&
      other.direction === row.direction &&
      other.purpose === row.purpose,
  );
  const oldStart = moment(row.effectiveFrom);
  const oldEnd = selectionEnd(row);
  for (const successor of candidates) {
    if (priceCardStatus(successor, now) !== 'IN_FORCE') continue;
    const start = moment(successor.effectiveFrom);
    if (Number.isNaN(start) || !(start > oldStart)) continue;
    if (!Number.isNaN(oldEnd) && !(start < oldEnd)) continue;
    return { kind: 'cut', successor };
  }
  for (const successor of candidates) {
    if (priceCardStatus(successor, now) !== 'IN_FORCE') continue;
    const start = moment(successor.effectiveFrom);
    if (Number.isNaN(start) || start > oldStart) continue;
    const successorEnd = selectionEnd(successor);
    const reaches = Number.isNaN(oldEnd) ? Number.isNaN(successorEnd) : !Number.isNaN(successorEnd) && successorEnd >= oldEnd;
    if (reaches) return { kind: 'retire', successor };
  }
  return null;
}

/** 收尾两口的词表答，与后端 priceCardClosureAnswer 同源。 */
export const priceCardClosureOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记',
  ALREADY_REGISTERED: '已登记（重放）',
  NOT_ACCEPTED: '未受理',
};

/** 收尾的答案区：人话加落点。截止交回截止点与后继，退役交回后继与退役时刻；未受理时原因随 cause 过线，页面照实说。 */
export function closureAnswerNote(
  kind: ClosureAction['kind'],
  body: { outcome: string; cause?: string; selectionEndsAt?: string; successorVersion?: string; retiredAt?: string },
): string {
  const label = priceCardClosureOutcomeLabels[body.outcome] ?? body.outcome;
  if (body.outcome === 'NOT_ACCEPTED') {
    return `这次收尾不成立，一行没写：${body.cause ?? '原因没交回来'}。要改请求或先去登后继，重试同一份不会变好。`;
  }
  const successor = body.successorVersion === undefined ? '' : `后继 ${body.successorVersion}`;
  if (kind === 'cut') {
    const point = body.selectionEndsAt === undefined ? '' : formatInstant(body.selectionEndsAt);
    return `${label}。旧版此后选到 ${point}，从那一刻起选${successor}。`;
  }
  const point = body.retiredAt === undefined ? '' : formatInstant(body.retiredAt);
  return `${label}。从 ${point} 起旧版不再参选，${successor} 接上。`;
}