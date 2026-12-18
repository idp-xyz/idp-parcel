import type { PriceCardRecord } from './api';
import { priceCardStatus } from './price-card-content';
import { purchasePlanParts, type PlanUses } from '../party/purchase-plan-pin';

// 成本价卡用不用由供应商协议说了算（purchase-plan-pin.ts 的 agreementsUsingPlan）：价卡自己的「生效中」只说这一版在适用期里、
// 选得到，不说有没有协议在用。没有协议约定的卡不会被用来算成本，产品不为它另设「停用」——那会让同一件事有两处说了算；要做的是
// 在价格表上把「谁在用」说出来，免得人把「生效中」读成「在起作用」。

/** 详情里那一句：哪几份在用协议约定了它、怎么约定的；一份都没有时提醒不会按它算成本。warn 为真时按提醒样式显示。 */
export function priceCardUseLine(uses: PlanUses | 'unread' | null): { warn: boolean; text: string } {
  if (uses === null) return { warn: false, text: '正在查哪些供应商协议用着这张价卡…' };
  if (uses === 'unread') return { warn: false, text: '没查到供应商协议；这张价卡有没有协议在用，请到供应商协议页核对。' };
  if (uses.uses.length === 0) {
    return uses.truncated
      ? { warn: false, text: '在用的供应商协议不止一页，查到的这一页里没有约定它的；请到供应商协议页核对。' }
      : {
          warn: true,
          text: '没有在用的供应商协议约定这张价卡，不会按它算成本。要用它，给供应商协议发新版把它加进去；不用就不必处理。',
        };
  }
  const named = uses.uses.map(({ agreement, reference }) => `${agreement.objectId} ${agreement.version}（${purchasePlanParts(reference, new Set()).pin}）`);
  return { warn: false, text: `供应商协议 ${named.join('、')}约定了它${uses.truncated ? '（只查了一页，可能不止这些）' : ''}。` };
}

/**
 * 列表状态下的那一句：在用协议都读到了而没有一份约定这个方案的，写明没有协议用它。售价卡、已收尾或过了适用期的版本、协议没读全
 * （plansInUse 为 null 或还没回来）时不说。
 */
export function priceCardUnusedNote(row: PriceCardRecord, plansInUse: ReadonlySet<string> | null | undefined, now: Date): string | null {
  if (row.direction !== 'BUY' || !plansInUse) return null;
  const status = priceCardStatus(row, now);
  if (status !== 'IN_FORCE' && status !== 'NOT_YET') return null;
  return plansInUse.has(row.planId) ? null : '没有供应商协议用它';
}
