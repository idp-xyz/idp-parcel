// 「设置产品渠道」逐格表单的纯逻辑（node:test 直接测）。载荷与在线口一次一项的形状相同（服务端
// registrationjson.ProductChannelMappingDocument，外加整批的 scope）；租户不进载荷，取登录身份。
//
// 渠道要么逐个写出来，要么明说「暂时没有可走的渠道」——两样都没有是漏填，不读成没有。
//
// 一个产品版本一条设置：选定版本，这一版设过的就把现在的内容带出来接着改，没设过的照上一版带出渠道——那是租户自己先前的取值，
// 发新版本时服务端不会带过来。设置编号与更新序号由系统起、由系统数，人不必知道「接着登」与「另起一条」的差别。

import { wallTimeOf, wallTimeToRfc3339 } from '../moment';
import type { ProductChannelMappingRecord, ServiceProductRecord } from './api';
import { latestMappings, mappingCovers } from './product-channel-coverage';
import type { PickerOption } from './PublicationFormFields';
import { versionInUse } from './version-in-use';

export interface ProductChannelMappingDraft {
  /** 选中的产品版本，productKeyOf 拼出的键；没选是空串。 */
  product: string;
  /** 设置编号与更新序号随所选版本定，表单上不摆。 */
  mappingId: string;
  revision: string;
  channels: string[];
  /** 明说这个产品暂时没有可走的渠道。 */
  noChannels: boolean;
  basis: string;
  /** 两个时刻都是本地墙钟（带 T）；结束时间空串即长期有效。 */
  effectiveStartsAt: string;
  effectiveEndsAt: string;
}

export function emptyProductChannelMappingDraft(): ProductChannelMappingDraft {
  return { product: '', mappingId: '', revision: '', channels: [''], noChannels: false, basis: '', effectiveStartsAt: '', effectiveEndsAt: '' };
}

export interface MappingProduct {
  productId: string;
  version: string;
  scope: string;
}

// 产品编号、版本号、范围编号里都不会出现换行，拿它作分隔拼键，拆回时不会切错。
const keySeparator = '\n';

export function productKeyOf(product: MappingProduct): string {
  return [product.productId, product.version, product.scope].join(keySeparator);
}

export function productOfKey(key: string): MappingProduct | null {
  const parts = key.split(keySeparator);
  return parts.length === 3 && parts.every((part) => part !== '') ? { productId: parts[0], version: parts[1], scope: parts[2] } : null;
}

/** 在用的产品版本排成候选（还没生效的也算）：名称、编号、版本，范围有叫法的显叫法。已经让位的旧版不列，给它设渠道没有用处；`keep` 是正在改的那一版，让位了也留着。 */
export function productOptionsOf(products: readonly ServiceProductRecord[], now: Date, keep = ''): PickerOption[] {
  const rows = products.filter((row) => versionInUse(row, now) || productKeyOf({ productId: row.objectId, version: row.version, scope: row.scope }) === keep);
  return rows.map((row) => ({
    value: productKeyOf({ productId: row.objectId, version: row.version, scope: row.scope }),
    label: `${row.displayName ? `${row.displayName} · ` : ''}${row.objectId} · ${row.version}（${row.scopeName ?? row.scope}）`,
  }));
}

/** 这个产品版本在册上已有的设置，各取最新一笔；此刻有效的排在前面，其余后登的在前。 */
export function mappingsOfProduct(
  mappings: readonly ProductChannelMappingRecord[],
  product: Pick<MappingProduct, 'productId' | 'version'> | null,
  now: Date,
): ProductChannelMappingRecord[] {
  if (product === null) return [];
  const live = (row: ProductChannelMappingRecord) => (mappingCovers(row, now.getTime()) ? 1 : 0);
  return latestMappings(mappings)
    .filter((row) => row.productObjectId === product.productId && row.productVersionLabel === product.version)
    .sort((a, b) => live(b) - live(a) || Date.parse(b.registeredAt) - Date.parse(a.registeredAt));
}

/** 同一产品别的版本里最近设过渠道的那一条，给没设过的版本照着起。 */
export function previousMappingOf(
  mappings: readonly ProductChannelMappingRecord[],
  product: Pick<MappingProduct, 'productId' | 'version'>,
): ProductChannelMappingRecord | null {
  const others = latestMappings(mappings).filter(
    (row) => row.productObjectId === product.productId && row.productVersionLabel !== product.version && row.channels.length > 0,
  );
  return others.sort((a, b) => Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt))[0] ?? null;
}

