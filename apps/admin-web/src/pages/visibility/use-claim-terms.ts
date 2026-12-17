import { loaderKey, useAnswer } from '../../query/answers';
import { listClaimTerms, visibilityAnswersDomain, type ClaimTermRecord } from './claim-api';

const noTerms: readonly ClaimTermRecord[] = [];

/**
 * 租户自己登记的索赔类型与材料。几张表单、几页共用一份缓存，登记或改名后随整域作废换新。读不到（没有查阅授予、渠道未配置）是空的：
 * 名字只是给人认的，为它挡住页面不值得；`unread` 让挑选的地方说一句候选不全。
 */
export function useClaimTerms(): { terms: readonly ClaimTermRecord[]; loading: boolean; unread: boolean; retry: () => void } {
  const { answer, retry } = useAnswer(loaderKey(visibilityAnswersDomain, listClaimTerms), listClaimTerms);
  return {
    terms: answer?.kind === 'outcome' ? (answer.body.terms ?? noTerms) : noTerms,
    loading: answer === null,
    unread: answer !== null && answer.kind !== 'outcome',
    retry,
  };
}
