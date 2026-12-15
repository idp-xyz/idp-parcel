// 「设置产品渠道」逐格表单的纯逻辑（node:test 直接测）。载荷与在线口一次一项的形状相同（服务端
// registrationjson.ProductChannelMappingDocument，外加整批的 scope）；租户不进载荷，取登录身份。
//
// 一格不代填：渠道要么逐个写出来，要么明说「暂时没有可走的渠道」——两样都没有是漏填，不读成没有。更新序号是算出来给人
// 看的建议（这条设置册上最新一笔加一），人可以改；对不对由服务端判。

import { wallTimeToRfc3339 } from '../moment';
import type { ProductChannelMappingRecord, ServiceProductRecord } from './api';
import type { PickerOption } from './PublicationFormFields';

export interface ProductChannelMappingDraft {
  /** 选中的产品版本，productKeyOf 拼出的键；没选是空串。 */
  product: string;
  mappingId: string;
  /** 更新序号的文本。表单上不摆这一格，送出前由表单按册上最新一笔顶进去。 */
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

/** 已发布的产品版本排成候选：名称、编号、版本，范围有叫法的显叫法。不按状态筛——还没生效的也列出，由服务端判。 */
export function productOptionsOf(products: readonly ServiceProductRecord[]): PickerOption[] {
  return products.map((row) => ({
    value: productKeyOf({ productId: row.objectId, version: row.version, scope: row.scope }),
    label: `${row.displayName ? `${row.displayName} · ` : ''}${row.objectId} · ${row.version}（${row.scopeName ?? row.scope}）`,
  }));
}

/** 这个产品版本在册上已有的设置（各取最新一笔），给人看「要改就填同一个编号」。 */
export function mappingsOfProduct(mappings: readonly ProductChannelMappingRecord[], product: MappingProduct | null): ProductChannelMappingRecord[] {
  if (product === null) return [];
  return mappings.filter((row) => row.productObjectId === product.productId && row.productVersionLabel === product.version);
}

/** 这个设置编号下一笔该用的更新序号：册上最新一笔加一；册上没有这个编号就是 1。 */
export function nextRevisionOf(mappings: readonly ProductChannelMappingRecord[], mappingId: string): number {
  const id = mappingId.trim();
  const latest = mappings.filter((row) => row.mappingId === id).reduce((highest, row) => Math.max(highest, row.revision), 0);
  return latest + 1;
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
  path: 'product' | 'channels' | 'mappingId' | 'revision' | 'basis' | 'effectiveStartsAt' | 'effectiveEndsAt';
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
  if (draft.mappingId.trim() === '') gaps.push({ path: 'mappingId', text: '设置编号不能留空。' });
  if (!/^[1-9]\d*$/.test(draft.revision.trim())) gaps.push({ path: 'revision', text: '更新序号要填 1 起的整数。' });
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

/** 表单里有没有还没登记的输入：离开前要不要问一句。 */
export function productChannelMappingDirty(draft: ProductChannelMappingDraft): boolean {
  return (
    draft.product !== '' ||
    draft.mappingId.trim() !== '' ||
    draft.basis.trim() !== '' ||
    draft.noChannels ||
    declaredChannels(draft).length > 0 ||
    draft.effectiveStartsAt !== '' ||
    draft.effectiveEndsAt !== ''
  );
}
