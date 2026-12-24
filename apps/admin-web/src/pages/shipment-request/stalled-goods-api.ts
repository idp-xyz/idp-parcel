import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import { everyPage } from '../customs/every-page';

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

export function listStalledObjects(conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<StalledObjectsBody>> {
  return exchangeMasterData<StalledObjectsBody>(catalogueRequestPath('/stalled-transport-objects', conditions, after));
}

/** 这几件以内逐件问，再多就把整册读回来认：这本册按包裹问，一票几百件逐件问要发几百次。 */
const askedOneByOne = 5;

/** 这几件里停在路上的。 */
export async function findStalledObjectsOf(parcels: readonly string[]): Promise<ApiResult<StalledObjectRecord[]>> {
  if (parcels.length > askedOneByOne) {
    const own = new Set(parcels);
    return everyPage((after) => listStalledObjects({ pageSize: 200 }, after), (body) => body.objects.filter((row) => own.has(row.object)));
  }
  const rows: StalledObjectRecord[] = [];
  for (const answer of await Promise.all(parcels.map((parcel) => everyPage((after) => listStalledObjects({ q: parcel }, after), (body) => body.objects.filter((row) => row.object === parcel))))) {
    if (answer.kind !== 'outcome') return answer;
    rows.push(...answer.body);
  }
  return { kind: 'outcome', status: 200, body: rows };
}
