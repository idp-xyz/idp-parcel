import { useMemo } from 'react';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { claimKindWord } from '../party/claim-deadline-terms';
import { useReferenceTitles } from '../party/use-reference-titles';
import type { ClaimItemRecord } from './case-api';
import { claimKey, claimReferenceOf, type ClaimWords } from './claim-handling';
import { claimTermNames } from './claim-terms';
import { useClaimTerms } from './use-claim-terms';

/**
 * 索赔各处把码与引用换成名字的那一套。`related` 是读口随详情带回来的别的索赔：有号的显号，认不出的显客户自己的编号。
 * 哪一册没读到，那一类就显原样，不挡页面。
 */
export function useClaimWords(related: readonly ClaimItemRecord[] = noRelated): ClaimWords {
  const titles = useReferenceTitles();
  const { terms } = useClaimTerms();
  const operators = useOperatorNames();
  return useMemo(() => {
    const names = claimTermNames(terms);
    const numbers = new Map(related.map((row) => [claimKey(claimReferenceOf(row)), row.documentNumber ?? row.itemId]));
    return {
      kind: (code) => claimKindWord(code, names),
      material: (reference) => titles.get(reference) ?? names.get(reference) ?? reference,
      startEvent: (reference) => titles.get(reference) ?? reference,
      operator: (identity) => operatorLabel(identity, operators) ?? identity,
      claim: (reference) => numbers.get(claimKey(reference)) ?? reference.item,
    };
  }, [titles, terms, operators, related]);
}

const noRelated: readonly ClaimItemRecord[] = [];
