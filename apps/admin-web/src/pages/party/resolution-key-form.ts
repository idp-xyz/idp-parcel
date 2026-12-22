// 「登记接单依据」表单与「接单依据」签的纯逻辑（node:test 直接测）。载荷是在线口的形状（服务端 resolutionKeyDocument）；租户与
// 登记人不进载荷，取登录身份。接单依据在领域里叫「解析键」，代码里的名字沿用它。
//
// 一份接单依据说：这个账户接单时按哪个范围、哪个公司主体、要哪几种商业依据去找。改就是在最新一版上登新的一版，说从什么时候
// 提交的委托起用；已经接下的委托仍按接单当时那一版。商业价格政策不在候选里：它要键带价格方向，这个登记面不承载，服务端也拒。

import { formatInstant, wallTimeToRfc3339 } from '../moment';
import type { ResolutionKeyRecord, ResolutionKeyVersionRecord } from './api';
import { labelOf } from './presentation';
import type { CommercialObjectKindName } from './publication-draft-api';
import { publicationKindLabels } from './publication-summary';
import type { HistoryEntry } from './version-history';

export type RequiredBase = Exclude<CommercialObjectKindName, 'PRICE_RULE'>;

const requiredBaseOrder: readonly RequiredBase[] = [
  'SERVICE_PRODUCT',
  'CUSTOMER_CONTRACT',
  'ACCEPTANCE_RULE_PACKAGE',
  'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
  'SETTLEMENT_POLICY',
  'CREDIT_POLICY',
  'AUTHORIZATION_RULE',
  'CUSTOMER_SERVICE_RULE',
  'SUPPLIER_AGREEMENT',
];

export const requiredBaseOptions: readonly { value: RequiredBase; label: string }[] = requiredBaseOrder.map((value) => ({
  value,
  label: publicationKindLabels[value],
}));

export interface ResolutionKeyDraft {
  customerAccountId: string;
  /** 在哪一版上改；0 是给这个账户登第一版。 */
  baseVersion: number;
  scope: string;
  legalEntity: string;
  requiredBases: RequiredBase[];
  counterparty: string;
  chargeScope: string;
  currency: string;
  creditLevel: string;
  creditChargeType: string;
  /** 新的一版从现在起用，还是从指定的时刻起用。第一版从来都作数，没有这一问。 */
  starts: 'now' | 'at';
  /** 指定的起用时刻，本地墙钟（带 T）。 */
  startsAt: string;
}

export function emptyResolutionKeyDraft(): ResolutionKeyDraft {
  return {
    customerAccountId: '',
    baseVersion: 0,
    scope: '',
    legalEntity: '',
    requiredBases: [],
    counterparty: '',
    chargeScope: '',
    currency: '',
    creditLevel: '',
    creditChargeType: '',
    starts: 'now',
    startsAt: '',
  };
}

/** 这个账户最新的一版；还没登过答 null。 */
export function latestResolutionKey(record: ResolutionKeyRecord | undefined): ResolutionKeyVersionRecord | null {
  return (record?.versions ?? []).reduce<ResolutionKeyVersionRecord | null>(
    (latest, version) => (latest === null || version.version > latest.version ? version : latest),
    null,
  );
}

/** 此刻提交的委托用的那一版。 */
export function currentResolutionKey(record: ResolutionKeyRecord): ResolutionKeyVersionRecord | null {
  return record.versions.find((version) => version.version === record.currentVersion) ?? null;
}

/** 在最新一版上改：各格照抄，起用时刻不抄——那是新的一版自己的事。 */
export function resolutionKeyDraftOf(record: ResolutionKeyRecord): ResolutionKeyDraft {
  const draft = { ...emptyResolutionKeyDraft(), customerAccountId: record.customerAccountId };
  const latest = latestResolutionKey(record);
  if (latest === null) return draft;
  return {
    ...draft,
    baseVersion: latest.version,
    scope: latest.scope,
    legalEntity: latest.legalEntity,
    requiredBases: requiredBaseOrder.filter((base) => latest.requiredBases.includes(base)),
    counterparty: latest.settlement?.counterparty ?? '',
    chargeScope: latest.settlement?.chargeScope ?? '',
    currency: latest.settlement?.currency ?? '',
    creditLevel: latest.credit?.level ?? '',
    creditChargeType: latest.credit?.chargeType ?? '',
  };
}

