import { hashWithQueryValue } from '../../templates/address-query';

// 结算参数页在地址上认的签，连同去「待处理」签的地址。单独一个文件：工作台的队列登记表要这个地址，而它在入口块里，
// 不能为了一个地址把结算参数的表单定义一起引进去。

/** 结算参数页把签放进地址查询串的键。 */
export const SETTLEMENT_PARAMETERS_TAB_PARAM = 'tab';
/** 待处理签的签名。 */
export const STALLS_TAB = 'stalls';

/** 去结算参数页待处理签的地址。 */
export const settlementStallsHash = hashWithQueryValue('#/settlement-parameters', SETTLEMENT_PARAMETERS_TAB_PARAM, STALLS_TAB);
