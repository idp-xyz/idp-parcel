import { loaderKey, useAnswer } from '../query/answers';
import type { QueryDomain } from '../query/resources';
import type { ApiResult } from './catalogue-api';

/** 非分页登记册，模块级读函数共用同一个查询键。 */
export function useRegisterRead<Body>(domain: QueryDomain, read: () => Promise<ApiResult<Body>>) {
  const { answer, retry } = useAnswer(loaderKey(domain, read), read);
  return { answer, reload: retry };
}