/**
 * 换了客户账户之后的草稿。新选的账户登过就换成它最新一版的内容；没登过时，自己填的内容留着（给几个账户登一样的常见），从别的
 * 账户带出来的不留。
 */
export function resolutionKeyDraftForAccount(
  draft: ResolutionKeyDraft,
  customerAccountId: string,
  records: readonly ResolutionKeyRecord[],
): ResolutionKeyDraft {
  const record = records.find((candidate) => candidate.customerAccountId === customerAccountId);
  if (record) return resolutionKeyDraftOf(record);
  return { ...(draft.baseVersion > 0 ? emptyResolutionKeyDraft() : draft), customerAccountId };
}

/** 勾选或取消一种依据，结果按候选的次序排，与载荷、列表里的次序一致。 */
export function withRequiredBase(draft: ResolutionKeyDraft, base: RequiredBase, checked: boolean): ResolutionKeyDraft {
  const chosen = new Set(draft.requiredBases);
  if (checked) chosen.add(base);
  else chosen.delete(base);
  return { ...draft, requiredBases: requiredBaseOrder.filter((candidate) => chosen.has(candidate)) };
}

export interface ResolutionKeyGap {
  path: keyof ResolutionKeyDraft;
  text: string;
}

/** 点保存才报的问题，按页面从上到下。各引用在不在册、这几种依据有没有唯一适用的一版，由接单时去找才知道。 */
export function resolutionKeyGaps(draft: ResolutionKeyDraft, timeZone: string): ResolutionKeyGap[] {
  const gaps: ResolutionKeyGap[] = [];
  const blank = (path: keyof ResolutionKeyDraft, text: string) => {
    if (String(draft[path]).trim() === '') gaps.push({ path, text });
  };
  blank('customerAccountId', '选一个客户账户。');
  blank('legalEntity', '选公司主体。');
  blank('scope', '选商业范围。');
  if (draft.requiredBases.length === 0) gaps.push({ path: 'requiredBases', text: '至少勾一种依据。' });
  if (draft.requiredBases.includes('SETTLEMENT_POLICY')) {
    if (!draft.requiredBases.includes('CUSTOMER_CONTRACT')) {
      gaps.push({ path: 'requiredBases', text: '勾了结算政策就要一并勾客户合同：结算政策是按找到的那一版合同选的。' });
    }
    blank('counterparty', '选和谁结算。');
    blank('chargeScope', '费用范围不能留空。');
    blank('currency', '选币种。');
  }
  if (draft.requiredBases.includes('CREDIT_POLICY')) {
    blank('creditLevel', '授权等级不能留空。');
    blank('creditChargeType', '费用类型不能留空。');
  }
  if (draft.baseVersion > 0 && draft.starts === 'at' && wallTimeToRfc3339(draft.startsAt, timeZone) === null) {
    gaps.push({ path: 'startsAt', text: '起用时间要填，格式是 yyyy-mm-dd hh:mm:ss。' });
  }
  return gaps;
}

export interface ResolutionKeyPayload {
  customerAccountId: string;
  scope: string;
  legalEntity: string;
  requiredBases: RequiredBase[];
  settlement?: { counterparty: string; chargeScope: string; currency: string };
  credit?: { level: string; chargeType: string };
  baseVersion?: number;
  effectiveFrom?: string;
}

/**
 * 组出要送的那一份；还有没填好的格就答 null。没勾结算政策或信用政策时，那一节填过的格也不送。「从现在起」不送时刻，由服务端取
 * 落库那一刻——浏览器的钟不准，送过去可能落在已经提交的委托前面。
 */
export function resolutionKeyPayload(draft: ResolutionKeyDraft, timeZone: string): ResolutionKeyPayload | null {
  if (resolutionKeyGaps(draft, timeZone).length > 0) return null;
  const effectiveFrom = draft.starts === 'at' ? wallTimeToRfc3339(draft.startsAt, timeZone) : null;
  return {
    customerAccountId: draft.customerAccountId.trim(),
    scope: draft.scope.trim(),
    legalEntity: draft.legalEntity.trim(),
    requiredBases: draft.requiredBases,
    ...(draft.requiredBases.includes('SETTLEMENT_POLICY')
      ? {
          settlement: {
            counterparty: draft.counterparty.trim(),
            chargeScope: draft.chargeScope.trim(),
            currency: draft.currency.trim(),
          },
        }
      : {}),
    ...(draft.requiredBases.includes('CREDIT_POLICY')
      ? { credit: { level: draft.creditLevel.trim(), chargeType: draft.creditChargeType.trim() } }
      : {}),
    ...(draft.baseVersion > 0 ? { baseVersion: draft.baseVersion, ...(effectiveFrom === null ? {} : { effectiveFrom }) } : {}),
  };
}

