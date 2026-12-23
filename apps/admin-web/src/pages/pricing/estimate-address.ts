import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import type { EstimateDraft } from './estimate-form';

const page = '#/pricing-estimate';
const cardParam = 'card';
const parcelParam = 'parcel';

const parcelKeys = ['basisAt', 'weightValue', 'weightUnit', 'length', 'width', 'height', 'lengthUnit', 'zone', 'origin', 'destination', 'settlementCurrency', 'addressNature'] as const;
/** 带着去试算的一件包裹；`basisAt` 是时刻，不是墙钟。 */
export type EstimateParcel = Partial<Pick<EstimateDraft, (typeof parcelKeys)[number]>>;

/** 带着几版价卡去试算，每版写成 `编号@版本`；也可以把包裹一起带去。 */
export function estimateHash(cards: readonly string[], parcel?: EstimateParcel): string {
  const hash = hashWithQueryValue(page, cardParam, cards.join(','));
  return parcel ? hashWithQueryValue(hash, parcelParam, JSON.stringify(parcel)) : hash;
}
export function estimateCardsOf(hash: string): string[] {
  return (hashQueryValue(hash, cardParam) ?? '').split(',').filter((card) => card.lastIndexOf('@') > 0);
}
/** 地址带来的包裹；没带、认不出是 null。 */
export function estimateParcelOf(hash: string): EstimateParcel | null {
  try {
    const got = JSON.parse(hashQueryValue(hash, parcelParam) || 'null') as Record<string, unknown> | null;
    if (!got || typeof got !== 'object') return null;
    return Object.fromEntries(parcelKeys.flatMap((key) => (typeof got[key] === 'string' ? [[key, got[key]]] : [])));
  } catch {
    return null;
  }
}
/** 认下以后地址恢复成平时的样子，刷新或切回来不会再加一遍。 */
export const estimatePlainHash = (hash: string) => hashWithQueryValue(hashWithQueryValue(hash, cardParam, ''), parcelParam, '');
