// 渠道产品、产品渠道设置、账号使用授权三本册的行上派生格：在用与否、修订历史。都由区间与撤销对时点现算，册上不存状态列；词取用语词典里有的那几个，徽章的
// 颜色随词典走。纯函数，node:test 直接跑。

import { formatInstant, formatRange } from '../moment';
import type { ChannelAccountUseRecord, ChannelProductRecord, ProductChannelMappingRecord } from './api';
import { accountUseInForce } from './channel-readiness';
import { updateOrdinalLabel } from './presentation';
import { partyNameOf, type NameDirectory } from './ref-links';
import type { HistoryEntry } from './version-history';

type Window = { effectiveStartsAt: string; effectiveEndsAt?: string };

function windowStanding(record: Window, at: Date, words: { live: string; over: string }): string {
  const now = at.getTime();
  if (Date.parse(record.effectiveStartsAt) > now) return '未生效';
  if (record.effectiveEndsAt && Date.parse(record.effectiveEndsAt) <= now) return words.over;
  return words.live;
}

/** 渠道产品此刻的样子。择优按择优时点对同一个区间判它选不选得中。 */
export function channelProductStandingLabel(record: Window, at: Date): string {
  return windowStanding(record, at, { live: '在用', over: '已停用' });
}

/** 一条产品渠道设置此刻的样子：只说它自己的有效期，所钉的产品版本在不在用由服务产品那一格说。 */
export function mappingStandingLabel(record: Window, at: Date): string {
  return windowStanding(record, at, { live: '在用', over: '已结束' });
}

/** 授权此刻的样子：撤销先于区间——撤销的时刻到了就是撤销了，不再看它到没到期；约在以后撤销的，到那时之前还能用。 */
export function channelAccountUseStandingLabel(
  record: Pick<ChannelAccountUseRecord, 'status' | 'revokedAt' | 'effectiveStartsAt' | 'effectiveEndsAt'>,
  at: Date,
): string {
  if (record.status === 'REVOKED' && (!record.revokedAt || Date.parse(record.revokedAt) <= at.getTime())) return '已撤销';
  if (accountUseInForce(record, at)) return '有效';
  return windowStanding(record, at, { live: '有效', over: '已到期' });
}

function newestFirst<Row extends { revision: number }>(revisions: readonly Row[]): Row[] {
  return [...revisions].sort((a, b) => b.revision - a.revision);
}

/** 一个渠道产品的修订链，新的在前；每一笔是一份完整的登记，不做相邻两笔的 diff。 */
export function channelProductHistoryOf(revisions: readonly ChannelProductRecord[], directory: NameDirectory): HistoryEntry[] {
  return newestFirst(revisions).map((row) => ({
    version: String(row.revision),
    label: updateOrdinalLabel(row.revision),
    interval: formatRange(row.effectiveStartsAt, row.effectiveEndsAt),
    note:
      `${row.name}；服务方：${partyNameOf(directory, row.providerPartyId)}` +
      `${row.carrierPartyId ? `；承运商：${partyNameOf(directory, row.carrierPartyId)}` : ''}；` +
      `依据：${row.basis}；登记于 ${formatInstant(row.registeredAt)}`,
  }));
}

/** 一条产品渠道设置的修订链；显式登的「没有渠道」如实写出，不留空。 */
export function mappingHistoryOf(revisions: readonly ProductChannelMappingRecord[], channelName: (id: string) => string): HistoryEntry[] {
  return newestFirst(revisions).map((row) => ({
    version: String(row.revision),
    label: updateOrdinalLabel(row.revision),
    interval: formatRange(row.effectiveStartsAt, row.effectiveEndsAt),
    note:
      `渠道：${row.channels.length > 0 ? row.channels.map(channelName).join('、') : '没有可走的渠道'}；依据：${row.basis}；` +
      `登记于 ${formatInstant(row.registeredAt)}`,
  }));
}

/** 一笔授权的修订链：改有效期与撤销各是一笔。 */
export function channelAccountUseHistoryOf(revisions: readonly ChannelAccountUseRecord[]): HistoryEntry[] {
  return newestFirst(revisions).map((row) => ({
    version: String(row.revision),
    label: updateOrdinalLabel(row.revision),
    interval: formatRange(row.effectiveStartsAt, row.effectiveEndsAt),
    closure: row.revokedAt ? `${formatInstant(row.revokedAt)} 起撤销，依据：${row.revocationBasis ?? '—'}` : undefined,
    note: `对方给出授权：${formatInstant(row.publishedAt)}；登记于 ${formatInstant(row.registeredAt)}`,
  }));
}
