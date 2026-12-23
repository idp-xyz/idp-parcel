import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

const page = '#/pricing-estimate';
const cardParam = 'card';

/** 带着几版价卡去试算，每版写成 `编号@版本`。 */
export const estimateHash = (cards: readonly string[]) => hashWithQueryValue(page, cardParam, cards.join(','));
export function estimateCardsOf(hash: string): string[] {
  return (hashQueryValue(hash, cardParam) ?? '').split(',').filter((card) => card.lastIndexOf('@') > 0);
}
/** 认下以后地址恢复成平时的样子，刷新或切回来不会再加一遍。 */
export const estimatePlainHash = (hash: string) => hashWithQueryValue(hash, cardParam, '');
