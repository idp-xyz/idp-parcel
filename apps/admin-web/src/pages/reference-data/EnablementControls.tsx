import { useMayWriteRegistry } from '../use-operator-grants';
import { useAnswer } from '../../query/answers';
import { listEnablements, type EnablementKind } from './api';
import { enablementByCode } from './enablement';

export function useEnablement(kind: EnablementKind) {
  const { answer, retry, fetching } = useAnswer(['reference-data', 'enablement', kind], () => listEnablements(kind), { fresh: true });
  const refreshing = fetching && answer !== null;
  const byCode = enablementByCode(answer?.kind === 'outcome' ? answer.body.enablements : []);
  const asOf = answer?.kind === 'outcome' ? answer.body.asOf : undefined;
  return { answer, byCode, asOf, reload: retry, refreshing };
}

export function useMayConfigureEnablement(): boolean {
  return useMayWriteRegistry();
}
