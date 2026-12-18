import { useEffect, useSyncExternalStore } from 'react';
import { exchangeMasterData } from './catalogue-api';
import { operatorBindingOf, type OperatorBinding, type OperatorBindingResponseBody } from './operator-binding';

// 工作台、顶栏和查询缓存共用本会话的绑定答复，换操作者时整页重载。只有确认的公司保留到重载，失败后再次挂载可重试。
let binding: OperatorBinding | null = null;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function loadBinding(): void {
  if (pending !== null) return;
  pending = exchangeMasterData<OperatorBindingResponseBody>('/operator-binding').then((answer) => {
    binding = operatorBindingOf(answer);
    if (binding.kind !== 'bound') pending = null;
    for (const listener of listeners) listener();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOperatorBinding(): OperatorBinding | null {
  const current = useSyncExternalStore(subscribe, () => binding, () => null);
  useEffect(loadBinding, []);
  return current;
}

export function useBoundTenant(): string | undefined {
  const current = useOperatorBinding();
  return current?.kind === 'bound' ? current.tenantId : undefined;
}

// 缓存按租户隔离。首次查绑定之前等候，查询失败后仍允许各业务读口自行判断权限（ADR-0360）。
function tenantKeyOf(current: OperatorBinding | null): string | null {
  if (current === null) return null;
  return current.kind === 'bound' ? current.tenantId : '(unbound)';
}

export function useTenantKey(): string | null {
  return tenantKeyOf(useOperatorBinding());
}

export function currentTenantKey(): string | null {
  return tenantKeyOf(binding);
}
