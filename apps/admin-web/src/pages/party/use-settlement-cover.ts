// 结算政策「按客户」要读的：往来单位里说得出客户办到哪一步的那几册，加上结算政策整册与还在审批的几份。写口答完参与方整域作废，
// 这几册自己重读，页面跟着变。
import { useMemo, useRef } from 'react';
import type { ApiResult } from '../catalogue-api';
import { commercialPolicyConditions, listCommercialPolicyPage, type SettlementPolicyRecord } from './api';
import { listOpenPublicationDrafts, readPublicationDraft } from './publication-draft-api';
import { coverOf, settlementDraftOf, type Cover, type SettlementDraft } from './settlement-cover';
import { useKept, useParties } from './use-party-network';
import { readWholeRegister } from './whole-register';

const everySettlementPolicy = (): Promise<ApiResult<SettlementPolicyRecord[]>> =>
  readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions('SETTLEMENT_POLICY', { pageSize: 200 }), after), (body) => (body.kind === 'SETTLEMENT_POLICY' ? body.policies : []));

/** 待批准发布的列表不带正文，怎么结要逐份读；哪一份没读到，就当它正文读不出来。 */
async function everyPendingSettlement(): Promise<ApiResult<SettlementDraft[]>> {
  const listed = await readWholeRegister((after) => listOpenPublicationDrafts({ pageSize: 200 }, after), (body) => body.drafts.filter((d) => d.kind === 'SETTLEMENT_POLICY'));
  if (listed.kind !== 'outcome') return listed;
  const drafts = await Promise.all(
    listed.body.map(async (record) => {
      const answer = await readPublicationDraft(record.kind, record.objectId, record.version);
      return settlementDraftOf(record, answer.kind === 'outcome' ? answer.body.draft?.content : undefined);
    }),
  );
  return { ...listed, body: drafts };
}

export function useSettlementCover() {
  const data = useParties('customers');
  const policies = useKept(everySettlementPolicy);
  const drafts = useKept(everyPendingSettlement);
  const { book } = data;
  const own = [policies, drafts];
  const reading = data.refreshing || own.some((q) => q.query.fetching);
  const last = useRef<Cover | null>(null);
  const cover = useMemo(() => {
    if (!book || !policies.body || drafts.answer === null) return null;
    // 几册先后读回，每回一册算一遍会让页面跳几下：读的途中先用上一份。
    if (reading && last.current) return last.current;
    return coverOf(book, policies.body, drafts.body ?? []);
  }, [book, policies.body, drafts.answer, drafts.body, reading]);
  last.current = cover;
  return {
    cover,
    policies: policies.body,
    blocked: data.blocked ?? (policies.answer !== null && policies.answer.kind !== 'outcome' ? policies.answer : null),
    stale: data.stale || own.some((q) => q.stale),
    /** 账户、合同、接单依据、审批稿里有没读到的：相关的几项说不准。没有授权看审批稿的不算，本来就轮不到这个人办。 */
    unread: data.unread > 0 || (drafts.answer !== null && !['outcome', 'notGranted'].includes(drafts.answer.kind)),
    refreshing: reading,
    failed: data.failed ?? own.map((q) => q.query.answer).find((a) => a !== null && a.kind !== 'outcome' && a.kind !== 'notGranted') ?? null,
    refresh: () => {
      data.refresh();
      for (const q of own) q.query.retry();
    },
  };
}
