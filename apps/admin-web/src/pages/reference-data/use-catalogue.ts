import { loaderKey, useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';

export function useCatalogue<Body>(load: () => Promise<ApiResult<Body>>, key: string | null = '') {
  const { answer, retry, fetching } = useAnswer(loaderKey('reference-data', load), load, { enabled: key !== null });
  return { answer: key === null ? null : answer, retry, refreshing: fetching && answer !== null };
}
