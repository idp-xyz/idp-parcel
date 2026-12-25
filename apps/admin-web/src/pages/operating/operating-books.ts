import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions } from '../catalogue-query';
import { listSettlementOperatingResults, registryConditions, type CostAllocationListResponseBody, type CostAllocationRecord, type OperatingParcelRecord, type OperatingResultListResponseBody } from '../settlement/api';

// 经营核算页取数：两本册各翻一页，点了名的一件货、一次分摊。

/** 一件货的毛利，连同这户采用的各口径：哪一口采用了却还一点数都没有，看得出来。 */
export type ParcelInHand = OperatingParcelRecord & { adopted: readonly string[] };
export type ParcelsBody = Omit<OperatingResultListResponseBody, 'parcels'> & { parcels: ParcelInHand[] };
/** 后台还是旧的那一版时答复里没有按货列的那一份：当作没有读到，不说成一件都没有。 */
export async function loadParcels(conditions: CatalogueConditions, after: string | null = null): Promise<ApiResult<ParcelsBody>> {
  const answer = await listSettlementOperatingResults(registryConditions('operating-result', conditions), after);
  if (answer.kind !== 'outcome') return answer;
  const { parcels, bases = [] } = answer.body;
  if (Array.isArray(parcels)) return { ...answer, body: { ...answer.body, parcels: parcels.map((each) => ({ ...each, adopted: bases })) } };
  return { kind: 'noAnswer', status: answer.status, code: 'OPERATING_PARCELS_ABSENT' };
}
export const loadAllocations = (conditions: CatalogueConditions, after: string | null = null): Promise<ApiResult<CostAllocationListResponseBody>> => listSettlementOperatingResults(registryConditions('cost-allocation', conditions), after);

export async function loadParcel(scope: string): Promise<ApiResult<ParcelInHand | null>> {
  const answer = await loadParcels({ filters: { scope: [scope] }, pageSize: 20 });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.parcels.find((each) => each.scope === scope) ?? null } : answer;
}
export async function loadAllocation(allocation: string): Promise<ApiResult<CostAllocationRecord | null>> {
  const answer = await loadAllocations({ q: allocation, pageSize: 200 });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.allocations.find((each) => each.allocation === allocation) ?? null } : answer;
}
