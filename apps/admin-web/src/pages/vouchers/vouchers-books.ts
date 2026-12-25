import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions } from '../catalogue-query';
import { everyPage } from '../customs/every-page';
import { listGroupLegalEntities } from '../party/api';
import { listVoucherBatches, type LedgerBookRecord, type VoucherBatchListResponseBody, type VoucherBatchRecord, type VoucherStandingRecord } from '../settlement/voucher-api';

// 记账凭证页取数：在用的公司、出过的批次翻一页、点了名的一批。

/** 一家公司的凭证办到哪了。 */
export interface Company {
  id: string;
  name: string;
  /** 缺席即还没有账套设置。 */
  book?: LedgerBookRecord;
  standing?: VoucherStandingRecord;
}
/** 在用的公司主体，读到末页。 */
export async function loadCompanies(): Promise<ApiResult<Pick<Company, 'id' | 'name'>[]>> {
  const answer = await everyPage((after) => listGroupLegalEntities({ pageSize: 200 }, after), (body) => body.entities);
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.flatMap(({ legalEntityId, partyName, deactivatedAt }) => (deactivatedAt === undefined ? [{ id: legalEntityId, name: partyName ?? legalEntityId }] : [])) } : answer;
}

/** 后台还是旧的那一版时整册一次答回、没有翻页，也筛不了：当作没有读到，不把半套当成全部。 */
export async function loadBatches(conditions: CatalogueConditions, after: string | null = null): Promise<ApiResult<VoucherBatchListResponseBody>> {
  const answer = await listVoucherBatches(conditions, after);
  if (answer.kind !== 'outcome' || (answer.body.page as unknown)) return answer;
  return { kind: 'noAnswer', status: answer.status, code: 'VOUCHER_BATCH_PAGE_ABSENT' };
}
export async function loadBatch(batch: string): Promise<ApiResult<VoucherBatchRecord | null>> {
  const answer = await loadBatches({ q: batch, pageSize: 200 });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.batches.find((each) => each.batch === batch) ?? null } : answer;
}
