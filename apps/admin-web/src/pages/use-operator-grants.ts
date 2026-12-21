import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryClient } from '../query/client';
import { currentTenantKey, useTenantKey } from './use-operator-binding';
import { exchangeMasterData } from './catalogue-api';
import {
  heldGrantsFromSelfQuery, mayCallEntry, mayAdministerAccess, mayMakeDecision,
  mayReadOperations, mayWriteRegistry, type HeldGrants, type OperatorGrantsResponseBody,
} from './operator-grants';

const grants = (tenant: string | null) => ({
  queryKey: [tenant, 'operator-access', 'grants'] as const,
  queryFn: () => exchangeMasterData<OperatorGrantsResponseBody>('/operator-grants'),
});

/** 上线向导等非组件入口与各权限钩子共用同一份答复。 */
export async function readHeldGrants(): Promise<HeldGrants | undefined> {
  return heldGrantsFromSelfQuery(await queryClient.fetchQuery(grants(currentTenantKey())));
}

function useGrantQuery(live = false) {
  const tenant = useTenantKey();
  const { data, refetch } = useQuery({
    ...grants(tenant),
    enabled: tenant !== null,
    select: heldGrantsFromSelfQuery,
    refetchInterval: live ? 30_000 : false,
  }, queryClient);
  // 审批规则有定时切换，保留原来的回到窗口即核对行为，其他页面不随焦点重读。
  useEffect(() => {
    if (!live || tenant === null) return;
    const refresh = () => { if (!document.hidden) void refetch({ cancelRefetch: false }); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [live, tenant, refetch]);
  return data;
}

export function useHeldGrants(): HeldGrants | undefined {
  return useGrantQuery();
}

// 只有明确缺少授予时才收起相应入口。最终授权由服务端判定。
export function useMayWriteRegistry(): boolean {
  return useRegistryWriteGrant().mayWrite;
}

export function useRegistryWriteGrant() {
  const held = useHeldGrants();
  return { settled: held !== undefined, mayWrite: mayWriteRegistry(held) };
}

export function useMayMakeDecision(decision: string): boolean {
  return mayMakeDecision(useHeldGrants(), decision);
}

export function useOperationsReadGrant() {
  const held = useHeldGrants();
  return { settled: held !== undefined, mayRead: mayReadOperations(held) };
}

export function useOperatorAccessGrant() {
  const held = useHeldGrants();
  return { settled: held !== undefined, mayAdminister: mayAdministerAccess(held) };
}

export function useApprovalEntry(path: string): boolean {
  return mayCallEntry(useGrantQuery(true), path);
}
