import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import type { ShipmentRequestSummary } from '../shipment-request/api';

/** 一票提交了很久还没有受理决定的运单。waitingOn 缺席即没有记下在等谁，受理停了。 */
export interface UndecidedRequestEntry extends ShipmentRequestSummary {
  waitingOn?: string;
  waitingSince: string;
  lastAttemptReason?: string;
  lastAttemptSettlementReason?: string;
  lastAttemptedAt?: string;
}

export interface UndecidedRequestsBody {
  outcome: 'UNDECIDED_REQUESTS_LISTED';
  entries: UndecidedRequestEntry[];
  page: CataloguePage;
}

export type StalledObjectKind = 'NO_NEWS_FROM_CARRIER' | 'DELIVERY_WINDOW_PASSED' | 'DELIVERY_TASK_NOT_FORMED';

/** 一件停在路上的货。since 随停法不同：最后一次动静、窗口结束、第一次答缺。 */
export interface StalledObjectRecord {
  kind: StalledObjectKind;
  object: string;
  segment?: string;
  task?: string;
  place?: string;
  carrier?: string;
  onwardNode?: string;
  since: string;
  missing?: string[];
  lastOutcome?: string;
  lastAttemptAt?: string;
}

export interface StalledObjectsBody {
  outcome: 'STALLED_OBJECTS_LISTED';
  objects: StalledObjectRecord[];
  page: CataloguePage;
}

export function listUndecidedRequests(conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<UndecidedRequestsBody>> {
  return exchangeMasterData<UndecidedRequestsBody>(catalogueRequestPath('/undecided-shipment-requests', conditions, after));
}

export function listStalledObjects(conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<StalledObjectsBody>> {
  return exchangeMasterData<StalledObjectsBody>(catalogueRequestPath('/stalled-transport-objects', conditions, after));
}
