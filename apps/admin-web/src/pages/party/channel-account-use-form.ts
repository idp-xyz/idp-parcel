// 「登记账号使用授权」与「撤销」两张表单的纯逻辑（node:test 直接测）。载荷是在线口的形状（服务端
// channelAccountUseDocument / channelAccountUseRevocationDocument）；租户不进载荷，取登录身份。
//
// 一笔授权说：账号持有人（grantor）允许被授权人（grantee）在一个范围、一段期间里，在某个渠道产品上用这个账号。技术上
// 能不能连、业务上给没给授权是两格，各自如实答——技术可用不等于业务授权；业务未授权时服务端不登，答`业务未授权`。
// 两格都不代填：缺省值会把一句没人说过的话登进册。

import { wallTimeToRfc3339 } from '../moment';
import type { ChannelAccountUseRecord } from './api';

export type TechnicalStanding = '' | 'TECHNICALLY_AVAILABLE' | 'TECHNICALLY_UNAVAILABLE';
export type BusinessStanding = '' | 'BUSINESS_AUTHORIZED' | 'BUSINESS_UNAUTHORIZED';

export const technicalStandingOptions: readonly { value: Exclude<TechnicalStanding, ''>; label: string }[] = [
  { value: 'TECHNICALLY_AVAILABLE', label: '技术上能连通' },
  { value: 'TECHNICALLY_UNAVAILABLE', label: '技术上还连不通' },
];

export const businessStandingOptions: readonly { value: Exclude<BusinessStanding, ''>; label: string }[] = [
  { value: 'BUSINESS_AUTHORIZED', label: '持有人已给业务授权' },
  { value: 'BUSINESS_UNAUTHORIZED', label: '持有人还没给业务授权' },
];

export interface ChannelAccountUseDraft {
  authorizationId: string;
  /** 更新序号的文本。表单上不摆这一格，送出前由表单按册上最新一笔顶进去。 */
  revision: string;
  account: string;
  grantor: string;
  grantee: string;
  channel: string;
  scope: string;
  technicalStanding: TechnicalStanding;
  businessStanding: BusinessStanding;
  /** 三个时刻都是本地墙钟（带 T）；结束时间空串即没有约定截止。 */
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  publishedAt: string;
}

export function emptyChannelAccountUseDraft(): ChannelAccountUseDraft {
  return {
    authorizationId: '',
    revision: '',
    account: '',
    grantor: '',
    grantee: '',
    channel: '',
    scope: '',
    technicalStanding: '',
    businessStanding: '',
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    publishedAt: '',
  };
}

/** 这笔授权下一笔该用的更新序号：册上最新一笔加一；册上没有就是 1。 */
export function nextAuthorizationRevisionOf(uses: readonly ChannelAccountUseRecord[], authorizationId: string): number {
  const id = authorizationId.trim();
  return uses.filter((row) => row.authorizationId === id).reduce((highest, row) => Math.max(highest, row.revision), 0) + 1;
}

export interface ChannelAccountUseGap {
  path: keyof ChannelAccountUseDraft;
  text: string;
}

function required(draft: ChannelAccountUseDraft, path: keyof ChannelAccountUseDraft, text: string, gaps: ChannelAccountUseGap[]) {
  if (String(draft[path]).trim() === '') gaps.push({ path, text });
}