/** 新起一条设置的编号：产品编号带版本，同一版本再起一条时往后数。 */
export function newMappingId(product: Pick<MappingProduct, 'productId' | 'version'>, mappings: readonly ProductChannelMappingRecord[]): string {
  const taken = new Set(mappings.map((row) => row.mappingId));
  const base = `MAP-${product.productId}-${product.version}`;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

/** 草稿从哪里来的：接着改这一版现有的那条（reopened 是那条已经结束、带出时去掉了结束时间）、照上一版带出渠道，还是从空白起。 */
export type MappingOrigin =
  | { kind: 'continued'; record: ProductChannelMappingRecord; reopened: boolean }
  | { kind: 'copied'; from: ProductChannelMappingRecord }
  | { kind: 'blank' };

function channelsWith(channels: readonly string[], extra: string): string[] {
  const next = extra === '' || channels.includes(extra) ? [...channels] : [...channels, extra];
  return next.length > 0 ? next : [''];
}

/** 接着改一条：内容照最新一笔带出，依据留给人填这一次的。`extraChannel` 是从某个渠道产品点过来时要加进去的那一个。 */
export function draftContinuing(record: ProductChannelMappingRecord, product: string, timeZone: string, extraChannel = ''): ProductChannelMappingDraft {
  const channels = channelsWith(record.channels, extraChannel);
  return {
    product,
    mappingId: record.mappingId,
    revision: String(record.revision + 1),
    channels,
    noChannels: declaredChannels({ channels }).length === 0,
    basis: '',
    effectiveStartsAt: wallTimeOf(new Date(record.effectiveStartsAt), timeZone),
    effectiveEndsAt: record.effectiveEndsAt ? wallTimeOf(new Date(record.effectiveEndsAt), timeZone) : '',
  };
}

/** 选定一个产品版本之后表单该是什么样。新起的一条从此刻开始；版本还没生效的，从它生效那一刻开始。 */
export function draftForProduct(
  product: ServiceProductRecord,
  mappings: readonly ProductChannelMappingRecord[],
  now: Date,
  timeZone: string,
  extraChannel = '',
): { draft: ProductChannelMappingDraft; origin: MappingOrigin } {
  const target = { productId: product.objectId, version: product.version, scope: product.scope };
  const key = productKeyOf(target);
  const existing = mappingsOfProduct(mappings, target, now)[0];
  if (existing) {
    // 给一个产品版本设渠道是要它走得通：原来那条已经结束的，照搬那个过去的结束时间存下去还是走不通。
    const reopened = existing.effectiveEndsAt !== undefined && Date.parse(existing.effectiveEndsAt) <= now.getTime();
    const draft = draftContinuing(existing, key, timeZone, extraChannel);
    return { draft: reopened ? { ...draft, effectiveEndsAt: '' } : draft, origin: { kind: 'continued', record: existing, reopened } };
  }
  const previous = previousMappingOf(mappings, target);
  const starts = new Date(Math.max(now.getTime(), Date.parse(product.effectiveStartsAt)));
  return {
    draft: {
      ...emptyProductChannelMappingDraft(),
      product: key,
      mappingId: newMappingId(target, mappings),
      revision: '1',
      channels: channelsWith(previous?.channels ?? [], extraChannel),
      effectiveStartsAt: wallTimeOf(starts, timeZone),
    },
    origin: previous ? { kind: 'copied', from: previous } : { kind: 'blank' },
  };
}

/** 写出来的渠道：去空白、去空行、去重，保持填写的先后。 */
export function declaredChannels(draft: Pick<ProductChannelMappingDraft, 'channels'>): string[] {
  const seen = new Set<string>();
  const channels: string[] = [];
  for (const raw of draft.channels) {
    const channel = raw.trim();
    if (channel === '' || seen.has(channel)) continue;
    seen.add(channel);
    channels.push(channel);
  }
  return channels;
}

export interface MappingGap {
  path: 'product' | 'channels' | 'basis' | 'effectiveStartsAt' | 'effectiveEndsAt';
  text: string;
}

/** 点登记才报的问题，按页面从上到下。 */
export function productChannelMappingGaps(draft: ProductChannelMappingDraft, timeZone: string): MappingGap[] {
  const gaps: MappingGap[] = [];
  if (productOfKey(draft.product) === null) gaps.push({ path: 'product', text: '先选一个服务产品版本。' });
  const channels = declaredChannels(draft);
  if (draft.noChannels && channels.length > 0) {
    gaps.push({ path: 'channels', text: '写了渠道，又勾了「暂时没有可走的渠道」：只留一样。' });
  } else if (!draft.noChannels && channels.length === 0) {
    gaps.push({ path: 'channels', text: '至少写一个渠道；确实没有，就勾「暂时没有可走的渠道」。' });
  }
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

export interface ProductChannelMappingSnapshot {
  scope: string;
  mappings: [
    {
      mappingId: string;
      revision: number;
      productId: string;
      productVersion: string;
      channels: string[];
      basis: string;
      effectiveStartsAt: string;
      effectiveEndsAt?: string;
    },
  ];
}

/** 组出要送的那一项；还有没填好的格就答 null。 */
export function productChannelMappingPayload(draft: ProductChannelMappingDraft, timeZone: string): ProductChannelMappingSnapshot | null {
  if (productChannelMappingGaps(draft, timeZone).length > 0) return null;
  const product = productOfKey(draft.product);
  const startsAt = wallTimeToRfc3339(draft.effectiveStartsAt, timeZone);
  if (product === null || startsAt === null) return null;
  const endsAt = draft.effectiveEndsAt === '' ? null : wallTimeToRfc3339(draft.effectiveEndsAt, timeZone);
  return {
    scope: product.scope,
    mappings: [
      {
        mappingId: draft.mappingId.trim(),
        revision: Number(draft.revision.trim()),
        productId: product.productId,
        productVersion: product.version,
        channels: draft.noChannels ? [] : declaredChannels(draft),
        basis: draft.basis.trim(),
        effectiveStartsAt: startsAt,
        ...(endsAt ? { effectiveEndsAt: endsAt } : {}),
      },
    ],
  };
}

/** 人动过没有：对着选定版本时带出来的那一份比。只选了版本、别的没动，离开不必问。 */
export function productChannelMappingDirty(draft: ProductChannelMappingDraft, opened: ProductChannelMappingDraft): boolean {
  return (
    draft.basis.trim() !== opened.basis.trim() ||
    draft.noChannels !== opened.noChannels ||
    declaredChannels(draft).join('\n') !== declaredChannels(opened).join('\n') ||
    draft.effectiveStartsAt !== opened.effectiveStartsAt ||
    draft.effectiveEndsAt !== opened.effectiveEndsAt
  );
}
