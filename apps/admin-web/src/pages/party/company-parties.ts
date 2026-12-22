import { listBusinessParties, type BusinessPartyListResponseBody, type BusinessPartyRecord } from './api';
import { ourCompanyCategory } from './business-party-list';
import type { ApiResult } from '../catalogue-api';

// 「我方公司」的行从哪来：往来单位读口按类别「我方公司」筛出的那一问（our-company-network.ts 文件头）。写成模块级函数：取数层
// 按读函数本身认缓存（register-list.ts）。
export async function listOurCompanies(): Promise<ApiResult<BusinessPartyListResponseBody>> {
  const conditions = { filters: { categories: [ourCompanyCategory] }, pageSize: 200 };
  const byParty = new Map<string, BusinessPartyRecord>();
  const cursors = new Set<string>();
  let next: string | null = null;
  for (;;) {
    const result: ApiResult<BusinessPartyListResponseBody> = await listBusinessParties(conditions, next);
    if (result.kind !== 'outcome') return result;
    for (const row of result.body.parties) byParty.set(row.partyId, row);
    next = result.body.page.next;
    if (!next) return { ...result, body: { ...result.body, parties: [...byParty.values()] } };
    if (cursors.has(next)) return { kind: 'transport', message: '我方公司分页重复，请刷新后重试' };
    cursors.add(next);
  }
}
