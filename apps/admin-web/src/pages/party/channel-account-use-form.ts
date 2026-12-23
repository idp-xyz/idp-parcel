// 「登记账号使用授权」「改有效期」「撤销」三张表单的纯逻辑（node:test 直接测）。载荷是在线口的形状（服务端
// channelAccountUseDocument / channelAccountUseRevocationDocument）；租户不进载荷，取登录身份。
//
// 一笔授权说：提供账号的一方（grantor）允许我们的一家公司（grantee）在一片业务、一段期间里，在某个渠道产品上用这个账号。账号
// 多半就是渠道服务方开给我们的，所以缺省认它；客户自带、关联公司名下的账号另选。用账号的只能是我们自己的公司主体：择优时拿它
// 比的是这一票责任法人所钉的往来单位。
//
// 对方同意没有要人亲口答：没同意的服务端不登。账号连不连得通不在这里问——那是渠道端点与真实调用的事。
// 一笔授权登了之后只能改有效期与撤销；换账号、换渠道、换一方或换业务范围，是另一笔授权。

import { wallTimeOf, wallTimeToRfc3339 } from '../moment';
import type { ChannelAccountUseRecord, GroupLegalEntityListResponseBody } from './api';
import { accountUseInForce } from './channel-readiness';
import { identityStatusLabels, labelOf } from './presentation';
import type { PickerOption } from './PublicationFormFields';

/** 账号由谁提供：渠道服务方自己开的，还是别的单位名下的。 */
export type AccountHolder = 'provider' | 'other';

export interface ChannelAccountUseDraft {
  channel: string;
  account: string;
  holder: AccountHolder;
  /** holder 是 other 时选的那家单位。 */
  otherHolder: string;
  grantee: string;
  scope: string;
  /** 对方已经同意我们用这个账号。 */
  agreed: boolean;
  /** 三个时刻都是本地墙钟（带 T）；结束时间空串即没有约定截止。 */
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  publishedAt: string;
}

export function emptyChannelAccountUseDraft(): ChannelAccountUseDraft {
  return {
    channel: '',
    account: '',
    holder: 'provider',
    otherHolder: '',
    grantee: '',
    scope: '',
    agreed: false,
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    publishedAt: '',
  };
}

/** 换到服务方是 `provider` 的渠道以后，账号由谁提供：点名的单位正是这家服务方，就是它开给我们的；换到别家的渠道又成了借来的。 */
export const holderOn = (draft: Pick<ChannelAccountUseDraft, 'holder' | 'otherHolder'>, provider: string): AccountHolder => (draft.otherHolder ? (draft.otherHolder === provider ? 'provider' : 'other') : draft.holder);

/** 我们自己的公司主体作候选，值是它所钉的往来单位：授权记的是往来单位。 */
export function ourCompanyOptions(body: Pick<GroupLegalEntityListResponseBody, 'entities'>): PickerOption[] {
  return body.entities.map((entity) => {
    const name = entity.partyNameKnown && entity.partyName ? entity.partyName : entity.legalEntityId;
    const status = entity.status === 'EFFECTIVE' ? '' : ` · ${labelOf(identityStatusLabels, entity.status)}`;
    return { value: entity.partyId, label: `${name} · ${entity.legalEntityId}${status}` };
  });
}

/** 新一笔授权的编号：带着渠道产品编号往下数。 */
export function newAuthorizationId(channel: string, uses: readonly Pick<ChannelAccountUseRecord, 'authorizationId'>[]): string {
  const taken = new Set(uses.map((use) => use.authorizationId));
  let n = 1;
  const at = (index: number) => `CAU-${channel.trim()}-${String(index).padStart(2, '0')}`;
  while (taken.has(at(n))) n += 1;
  return at(n);
}

export interface ChannelAccountUseGap {
  path: 'channel' | 'account' | 'otherHolder' | 'grantee' | 'scope' | 'agreed' | 'effectiveStartsAt' | 'effectiveEndsAt' | 'publishedAt';
  text: string;
}

