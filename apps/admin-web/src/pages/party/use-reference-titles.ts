import { useMemo } from 'react';
import { listReferenceConfigurations } from './api';
import { useLoaded } from './PublicationFormFields';
import { noReferenceTitles, referenceTitlesOf, type ReferenceTitles } from './reference-titles';

/** 参考配置引用串 → 标题。读不到时是空表，各处退回显示引用串本身。 */
export function useReferenceTitles(): ReferenceTitles {
  const answer = useLoaded(listReferenceConfigurations);
  const body = answer?.kind === 'outcome' ? answer.body : null;
  return useMemo(() => (body ? referenceTitlesOf(body) : noReferenceTitles), [body]);
}
