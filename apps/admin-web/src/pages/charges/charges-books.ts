import type { ApiResult } from '../catalogue-api';
import { listPricingEvaluations, type PricingEvaluationRecord } from '../pricing/api';
import { listSettlementCharges, registryConditions, type CustomerChargeRecord, type SupplierExpectedCostRecord } from '../settlement/api';

// 客户费用页取数：点了名的几笔，与登调整时能依的那几次重新计价。

/** 费用标识长，一次问得太多地址会放不下。 */
const atOnce = 50;
/** 点了名的几笔照点的先后交回；找不到的不算，有一批没答出来就整份重读。 */
export async function loadCharges(ids: readonly string[]): Promise<ApiResult<CustomerChargeRecord[]>> {
  const found = new Map<string, CustomerChargeRecord>();
  for (let start = 0; start < ids.length; start += atOnce) {
    const answer = await listSettlementCharges(registryConditions('customer-charge', { filters: { charge: ids.slice(start, start + atOnce) }, pageSize: atOnce }));
    if (answer.kind !== 'outcome') return answer;
    for (const row of answer.body.charges) found.set(row.charge, row);
  }
  return { kind: 'outcome', status: 200, body: ids.flatMap((id) => found.get(id) ?? []) };
}
export async function loadCharge(id: string): Promise<ApiResult<CustomerChargeRecord | null>> {
  const answer = await loadCharges([id]);
  return answer.kind === 'outcome' ? { ...answer, body: answer.body[0] ?? null } : answer;
}

export interface CostInHand {
  cost: SupplierExpectedCostRecord;
  /** 同一件事、同一个费用项目的各版，新的在前。 */
  versions: SupplierExpectedCostRecord[];
}
export async function loadCost(version: string): Promise<ApiResult<CostInHand | null>> {
  const answer = await listSettlementCharges(registryConditions('supplier-expected-cost', { filters: { version: [version] }, pageSize: 20 }));
  if (answer.kind !== 'outcome') return answer;
  const cost = answer.body.costs.find((each) => each.version === version);
  if (!cost) return { ...answer, body: null };
  const versions = await listSettlementCharges(registryConditions('supplier-expected-cost', { q: cost.occurrence, filters: { feeItem: [cost.feeItem] }, sort: '-recordedAt', pageSize: 100 }));
  return versions.kind === 'outcome' ? { ...versions, body: { cost, versions: versions.body.costs.filter((each) => each.occurrence === cost.occurrence) } } : versions;
}

/** 这笔费用算出来以后，这几件货的卖价又算过的几次，新的在前。更早的几次不算重新计价；照它调过差额的由表单分出来，免得同一次减两遍。 */
export async function loadRepricings({ evaluation, formedAt }: Pick<CustomerChargeRecord, 'evaluation' | 'formedAt'>, parcels: readonly string[]): Promise<ApiResult<PricingEvaluationRecord[]>> {
  if (!parcels.length) return { kind: 'outcome', status: 200, body: [] };
  const answer = await listPricingEvaluations({ filters: { subject: parcels, direction: ['SELL'], status: ['COMPLETED'] }, sort: '-recordedAt', pageSize: 50 });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.evaluations.filter(({ evaluationId, recordedAt }) => evaluationId !== evaluation && Date.parse(recordedAt) > Date.parse(formedAt)) } : answer;
}