type PeriodDraft = Pick<ChannelAccountUseDraft, 'agreed' | 'effectiveStartsAt' | 'effectiveEndsAt' | 'publishedAt'>;

function periodGaps(draft: PeriodDraft, timeZone: string): ChannelAccountUseGap[] {
  const gaps: ChannelAccountUseGap[] = [];
  const startsAt = wallTimeToRfc3339(draft.effectiveStartsAt, timeZone);
  if (startsAt === null) gaps.push({ path: 'effectiveStartsAt', text: '写从哪天起' });
  if (draft.effectiveEndsAt !== '') {
    const endsAt = wallTimeToRfc3339(draft.effectiveEndsAt, timeZone);
    if (endsAt === null) gaps.push({ path: 'effectiveEndsAt', text: '日期没填全；没有约定截止就空着' });
    else if (startsAt !== null && Date.parse(endsAt) <= Date.parse(startsAt)) gaps.push({ path: 'effectiveEndsAt', text: '最后一天要在开始那天以后' });
  }
  if (wallTimeToRfc3339(draft.publishedAt, timeZone) === null) gaps.push({ path: 'publishedAt', text: '写对方哪天同意的' });
  if (!draft.agreed) gaps.push({ path: 'agreed', text: '对方同意了才能登；还没同意就先不登' });
  return gaps;
}

/** 点登记才报的问题，按页面从上到下。各引用在不在册、渠道产品在不在用由服务端判。 */
export function channelAccountUseGaps(draft: ChannelAccountUseDraft, timeZone: string): ChannelAccountUseGap[] {
  const gaps: ChannelAccountUseGap[] = [];
  if (draft.channel.trim() === '') gaps.push({ path: 'channel', text: '选一个渠道' });
  if (draft.account.trim() === '') gaps.push({ path: 'account', text: '写下单用的账号' });
  if (draft.holder === 'other' && draft.otherHolder.trim() === '') gaps.push({ path: 'otherHolder', text: '选提供这个账号的单位' });
  if (draft.grantee.trim() === '') gaps.push({ path: 'grantee', text: '选我们哪家公司用它' });
  // 服务端不收「自己授权给自己」：自家公司名下的账号本来就能用。
  else if (draft.holder === 'other' && draft.otherHolder.trim() === draft.grantee.trim()) gaps.push({ path: 'grantee', text: '账号就是这家公司自己的，不用登授权' });
  if (draft.scope.trim() === '') gaps.push({ path: 'scope', text: '选业务范围' });
  return [...gaps, ...periodGaps(draft, timeZone)];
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
  businessStanding: 'BUSINESS_AUTHORIZED';
  publishedAt: string;
}

function periodOf(draft: PeriodDraft, timeZone: string): Pick<ChannelAccountUseSnapshot, 'effectiveStartsAt' | 'effectiveEndsAt' | 'businessStanding' | 'publishedAt'> | null {
  const startsAt = wallTimeToRfc3339(draft.effectiveStartsAt, timeZone);
  const publishedAt = wallTimeToRfc3339(draft.publishedAt, timeZone);
  if (periodGaps(draft, timeZone).length > 0 || startsAt === null || publishedAt === null) return null;
  const endsAt = draft.effectiveEndsAt === '' ? null : wallTimeToRfc3339(draft.effectiveEndsAt, timeZone);
  return { effectiveStartsAt: startsAt, ...(endsAt ? { effectiveEndsAt: endsAt } : {}), businessStanding: 'BUSINESS_AUTHORIZED', publishedAt };
}

