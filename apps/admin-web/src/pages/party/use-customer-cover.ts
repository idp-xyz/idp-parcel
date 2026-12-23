// 「客户与合同」要读的：客户办到哪一步的那几册，加上还在审批的合同稿、每版合同要不要做接单前财务控制的声明，和服务端核过的
// 「照接单依据找不找得齐」。写口答完参与方整域作废，这几册自己重读，页面跟着变。
import { useMemo, useRef } from 'react';
import { invalidateAnswers } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { commercialPolicyConditions, listAcceptanceChecks, listCommercialPolicyPage, type PreAcceptanceControlRecord } from './api';
import { contractVersionKey } from './contract-candidates';
import { contractDraftIn, customerCoverOf, type ContractDraft, type CustomerCover } from './customer-cover';
import { partyAnswersDomain } from './party-writes';
import { listOpenPublicationDrafts, readPublicationDraft } from './publication-draft-api';
import { useKept, useParties } from './use-party-network';
import { readWholeRegister } from './whole-register';

/** 待批准发布的列表不带正文，签给哪个账户要逐份读；哪一份没读到，就当它正文读不出来。 */
export async function everyPendingContract(): Promise<ApiResult<ContractDraft[]>> {
  const listed = await readWholeRegister((after) => listOpenPublicationDrafts({ pageSize: 200 }, after), (body) => body.drafts.filter((d) => d.kind === 'CUSTOMER_CONTRACT'));
  if (listed.kind !== 'outcome') return listed;
  const drafts = await Promise.all(
    listed.body.map(async (record) => {
      const answer = await readPublicationDraft(record.kind, record.objectId, record.version);
      return contractDraftIn((answer.kind === 'outcome' && answer.body.draft) || record);
    }),
  );
  return { ...listed, body: drafts };
}
const everyControlDeclaration = (): Promise<ApiResult<PreAcceptanceControlRecord[]>> =>
  readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions('PRE_ACCEPTANCE_CONTROL', { pageSize: 200 }), after), (body) => (body.kind === 'PRE_ACCEPTANCE_CONTROL' ? body.policies : []));

export function useCustomerCover() {
  const data = useParties('customers');
  const drafts = useKept(everyPendingContract);
  const controls = useKept(everyControlDeclaration);
  const checks = useKept(listAcceptanceChecks);
  const { book } = data;
  const own = [drafts, controls, checks];
  const reading = data.refreshing || own.some((q) => q.query.fetching);
  const last = useRef<CustomerCover | null>(null);
  const cover = useMemo(() => {
    if (!book || own.some((q) => q.answer === null)) return null;
    // 几册先后读回，每回一册算一遍会让页面跳几下：读的途中先用上一份。
    if (reading && last.current) return last.current;
    return customerCoverOf(book, {
      drafts: drafts.body ?? [],
      controls: new Map(controls.body?.map((r) => [contractVersionKey(r.contractObjectId, r.contractVersion), r])),
      checks: checks.body?.checks ?? null,
    });
  }, [book, drafts.answer, drafts.body, controls.answer, controls.body, checks.answer, checks.body, reading]);
  last.current = cover;
  const missed = (q: { answer: ApiResult<unknown> | null }) => q.answer !== null && q.answer.kind !== 'outcome';
  return {
    cover,
    blocked: data.blocked,
    stale: data.stale || own.some((q) => q.stale),
    /** 账户、合同、接单依据、审批稿、声明里有没读到的。没有授权看审批稿的不算，本来就轮不到这个人办。 */
    unread: data.unread > 0 || missed(controls) || (missed(drafts) && drafts.answer!.kind !== 'notGranted'),
    /** 找不找得齐这一次没核到：没连上，或服务端比页面旧、还没有这个读口。 */
    unchecked: missed(checks),
    controlsUnread: missed(controls),
    refreshing: reading,
    failed: data.failed ?? [drafts, controls].map((q) => q.query.answer).find((a) => a !== null && a.kind !== 'outcome' && a.kind !== 'notGranted') ?? null,
    // 整域作废：眼前这几册马上重读，表单里的候选（同事刚发布的产品、规则包）下次打开时也重读。
    refresh: () => invalidateAnswers([partyAnswersDomain]),
  };
}
