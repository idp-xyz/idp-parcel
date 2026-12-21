import { useAnswer } from '../../query/answers';
import { listWorkScopeNames, type WorkScopeNameRecord } from './api';

const empty: readonly WorkScopeNameRecord[] = [];

export function useWorkScopeNames(): readonly WorkScopeNameRecord[] {
  const { answer } = useAnswer(['operator-access', 'work-scopes'], listWorkScopeNames);
  return answer?.kind === 'outcome' ? answer.body.names : empty;
}

export function offsiteNamesOf(rows: readonly WorkScopeNameRecord[]): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const row of rows) {
    if (row.kind === 'OFFSITE') index.set(row.reference, row.name);
  }
  return index;
}
