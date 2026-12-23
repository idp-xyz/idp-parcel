// 一条报价此刻走到哪一步，说成人话。状态由服务端在读的时候派生（待答复、已接受、已过期……不入库），这里只配词、色调与余期。

import type { StatusTone } from '../../vocabulary/status';
import { formatInstant } from '../moment';
import { periodMomentText } from './series-values';
import type { QuotationListItem } from './quotation-api';
import type { QuoteLine } from './quote-book';

const dayMs = 86_400_000;

/** 离到期不足这么多天还没答复，提醒去催。 */
export const nearlyExpiredDays = 3;

export const quotationReadings = ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'REFERENCED_PRICE_WITHDRAWN', 'NOT_YET_VALID', 'VOIDED'] as const;

export const quotationReadingLabels: Record<string, string> = {
  PENDING: '待答复',
  ACCEPTED: '已接受',
  REJECTED: '已拒绝',
  EXPIRED: '已过期',
  REFERENCED_PRICE_WITHDRAWN: '价格已撤下',
  NOT_YET_VALID: '未到有效期',
  VOIDED: '已作废',
};

export interface QuotationStanding {
  label: string;
  tone: StatusTone;
  note?: string;
}

type Judged = Pick<QuotationListItem, 'validFrom' | 'validUntil' | 'reply' | 'void' | 'referencedDraftWithdrawn'> & { reading?: string };

export function quotationStandingOf(item: Judged, asOf: string): QuotationStanding {
  const label = quotationReadingLabels[item.reading ?? ''] ?? item.reading ?? '—';
  switch (item.reading) {
    case 'PENDING': {
      const days = Math.floor((Date.parse(item.validUntil) - Date.parse(asOf)) / dayMs);
      return { label, tone: days < nearlyExpiredDays ? 'warn' : 'info', note: days < 1 ? '不到 1 天就过期' : `还有 ${days} 天过期` };
    }
    case 'ACCEPTED':
      return {
        label,
        tone: 'good',
        note: [item.reply ? `${periodMomentText(item.reply.repliedAt)} 答复` : '', item.referencedDraftWithdrawn ? '价格后来撤下了' : '']
          .filter((part) => part !== '')
          .join('，'),
      };
    case 'REJECTED':
      return { label, tone: 'bad', note: item.reply?.rejectionReason || '没写原因' };
    case 'EXPIRED':
      return { label, tone: 'muted', note: '到期时还没有答复' };
    case 'REFERENCED_PRICE_WITHDRAWN':
      return { label, tone: 'bad', note: '客户不能再接受这一条' };
    case 'NOT_YET_VALID':
      return { label, tone: 'muted', note: `${periodMomentText(item.validFrom)} 起生效` };
    case 'VOIDED':
      return { label, tone: 'muted', note: item.void?.reason };
    default:
      return { label, tone: 'muted' };
  }
}

/** 左边那一行与右栏顶上怎么说：客户接受了的，接着说差哪一步。 */
export function quoteStandingOf({ item, use }: Pick<QuoteLine, 'item' | 'use'>, asOf: string): QuotationStanding {
  if (!use) return quotationStandingOf(item, asOf);
  if (use.step === 'using') return { label: '在用', tone: 'good', note: use.why };
  if (use.step === 'behind') return { label: '排在后面', tone: 'info', note: use.why };
  const waits = use.step === 'pending' || use.step === 'later';
  return { label: quotationReadingLabels.ACCEPTED, tone: waits ? 'info' : use.step === 'replaced' || use.step === 'unknown' ? 'muted' : 'warn', note: use.why };
}

/**
 * 有效期的说法。终点是「到这一刻为止、这一刻不算」：止在零点的，人说的是前一天那一整天，写成那个零点会让人多算一天。
 */
export function quotationValidityText(validFrom: string, validUntil: string): string {
  const until = periodMomentText(validUntil);
  const lastDay = /^\d{4}-\d{2}-\d{2}$/.test(until)
    ? formatInstant(new Date(Date.parse(validUntil) - 1).toISOString(), { precision: 'day' })
    : until;
  return `${periodMomentText(validFrom)} 至 ${lastDay}`;
}

/** 这一条还能不能记答复；不能时说为什么。过期的仍能补录：客户可能在有效期内答复了，只是记晚了。 */
export function quotationReplyBlockedNote(item: Judged): string | null {
  switch (item.reading) {
    case 'NOT_YET_VALID':
      return `有效期从 ${periodMomentText(item.validFrom)} 开始，客户在那之后答复才能记。`;
    case 'REFERENCED_PRICE_WITHDRAWN':
      return '这版价格已经撤下，不能再记答复。要继续报价，请从价格表换一版重新发出。';
    default:
      return null;
  }
}