/** 组出新登的那一笔；`provider` 是所选渠道产品的服务方。还有没填好的格、或服务方读不出，就答 null。 */
export function channelAccountUsePayload(
  draft: ChannelAccountUseDraft,
  known: { provider: string; authorizationId: string },
  timeZone: string,
): ChannelAccountUseSnapshot | null {
  const period = periodOf(draft, timeZone);
  const grantor = (draft.holder === 'provider' ? known.provider : draft.otherHolder).trim();
  if (period === null || grantor === '' || channelAccountUseGaps(draft, timeZone).length > 0) return null;
  return {
    authorizationId: known.authorizationId,
    revision: 1,
    account: draft.account.trim(),
    grantor,
    grantee: draft.grantee.trim(),
    channel: draft.channel.trim(),
    scope: draft.scope.trim(),
    ...period,
  };
}

/** 人动过没有：对着打开时的那一份比（从某个渠道点过来时渠道已经选好）。 */
export function channelAccountUseDirty(draft: ChannelAccountUseDraft, opened: ChannelAccountUseDraft = emptyChannelAccountUseDraft()): boolean {
  return (Object.keys(opened) as (keyof ChannelAccountUseDraft)[]).some((key) => String(draft[key]).trim() !== String(opened[key]).trim());
}

/** 这个渠道在同一片业务上已有的有效授权：再登一笔之前给人看一眼，改有效期不必另登。 */
export function liveUsesLike(
  draft: Pick<ChannelAccountUseDraft, 'channel' | 'scope'>,
  uses: readonly ChannelAccountUseRecord[],
  now: Date,
): ChannelAccountUseRecord[] {
  if (draft.channel === '' || draft.scope === '') return [];
  return uses.filter((use) => use.channel === draft.channel && use.scope === draft.scope && accountUseInForce(use, now));
}

/** 改有效期：只带这几格，其余照册上最新一笔原样送回——服务端见别的格变了就不收。 */
export type AmendmentDraft = PeriodDraft;

export function amendmentDraftOf(record: ChannelAccountUseRecord, timeZone: string): AmendmentDraft {
  return {
    agreed: false,
    effectiveStartsAt: wallTimeOf(new Date(record.effectiveStartsAt), timeZone),
    effectiveEndsAt: record.effectiveEndsAt ? wallTimeOf(new Date(record.effectiveEndsAt), timeZone) : '',
    publishedAt: '',
  };
}

export function amendmentProblem(record: ChannelAccountUseRecord, draft: AmendmentDraft, timeZone: string): string | null {
  const opened = amendmentDraftOf(record, timeZone);
  if (draft.effectiveStartsAt === opened.effectiveStartsAt && draft.effectiveEndsAt === opened.effectiveEndsAt) return '有效期还没有改。';
  return periodGaps(draft, timeZone)[0]?.text ?? null;
}

export function amendmentPayload(record: ChannelAccountUseRecord, draft: AmendmentDraft, timeZone: string): ChannelAccountUseSnapshot | null {
  const period = periodOf(draft, timeZone);
  if (period === null || amendmentProblem(record, draft, timeZone) !== null) return null;
  return {
    authorizationId: record.authorizationId,
    revision: record.revision + 1,
    account: record.account,
    grantor: record.grantor,
    grantee: record.grantee,
    channel: record.channel,
    scope: record.scope,
    ...period,
  };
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
export function revocationProblem(record: Pick<ChannelAccountUseRecord, 'publishedAt'>, draft: RevocationDraft, timeZone: string): string | null {
  if (draft.basis.trim() === '') return '写明凭什么撤销。';
  const revokedAt = wallTimeToRfc3339(draft.revokedAt, timeZone);
  if (revokedAt === null) return '选好从哪天起收回。';
  if (Date.parse(revokedAt) < Date.parse(record.publishedAt)) return '不能早于对方给出这笔授权的那天。';
  return null;
}

export function revocationPayload(
  record: Pick<ChannelAccountUseRecord, 'authorizationId' | 'publishedAt'>,
  draft: RevocationDraft,
  timeZone: string,
): RevocationSnapshot | null {
  const revokedAt = wallTimeToRfc3339(draft.revokedAt, timeZone);
  if (revocationProblem(record, draft, timeZone) !== null || revokedAt === null) return null;
  return { authorizationId: record.authorizationId, basis: draft.basis.trim(), revokedAt };
}
