// 报价发出页把「开着哪一条」与状态筛选放在地址里（`#/quotation-sends?quotation=…&status=…`）：刷新、换标签回来与别处的链接
// 都落在同一处。零依赖，node:test 直接跑。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

const QUOTATION_PARAM = 'quotation';
const STATUS_PARAM = 'status';

export function quotationOf(hash: string): string | null {
  return hashQueryValue(hash, QUOTATION_PARAM) || null;
}

export function quotationHash(hash: string, quotationId: string | null): string {
  return hashWithQueryValue(hash, QUOTATION_PARAM, quotationId ?? '');
}

export function quotationStatusOf(hash: string): string {
  return hashQueryValue(hash, STATUS_PARAM);
}

export function quotationStatusHash(hash: string, status: string): string {
  return hashWithQueryValue(hash, STATUS_PARAM, status);
}
