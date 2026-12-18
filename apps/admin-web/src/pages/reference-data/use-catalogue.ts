import { useCallback, useEffect, useState } from 'react';
import type { ApiResult } from '../catalogue-api';

/** 挂载、切换对象或手动刷新时读取。对象为 null 表示关闭详情，停止取数并丢弃旧答案。 */
export function useCatalogue<Body>(load: () => Promise<ApiResult<Body>>, key: string | null = '') {
  const [answer, setAnswer] = useState<ApiResult<Body> | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    if (key === null) {
      setAnswer(null);
      setRefreshing(false);
      return;
    }
    let cancelled = false;
    setAnswer((previous) => (previous?.kind === 'outcome' ? previous : null));
    void load().then((result) => {
      if (cancelled) return;
      setAnswer(result);
      setRefreshing(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reloadToken]);
  const retry = useCallback(() => {
    setRefreshing(true);
    setReloadToken((token) => token + 1);
  }, []);
  return { answer, retry, refreshing };
}
