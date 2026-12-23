import type { ApiResult } from '../catalogue-api';
import { readWholeRegister } from '../party/whole-register';
import { listNetworkCatalog, networkCatalogConditions, type NetworkCatalogFamily, type NetworkVersionRecord } from './api';

/** 一个对象登过的全部各版。日历按适用对象认，其余按编码。 */
export const every = ({ family, subject }: { family: NetworkCatalogFamily; subject: { code: string; targetKind?: string } }): Promise<ApiResult<NetworkVersionRecord[]>> => {
  const filters: Record<string, string[]> = family === 'service-calendar' ? { targetKind: [subject.targetKind ?? ''], targetCode: [subject.code] } : { code: [subject.code] };
  return readWholeRegister((after) => listNetworkCatalog(networkCatalogConditions(family, { filters, pageSize: 200 }), after), (body) => body.versions);
};
