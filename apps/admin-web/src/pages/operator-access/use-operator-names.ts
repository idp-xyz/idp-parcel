import { useMemo } from 'react';
import { useAnswer } from '../../query/answers';
import { listOperatorNames } from './api';
import { noOperatorNames, operatorNamesOf, type OperatorNames } from './operator-names';

export function useOperatorNames(): OperatorNames {
  const { answer } = useAnswer(['operator-access', 'names'], listOperatorNames);
  return useMemo(() => answer?.kind === 'outcome' ? operatorNamesOf(answer.body.names) : noOperatorNames, [answer]);
}
