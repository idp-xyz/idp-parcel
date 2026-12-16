// 「登记渠道产品」逐格表单与渠道候选的纯逻辑（node:test 直接测）。载荷与在线口一次一项的形状相同（服务端
// registrationjson.ChannelProductDocument，装在 channelProducts 里）；租户不进载荷，取登录身份。
//
// 渠道产品是本公司在某个渠道服务方那里买的一项服务，编号由本公司起；映射、账号使用授权与择优取数都按这个编号指它。
// 服务方是卖这项服务、开面单、开账单的那一方——经渠道商买的就填渠道商；标称承运商只供人看与筛，可空。
// 停用在登记册上就是下一笔修订带上结束时间；页面给它一个单独的动作，只问什么时候停、凭什么停，别的内容照最新一笔不动。
//
// 登记册按修订推进，起作用的只有最新那一笔：改的时候把开始时间往后挪，等于从现在到那天之间没有可用的一笔（futureStartCaution）。

import { formatInstant, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import type { ChannelProductRecord } from './api';
import type { PickerOption } from './PublicationFormFields';

export interface ChannelProductDraft {
  channelProductId: string;
  /** 更新序号的文本。表单上不摆这一格，送出前由表单按册上最新一笔顶进去。 */
  revision: string;
  name: string;
  provider: string;
  /** 空串即不声明标称承运商。 */
  carrier: string;
  basis: string;
  /** 两个时刻都是本地墙钟（带 T）；结束时间空串即长期有效。 */
  effectiveStartsAt: string;
  effectiveEndsAt: string;
}

export function emptyChannelProductDraft(): ChannelProductDraft {
  return { channelProductId: '', revision: '', name: '', provider: '', carrier: '', basis: '', effectiveStartsAt: '', effectiveEndsAt: '' };
}

/** 没人起编号时用的前缀，编号由 nextPartyCode 接着往下数。 */
export const channelProductIdPrefix = 'CH';

/** 改册上的一条：内容照最新一笔带出，序号取下一笔；时刻换回本地墙钟，依据留给人填这一笔自己的。 */
export function channelProductDraftFromRecord(record: ChannelProductRecord, timeZone: string): ChannelProductDraft {
  return {
    channelProductId: record.channelProductId,
    revision: String(record.revision + 1),
    name: record.name,
    provider: record.providerPartyId,
    carrier: record.carrierPartyId ?? '',
    basis: '',
    effectiveStartsAt: wallTimeOf(new Date(record.effectiveStartsAt), timeZone),
    effectiveEndsAt: record.effectiveEndsAt ? wallTimeOf(new Date(record.effectiveEndsAt), timeZone) : '',
  };
}

export interface ChannelProductGap {
  path: 'channelProductId' | 'revision' | 'name' | 'provider' | 'carrier' | 'basis' | 'effectiveStartsAt' | 'effectiveEndsAt';
  text: string;
}

/** 点登记才报的问题，按页面从上到下。服务方与承运商在不在往来单位册上、停没停用由服务端判。 */
export function channelProductGaps(draft: ChannelProductDraft, timeZone: string): ChannelProductGap[] {
  const gaps: ChannelProductGap[] = [];
  if (draft.channelProductId.trim() === '') gaps.push({ path: 'channelProductId', text: '渠道产品编号不能留空。' });
  if (!/^[1-9]\d*$/.test(draft.revision.trim())) gaps.push({ path: 'revision', text: '更新序号要填 1 起的整数。' });
  if (draft.name.trim() === '') gaps.push({ path: 'name', text: '名称不能留空。' });
  if (draft.provider.trim() === '') gaps.push({ path: 'provider', text: '选一家渠道服务方。' });
  if (draft.basis.trim() === '') gaps.push({ path: 'basis', text: '来源单据不能留空。' });
  const startsAt = wallTimeToRfc3339(draft.effectiveStartsAt, timeZone);
  if (startsAt === null) gaps.push({ path: 'effectiveStartsAt', text: '开始时间要填，格式是 yyyy-mm-dd hh:mm:ss。' });
  if (draft.effectiveEndsAt !== '') {
    const endsAt = wallTimeToRfc3339(draft.effectiveEndsAt, timeZone);
    if (endsAt === null) gaps.push({ path: 'effectiveEndsAt', text: '结束时间的格式是 yyyy-mm-dd hh:mm:ss；长期有效就留空。' });
    else if (startsAt !== null && Date.parse(endsAt) <= Date.parse(startsAt)) gaps.push({ path: 'effectiveEndsAt', text: '结束时间要晚于开始时间。' });
  }
  return gaps;
}

export interface ChannelProductSnapshot {
  channelProducts: [
    {
      channelProductId: string;
      revision: number;
      name: string;
      provider: string;
      carrier?: string;
      basis: string;
      effectiveStartsAt: string;
      effectiveEndsAt?: string;
    },
  ];
}

/** 组出要送的那一项；还有没填好的格就答 null。 */
export function channelProductPayload(draft: ChannelProductDraft, timeZone: string): ChannelProductSnapshot | null {
  if (channelProductGaps(draft, timeZone).length > 0) return null;
  const startsAt = wallTimeToRfc3339(draft.effectiveStartsAt, timeZone);
  if (startsAt === null) return null;
  const endsAt = draft.effectiveEndsAt === '' ? null : wallTimeToRfc3339(draft.effectiveEndsAt, timeZone);
  const carrier = draft.carrier.trim();
  return {
    channelProducts: [
      {
        channelProductId: draft.channelProductId.trim(),
        revision: Number(draft.revision.trim()),
        name: draft.name.trim(),
        provider: draft.provider.trim(),
        ...(carrier !== '' ? { carrier } : {}),
        basis: draft.basis.trim(),
        effectiveStartsAt: startsAt,
        ...(endsAt ? { effectiveEndsAt: endsAt } : {}),
      },
    ],
  };
}

export interface DeactivationDraft {
  /** 本地墙钟（带 T）。 */
  endsAt: string;
  basis: string;
}

/** 停用：最新一笔原样带上结束时间与这一次的依据，登下一笔。填得不对时 payload 是 null，problem 说哪里不对。 */
export function channelProductDeactivation(
  record: ChannelProductRecord,
  draft: DeactivationDraft,
  timeZone: string,
): { payload: ChannelProductSnapshot | null; problem: string | null } {
  if (draft.endsAt === '') return { payload: null, problem: '停用时间要填。' };
  if (draft.basis.trim() === '') return { payload: null, problem: '来源单据不能留空，填停用这个渠道所凭的单据编号。' };
  const next = { ...channelProductDraftFromRecord(record, timeZone), basis: draft.basis, effectiveEndsAt: draft.endsAt };
  const gap = channelProductGaps(next, timeZone)[0];
  return gap ? { payload: null, problem: gap.text } : { payload: channelProductPayload(next, timeZone), problem: null };
}

/**
 * 改一条正在用的、又把开始时间填到以后：保存后起作用的是这一笔，到那个时刻之前一笔可用的都没有。`meanwhile` 说那段时间里会怎样。
 * 不拦——人可能就是要停一段。
 */
export function futureStartCaution(startsAt: string, timeZone: string, now: Date, current: { inForce: boolean }, meanwhile: string): string | null {
  if (!current.inForce) return null;
  const instant = wallTimeToRfc3339(startsAt, timeZone);
  if (instant === null || Date.parse(instant) <= now.getTime()) return null;
  return `保存后就按这一笔办，到 ${formatInstant(instant)} 之前${meanwhile}。要接着用，开始时间留原来的不动。`;
}

/**
 * 产品渠道设置与账号授权开始那一刻，所指的渠道要已经在用：早了晚了服务端都不收。答不合在哪里；合得上、或时刻还没填好答 null。
 */
export function channelStartProblem(channel: ChannelProductRecord, startsAt: string, timeZone: string): string | null {
  const instant = wallTimeToRfc3339(startsAt, timeZone);
  if (instant === null || channelProductOfferedAt(channel, new Date(instant))) return null;
  return Date.parse(channel.effectiveStartsAt) > Date.parse(instant)
    ? `「${channel.name}」从 ${formatInstant(channel.effectiveStartsAt)} 才开始用，开始时间不能早于它。`
    : `「${channel.name}」那时已经停用，选不了它。`;
}

/** 选进一个开始得更晚的渠道时，开始时间跟着它往后挪；本来就不早于它的不动。 */
export function startNotBeforeChannel(startsAt: string, channel: ChannelProductRecord | undefined, timeZone: string): string {
  if (channel === undefined) return startsAt;
  const instant = wallTimeToRfc3339(startsAt, timeZone);
  if (instant !== null && Date.parse(instant) >= Date.parse(channel.effectiveStartsAt)) return startsAt;
  return wallTimeOf(new Date(channel.effectiveStartsAt), timeZone);
}

/** 人动过没有：对着打开时的那一份比，代填的开始时间与带出来的原内容都不算人填的。 */
export function channelProductDirty(draft: ChannelProductDraft, opened: ChannelProductDraft): boolean {
  return (Object.keys(opened) as (keyof ChannelProductDraft)[]).some((key) => draft[key].trim() !== opened[key].trim());
}

/** 这一笔在时点 at 上有效：开始了、没结束。服务端核映射与授权时拿它们的起点对同一个区间，择优拿择优时点对。 */
export function channelProductOfferedAt(record: Pick<ChannelProductRecord, 'effectiveStartsAt' | 'effectiveEndsAt'>, at: Date): boolean {
  const now = at.getTime();
  if (Date.parse(record.effectiveStartsAt) > now) return false;
  return !record.effectiveEndsAt || Date.parse(record.effectiveEndsAt) > now;
}

/**
 * 渠道候选：名称、编号与服务方，不在用的括注出来。不按区间筛——还没开始的也列出，选了由服务端判；只是让人在选之前看得见。
 * 服务方名称从往来单位册转写，转不出时显编号。
 */
export function channelProductOptionsOf(
  products: readonly ChannelProductRecord[],
  partyNames: ReadonlyMap<string, string>,
  at: Date,
): PickerOption[] {
  return products.map((row) => {
    const provider = partyNames.get(row.providerPartyId) ?? row.providerPartyId;
    const offered = channelProductOfferedAt(row, at);
    const standing = offered ? '' : Date.parse(row.effectiveStartsAt) > at.getTime() ? '（未生效）' : '（已停用）';
    return { value: row.channelProductId, label: `${row.name} · ${row.channelProductId} · 服务方 ${provider}${standing}` };
  });
}
