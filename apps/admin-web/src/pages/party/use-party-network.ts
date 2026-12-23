// 往来单位那一页要读的几册：各册整本读回来，写口答完参与方整域作废，这几册自己重读，页面跟着变。
import { useEffect, useMemo, useRef, useState } from 'react';
import { loaderKey, useAnswer, type AnswerKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { listBusinessParties, listBusinessPartyContacts, listCustomerAccounts, listCustomerContracts, listResolutionKeys, type BusinessPartyListResponseBody } from './api';
import { validityWindow } from './party-directory';
import { partyAnswersDomain } from './party-writes';
import { everyLegalEntity, everyRelationship } from './use-agreement-data';
import { everyChannelAccountUse, everySupplierAgreement, readWholeRegister } from './whole-register';
import { bookOf } from './party-network';

export const everyParty = (dates: string) => readWholeRegister((after) => listBusinessParties({ pageSize: 200, filters: { validityWindow: [dates] } }, after), (b) => b.parties);
export const everyAccount = () => readWholeRegister((after) => listCustomerAccounts({ pageSize: 200 }, after), (b) => b.accounts);
export const everyContract = () => readWholeRegister((after) => listCustomerContracts({ pageSize: 200 }, after), (b) => b.contracts);
const everyKey = async () => {
  const answer = await listResolutionKeys();
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.keys } : answer;
};
const everyContact = () => readWholeRegister((after) => listBusinessPartyContacts({ pageSize: 200 }, after), (b) => b.parties);

/** 断线时留着上一回读到的，另说一声是旧的；没有授权照实答。 */
export function useKept<T>(load: () => Promise<ApiResult<T>>, { key = loaderKey(partyAnswersDomain, load), enabled = true }: { key?: AnswerKey; enabled?: boolean } = {}) {
  const query = useAnswer(key, load, { fresh: true, enabled });
  const last = useRef(query.answer);
  const broken = query.answer?.kind === 'transport' || query.answer?.kind === 'noAnswer';
  const stale = broken && last.current?.kind === 'outcome';
  if (query.answer !== null && !stale) last.current = query.answer;
  const answer = last.current;
  return { answer, stale, query, body: answer?.kind === 'outcome' ? answer.body : null };
}

/** `customers` 只读得出客户办到哪一步的那几册：供应商那边和联系人不读，相关的几格是空的。 */
export function useParties(only: 'everyone' | 'customers' = 'everyone') {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  // 证照快到期、已过期按操作者这边的日历算，读口要收起止日期；过了零点换一把键，重读一次。
  const dates = validityWindow(new Date(now));
  const parties = useKept(() => everyParty(dates), { key: [partyAnswersDomain, 'directory', dates] });
  const relations = useKept(everyRelationship);
  const entities = useKept(everyLegalEntity);
  const accounts = useKept(everyAccount);
  const contracts = useKept(everyContract);
  const keys = useKept(everyKey);
  const enabled = only === 'everyone';
  const agreements = useKept(everySupplierAgreement, { enabled });
  const uses = useKept(everyChannelAccountUse, { enabled });
  const contacts = useKept(everyContact, { enabled });
  const required = [parties, relations, entities];
  /** 说得出办到哪一步的那几册；通讯录没读到不影响它们，另说。 */
  const steps = enabled ? [accounts, contracts, keys, agreements, uses] : [accounts, contracts, keys];
  const others = enabled ? [...steps, contacts] : steps;
  const settled = others.every((q) => q.answer !== null);
  // 写口答完会让这几册一起重读，先后到的几份答复各算一遍会让页面跳几下：读的途中先用上一份。
  const reading = [...required, ...others].some((q) => q.query.fetching);
  const last = useRef<ReturnType<typeof bookOf> | null>(null);
  const book = useMemo(() => {
    if (!parties.body || !relations.body || !entities.body || !settled) return null;
    if (reading && last.current) return last.current;
    // 按算的这一刻，不按上一分钟那一格：别的页刚登的从「现在」起生效，按旧的钟算会当成还没开始。
    return bookOf({ parties: parties.body, relations: relations.body, entities: entities.body, accounts: accounts.body, contracts: contracts.body, keys: keys.body, agreements: agreements.body, uses: uses.body, contacts: contacts.body }, Date.now());
  }, [parties.body, relations.body, entities.body, accounts.body, contracts.body, keys.body, agreements.body, uses.body, contacts.body, settled, reading, now]);
  last.current = book;
  /** 登记表单与右栏认的是列表答复那个形状。 */
  const partyList = useMemo((): ApiResult<BusinessPartyListResponseBody> | null => {
    const answer = parties.answer;
    return answer?.kind === 'outcome' ? { ...answer, body: { outcome: 'BUSINESS_PARTIES_LISTED', parties: answer.body, page: { size: 200, next: null, total: answer.body.length } } } : answer;
  }, [parties.answer]);
  const relationList = useMemo(() => {
    const answer = relations.answer;
    return answer?.kind === 'outcome' ? { ...answer, body: { outcome: 'PARTY_RELATIONSHIPS_LISTED' as const, relationships: answer.body, page: { size: 200, next: null, total: answer.body.length } } } : answer;
  }, [relations.answer]);
  const all = [...required, ...others];
  return {
    book,
    blocked: required.map((q) => q.answer).find((a) => a !== null && a.kind !== 'outcome') ?? null,
    stale: all.some((q) => q.stale),
    /** 有几册没读到，相关的那几步说不出办没办。 */
    unread: steps.filter((q) => q.answer !== null && q.answer.kind !== 'outcome').length,
    contactsUnread: contacts.answer !== null && contacts.answer.kind !== 'outcome' ? contacts.answer : null,
    refreshing: all.some((q) => q.query.fetching),
    failed: all.map((q) => q.query.answer).find((a) => a !== null && a.kind !== 'outcome') ?? null,
    partyList,
    relationList,
    refresh: () => {
      for (const q of all) q.query.retry();
      setNow(Date.now());
    },
  };
}
export type PartiesData = ReturnType<typeof useParties>;
