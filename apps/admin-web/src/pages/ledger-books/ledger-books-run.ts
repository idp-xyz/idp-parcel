// 账套设置页各张表单送出去的是什么、候选从哪几本册来。

import type { ApiResult } from '../catalogue-api';
import { everyPage } from '../customs/every-page';
import { listBusinessParties } from '../party/api';
import { listSettlementFundsApplications, registerSettlementParameter } from '../settlement/api';
import { readRegistration } from '../settlement/registration-reading';
import type { LedgerBookDocument, LedgerBookRecord } from '../settlement/voucher-api';
import type { ShipmentJob } from '../shipment-request/shipment-draft';

export const bookKey = 'book';
/** 整份登一版，带上照着哪一版：别人在这以后又改过的，服务端不收，不会把那几格一起改回去。 */
export const bookJob = (entity: string, seen: LedgerBookRecord | undefined, document: LedgerBookDocument, done: string): ShipmentJob => ({
  key: bookKey,
  content: document,
  run: async () => readRegistration(await registerSettlementParameter('ledger-book', { legalEntity: entity, ...document, seenRevision: seen?.revision ?? 0 }), done),
});

const distinct = (values: readonly string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
/** 往来单位的外部编码上登过哪几个系统，读到末页：没读全就说不出「还没有谁登过」。 */
export async function loadSystems(): Promise<ApiResult<string[]>> {
  const answer = await everyPage((after) => listBusinessParties({ pageSize: 200 }, after), (body) => body.parties);
  return answer.kind === 'outcome' ? { ...answer, body: distinct(answer.body.flatMap(({ externalReferences }) => (externalReferences ?? []).map(({ system }) => system))) } : answer;
}
/** 收付款登过的账户与支付系统，给人照着选；没列出来的照样能填。 */
export async function loadSources(): Promise<ApiResult<string[]>> {
  const answer = await listSettlementFundsApplications({ pageSize: 200 });
  return answer.kind === 'outcome' ? { ...answer, body: distinct(answer.body.facts.map(({ source }) => source)) } : answer;
}
