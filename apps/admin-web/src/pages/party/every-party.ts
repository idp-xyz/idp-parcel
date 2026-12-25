import type { ApiResult } from '../catalogue-api';
import { everyPage } from '../customs/every-page';
import { listBusinessParties, type BusinessPartyRecord } from './api';

/** 往来单位册从头读到末页。按编号认名称、按名称找编号的地方都要整本：读口一页最多二百家，只读头一页，后面的就认不出、搜不到。 */
export const everyParty = (): Promise<ApiResult<BusinessPartyRecord[]>> => everyPage((after) => listBusinessParties({ pageSize: 200 }, after), (body) => body.parties);
