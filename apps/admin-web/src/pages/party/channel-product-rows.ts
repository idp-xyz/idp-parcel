// 渠道产品页两本册的行上派生格：在用与否、修订历史。都由区间与撤销对时点现算，册上不存状态列。纯函数，node:test 直接跑。

import { formatInstant, formatRange } from '../moment';
import type { ChannelAccountUseRecord, ChannelProductRecord } from './api';
import type { HistoryEntry } from './version-history';

/** 渠道产品此刻的样子：还没开始、在用、已停用。择优按择优时点对同一个区间判它选不选得中。 */
export function channelProductStandingLabel(record: Pick<ChannelProductRecord, 'effectiveStartsAt' | 'effectiveEndsAt'>, at: Date): string {
  const now = at.getTime();
  if (Date.parse(record.effectiveStartsAt) > now) return '还没开始';
  if (record.effectiveEndsAt && Date.parse(record.effectiveEndsAt) <= now) return '已停用';
  return '在用';
}

/** 一个渠道产品的修订链，新的在前；每一笔是一份完整的登记，不做相邻两笔的 diff。 */
export function channelProductHistoryOf(revisions: readonly ChannelProductRecord[]): HistoryEntry[] {
  return [...revisions]
    .sort((a, b) => b.revision - a.revision)
    .map((row) => ({
      version: String(row.revision),
      label: `第 ${row.revision} 修订`,
      interval: formatRange(row.effectiveStartsAt, row.effectiveEndsAt),
      note:
        `${row.name}；服务方：${row.providerPartyId}${row.carrierPartyId ? `；承运商：${row.carrierPartyId}` : ''}；` +
        `依据：${row.basis}；登记于 ${formatInstant(row.registeredAt)}`,
    }));
}

/** 授权此刻的样子：撤销先于区间——撤销了就是撤销了，不再看它到没到期。 */
export function channelAccountUseStandingLabel(
  record: Pick<ChannelAccountUseRecord, 'status' | 'effectiveStartsAt' | 'effectiveEndsAt'>,
  at: Date,
): string {
  if (record.status === 'REVOKED') return '已撤销';
  const now = at.getTime();
  if (Date.parse(record.effectiveStartsAt) > now) return '还没开始';
  if (record.effectiveEndsAt && Date.parse(record.effectiveEndsAt) <= now) return '已到期';
  return '有效';
}
