import { useCallback, useEffect, useState } from 'react';
import type { ApiResult } from './catalogue-api';

/**
 * 一次读完的登记册查看口：不分页、不带检索条件，进页读一次，reload 再读一次。分页的目录读口用 useCatalogueCursor，
 * 不用这一只。读函数要是稳定引用（模块级函数），换了引用会当成换了册重读。
 */
export function useRegisterRead<Body>(read: () => Promise<ApiResult<Body>>): { answer: ApiResult<Body> | null; reload: () => void } {
  const [answer, setAnswer] = useState<ApiResult<Body> | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setAnswer(null);
    void read().then((result) => {
      if (!cancelled) setAnswer(result);
    });
    return () => {
      cancelled = true;
    };
  }, [read, reloadKey]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  return { answer, reload };
}
