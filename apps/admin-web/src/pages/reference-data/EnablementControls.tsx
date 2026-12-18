import { useMayWriteRegistry } from '../use-operator-grants';
import { useCatalogue } from './use-catalogue';
import { listEnablements, type EnablementKind, type EnablementListResponseBody } from './api';
import { enablementByCode } from './enablement';

export function useEnablement(kind: EnablementKind) {
  const { answer, retry, refreshing } = useCatalogue<EnablementListResponseBody>(() => listEnablements(kind));
  const byCode = enablementByCode(answer?.kind === 'outcome' ? answer.body.enablements : []);
  const asOf = answer?.kind === 'outcome' ? answer.body.asOf : undefined;
  return { answer, byCode, asOf, reload: retry, refreshing };
}

export function useMayConfigureEnablement(): boolean {
  return useMayWriteRegistry();
}
