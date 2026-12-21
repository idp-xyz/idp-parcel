import { useAnswer } from '../../query/answers';
import { useEffect, useRef } from 'react';
import type { ApiResult } from '../catalogue-api';
import { listReturnsPage, type ReturnsListQuery, type ReturnsPageBody } from './api';

export interface ReturnsPageState {
  /** 这一问还没答出、也没有上一份可垫时是 null。 */
  answer: ApiResult<ReturnsPageBody> | null;
  reload: () => void;
  /** 换页、换筛选或点了刷新，这一问还在途。第一次读不算。 */
  reloading: boolean;
}

/**
 * 退货预报或到仓记录的一页。换条件时留着上一页，新的答到再换，表不先闪成空白。
 */
export function useReturnsPage(query: ReturnsListQuery): ReturnsPageState {
  const { answer, retry, fetching } = useAnswer(
    ['warehouse', 'returns', JSON.stringify(query)], () => listReturnsPage(query),
  );
  const previous = useRef<ApiResult<ReturnsPageBody> | null>(null);
  useEffect(() => {
    if (answer) previous.current = answer.kind === 'outcome' ? answer : null;
  }, [answer]);
  const displayed = answer ?? previous.current;
  return { answer: displayed, reload: retry, reloading: !!displayed && fetching };
}