/** 点登记才报的问题，按页面从上到下。各引用在不在册、渠道产品在不在用由服务端判。 */
export function channelAccountUseGaps(draft: ChannelAccountUseDraft, timeZone: string): ChannelAccountUseGap[] {
  const gaps: ChannelAccountUseGap[] = [];
  required(draft, 'channel', '选一个渠道产品。', gaps);
  required(draft, 'account', '账号不能留空。', gaps);
  required(draft, 'grantor', '选账号持有人。', gaps);
  required(draft, 'grantee', '选被授权人。', gaps);
  required(draft, 'scope', '选业务范围。', gaps);
  required(draft, 'technicalStanding', '说明技术上能不能连通。', gaps);
  required(draft, 'businessStanding', '说明持有人给没给业务授权。', gaps);
  required(draft, 'authorizationId', '授权编号不能留空。', gaps);
  if (!/^[1-9]\d*$/.test(draft.revision.trim())) gaps.push({ path: 'revision', text: '更新序号要填 1 起的整数。' });
  const startsAt = wallTimeToRfc3339(draft.effectiveStartsAt, timeZone);
  if (startsAt === null) gaps.push({ path: 'effectiveStartsAt', text: '开始时间要填，格式是 yyyy-mm-dd hh:mm:ss。' });
  if (draft.effectiveEndsAt !== '') {
    const endsAt = wallTimeToRfc3339(draft.effectiveEndsAt, timeZone);
    if (endsAt === null) gaps.push({ path: 'effectiveEndsAt', text: '结束时间的格式是 yyyy-mm-dd hh:mm:ss；没有约定截止就留空。' });
    else if (startsAt !== null && Date.parse(endsAt) <= Date.parse(startsAt)) gaps.push({ path: 'effectiveEndsAt', text: '结束时间要晚于开始时间。' });
  }
  if (wallTimeToRfc3339(draft.publishedAt, timeZone) === null) {
    gaps.push({ path: 'publishedAt', text: '授权发出的时间要填，格式是 yyyy-mm-dd hh:mm:ss。' });
  }
  return gaps;
}

export interface ChannelAccountUseSnapshot {
  authorizationId: string;
  revision: number;
  account: string;
  grantor: string;
  grantee: string;
  channel: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  technicalStanding: Exclude<TechnicalStanding, ''>;
  businessStanding: Exclude<BusinessStanding, ''>;
  publishedAt: string;
}

/** 组出要送的那一笔；还有没填好的格就答 null。 */
export function channelAccountUsePayload(draft: ChannelAccountUseDraft, timeZone: string): ChannelAccountUseSnapshot | null {
  if (channelAccountUseGaps(draft, timeZone).length > 0) return null;
  const startsAt = wallTimeToRfc3339(draft.effectiveStartsAt, timeZone);
  const publishedAt = wallTimeToRfc3339(draft.publishedAt, timeZone);
  if (startsAt === null || publishedAt === null || draft.technicalStanding === '' || draft.businessStanding === '') return null;
  const endsAt = draft.effectiveEndsAt === '' ? null : wallTimeToRfc3339(draft.effectiveEndsAt, timeZone);
  return {
    authorizationId: draft.authorizationId.trim(),
    revision: Number(draft.revision.trim()),
    account: draft.account.trim(),
    grantor: draft.grantor.trim(),
    grantee: draft.grantee.trim(),
    channel: draft.channel.trim(),
    scope: draft.scope.trim(),
    effectiveStartsAt: startsAt,
    ...(endsAt ? { effectiveEndsAt: endsAt } : {}),
    technicalStanding: draft.technicalStanding,
    businessStanding: draft.businessStanding,
    publishedAt,
  };
}

/** 表单里有没有还没登记的输入：离开前要不要问一句。更新序号是算出来的建议，光有它不算。 */
export function channelAccountUseDirty(draft: ChannelAccountUseDraft): boolean {
  return Object.entries(draft).some(([key, value]) => key !== 'revision' && value.trim() !== '');
}

export interface RevocationDraft {
  basis: string;
  /** 本地墙钟（带 T）。 */
  revokedAt: string;
}

export interface RevocationSnapshot {
  authorizationId: string;
  basis: string;
  revokedAt: string;
}

/** 撤销那一格的问题；没有问题答 null。撤销不带正文，正文由服务端从册上最新一笔取回。 */
export function revocationProblem(draft: RevocationDraft, timeZone: string): string | null {
  if (draft.basis.trim() === '') return '撤销依据不能留空，填持有人收回授权的那份单据编号。';
  if (wallTimeToRfc3339(draft.revokedAt, timeZone) === null) return '撤销时间要填，格式是 yyyy-mm-dd hh:mm:ss。';
  return null;
}

export function revocationPayload(authorizationId: string, draft: RevocationDraft, timeZone: string): RevocationSnapshot | null {
  const revokedAt = wallTimeToRfc3339(draft.revokedAt, timeZone);
  if (revocationProblem(draft, timeZone) !== null || revokedAt === null) return null;
  return { authorizationId, basis: draft.basis.trim(), revokedAt };
}
