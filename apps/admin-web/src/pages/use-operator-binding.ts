import { useQuery } from '@tanstack/react-query';
import { exchangeMasterData } from './catalogue-api';
import { operatorBindingOf, type OperatorBinding, type OperatorBindingResponseBody } from './operator-binding';
import { bindingKey, tenantKeyOf } from '../query/session';
import { queryClient } from '../query/client';

export { currentTenantKey } from '../query/session';

// 本会话首次绑定前，查询不能套用业务租户键。只有确认绑定的结果可一直复用。
export function useOperatorBinding(): OperatorBinding | null {
  const { data } = useQuery({
    queryKey: bindingKey,
    queryFn: () => exchangeMasterData<OperatorBindingResponseBody>('/operator-binding'),
    select: operatorBindingOf,
    staleTime: query => query.state.data && operatorBindingOf(query.state.data).kind === 'bound' ? Infinity : 0,
    gcTime: Infinity,
  }, queryClient);
  return data ?? null;
}

export function useBoundTenant(): string | undefined {
  const current = useOperatorBinding();
  return current?.kind === 'bound' ? current.tenantId : undefined;
}

export function useTenantKey(): string | null {
  return tenantKeyOf(useOperatorBinding());
}
