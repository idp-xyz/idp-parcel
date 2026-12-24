// 从别的页到「收付款核销」找一笔流水、一张单。
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';

export const fundsHash = (keyword: string) => hashWithQueryValue('#/settlement-application', ADDRESS_KEYWORD_PARAM, keyword);
