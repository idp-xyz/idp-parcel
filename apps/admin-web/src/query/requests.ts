import { queryClient } from './client';
import { currentTenantKey } from './session';
import { affectedDomains } from './resources';

// 命令式读也经过同一个 QueryClient。这里仅合并同一批在途请求，避免把预填、重试、导出
// 或显式刷新挡在缓存后。可跨挂载复用的业务答案归 useAnswer 等观察者管理。
let writeGeneration = 0;
export function readRequest<T>(url: string, format: 'json' | 'file', read: () => Promise<T>): Promise<T> {
  const tenant = currentTenantKey();
  return queryClient.fetchQuery({
    queryKey: [tenant, 'request', format, url, writeGeneration],
    queryFn: read,
    gcTime: 0,
    staleTime: 0,
    structuralSharing: false,
  });
}

// 表单、文件、作业事实和预览每次独立执行。请求体、设备头和认证信息不放进键或 variables。
// 变更成功后先切断写前的在途读，再让受影响的订阅重新取数。只处理发起命令时的租户。
export async function executeCommand<T extends { kind: string }>(path: string, send: () => Promise<T>): Promise<T> {
  const tenant = currentTenantKey();
  const cache = queryClient.getMutationCache();
  const mutation = cache.build<T, Error, void, unknown>(queryClient, {
    mutationKey: [tenant, 'command', path.split('?')[0]],
    mutationFn: send,
    gcTime: 0,
    onSuccess: result => {
      if (result.kind !== 'outcome') return;
      const domains = affectedDomains(path);
      if (!domains.length) return;
      writeGeneration++;
      if (tenant === null) return;
      const filters = { predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
        queryKey[0] === tenant && domains.some(domain => queryKey[1] === domain) };
      // 首次读取尚无 data 时 invalidateQueries 本身只会复用那份旧请求。
      void queryClient.cancelQueries(filters);
      void queryClient.invalidateQueries(filters);
    },
  });
  try {
    return await mutation.execute(undefined);
  } finally {
    cache.remove(mutation);
  }
}
