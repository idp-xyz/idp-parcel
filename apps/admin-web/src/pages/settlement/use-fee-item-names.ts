import { useMemo } from 'react';
import { useAnswer, invalidateAnswers } from '../../query/answers';
import { useDisplayIndex } from '../../query/display-index';
import { exchangeMasterData } from '../catalogue-api';
import {
  emptyFeeItemNames,
  feeItemNamesFromAnswer,
  setCurrentFeeItemNames,
  type FeeItemListResponseBody,
  type FeeItemNames,
} from './fee-item-names';

const key = ['settlement', 'fee-items'] as const;

export function refreshFeeItemNames(): void {
  invalidateAnswers(key);
}

export function useFeeItemNames(): FeeItemNames {
  const { answer } = useAnswer(key, () => exchangeMasterData<FeeItemListResponseBody>('/settlement-fee-items'));
  const index = useMemo(() => answer?.kind === 'outcome'
    ? feeItemNamesFromAnswer(answer) ?? emptyFeeItemNames : emptyFeeItemNames, [answer]);
  return useDisplayIndex(index, emptyFeeItemNames, setCurrentFeeItemNames);
}
