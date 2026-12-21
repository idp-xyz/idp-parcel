import { queryClient } from './client';
import type { ApiResult } from '../pages/catalogue-api';
import { operatorBindingOf, type OperatorBinding, type OperatorBindingResponseBody } from '../pages/operator-binding';

// 只有取得绑定之前的身份查询使用会话键。切换身份会整页重载，不持久化查询结果。
export const bindingKey = ['session', 'operator-binding'] as const;

export function tenantKeyOf(binding: OperatorBinding | null): string | null {
  if (!binding) return null;
  return binding.kind === 'bound' ? binding.tenantId : '(unbound)';
}

export function currentTenantKey(): string | null {
  const answer = queryClient.getQueryData<ApiResult<OperatorBindingResponseBody>>(bindingKey);
  return answer ? tenantKeyOf(operatorBindingOf(answer)) : null;
}