/** 表单里有没有还没保存的输入：离开前要不要问一句。从已登的一版带出来、或打开时就填好的（`opened`），一格没改的不算。 */
export function resolutionKeyDirty(draft: ResolutionKeyDraft, records: readonly ResolutionKeyRecord[] = [], opened = emptyResolutionKeyDraft()): boolean {
  const record = draft.baseVersion > 0 ? records.find((candidate) => candidate.customerAccountId === draft.customerAccountId) : undefined;
  const untouched = record ? resolutionKeyDraftOf(record) : opened;
  return JSON.stringify({ ...draft, baseVersion: 0 }) !== JSON.stringify({ ...untouched, baseVersion: 0 });
}

/** 「接单依据」签上依据那一格：按登记的次序逐种中文名。 */
export function requiredBasesText(bases: readonly string[]): string {
  return bases.map((base) => labelOf(publicationKindLabels, base)).join('、');
}

/** 信用那一格：没登信用节就是不看信用，不是缺数据。 */
export function resolutionKeyCreditText(key: ResolutionKeyVersionRecord): string {
  if (!key.credit) return '不看信用政策';
  return `${key.credit.level} · ${key.credit.chargeType}`;
}

// 各版的起用时刻，第一版没有，按最早算。
function startOf(version: ResolutionKeyVersionRecord): number {
  return version.effectiveFrom === undefined ? Number.NEGATIVE_INFINITY : Date.parse(version.effectiveFrom);
}

/**
 * 一版管哪一段时间提交的委托。同一时刻有几版都起用了，取版本号最大的，所以一版管到它后面任何一版起用为止；后面的一版起用得
 * 不比它晚，它就一段时间也没管过。
 */
export function resolutionKeyPeriodText(record: ResolutionKeyRecord, version: ResolutionKeyVersionRecord): string {
  const later = record.versions.filter((candidate) => candidate.version > version.version);
  const next = later.reduce<ResolutionKeyVersionRecord | null>(
    (earliest, candidate) => (earliest === null || startOf(candidate) < startOf(earliest) ? candidate : earliest),
    null,
  );
  if (next !== null && startOf(next) <= startOf(version)) return `没有用上过，第 ${next.version} 版起用得更早`;
  const from = version.effectiveFrom === undefined ? null : formatInstant(version.effectiveFrom);
  const until = next?.effectiveFrom === undefined ? null : formatInstant(next.effectiveFrom);
  if (from === null) return until === null ? '所有委托' : `${until} 之前提交的委托`;
  return until === null ? `${from} 起提交的委托` : `${from} 到 ${until} 提交的委托`;
}

/** 一版此刻的状态码：在用、还没到起用时间、已经让位给后面的一版。 */
export function resolutionKeyStanding(record: ResolutionKeyRecord, version: ResolutionKeyVersionRecord): string {
  if (version.version === record.currentVersion) return 'EFFECTIVE';
  return version.version > record.currentVersion ? 'REGISTERED' : 'SUPERSEDED';
}

/** 已经登好、还没到起用时间的那些版里最先接手的一版；没有答 null。起用时间相同的取版本号大的。 */
export function pendingResolutionKey(record: ResolutionKeyRecord): ResolutionKeyVersionRecord | null {
  return record.versions
    .filter((version) => version.version > record.currentVersion)
    .reduce<ResolutionKeyVersionRecord | null>(
      (next, version) =>
        next === null || startOf(version) < startOf(next) || (startOf(version) === startOf(next) && version.version > next.version)
          ? version
          : next,
      null,
    );
}

export function resolutionKeyVersionLabel(version: number): string {
  return `第 ${version} 版`;
}

/** 右栏「版本历史」那一列：各版新的在前。 */
export function resolutionKeyHistory(
  record: ResolutionKeyRecord,
  registrationOf: (version: ResolutionKeyVersionRecord) => string,
): HistoryEntry[] {
  return [...record.versions]
    .sort((a, b) => b.version - a.version)
    .map((version) => ({
      version: String(version.version),
      label: resolutionKeyVersionLabel(version.version),
      status: resolutionKeyStanding(record, version),
      interval: resolutionKeyPeriodText(record, version),
      note: registrationOf(version),
    }));
}
