import { useEffect, useReducer, useRef, useState } from 'react';
import { useTabViewState } from '../templates/workspace-view-state';
import { usePagePosition } from '../templates/use-page-position';
import { useAnswer } from '../query/answers';
import type { QueryDomain } from '../query/resources';
import { useReloadOnRegistration } from '../components/registration/registration-refresh';
import { cursorPageNumber, type ListCursorPaginationProps } from '../templates';
import type { ApiResult } from './catalogue-api';
import {
  catalogueCursorAnswer,
  catalogueCursorPrevious,
  catalogueCursorReducer,
  catalogueCursorRequest,
  startCatalogueCursor,
} from './catalogue-cursor';
import {
  catalogueConditionsQuery,
  catalogueDefaultPageSize,
  cataloguePageSizes,
  type CatalogueConditions,
  type CataloguePage,
} from './catalogue-query';

export interface CatalogueCursor<Body> {
  /** 此刻这一问的答复；还在途是 null（加载中）。 */
  answer: ApiResult<Body> | null;
  /**
   * 这一问还在途时可以垫着看的上一页（上一组条件、上一页或刷新之前的那一份业务答案），连同它当时在第几页；没有可垫的、或这一问
   * 已经答出时是 null。它答的不是此刻这一问——页面可以拿它的行垫着（压淡、不可点），计数、空态与「筛空」仍只认 `answer`
   * （catalogue-cursor.ts 的 catalogueCursorPrevious）。不读它的页面行为不变：在途时照旧只看到 `answer` 为 null。
   */
  previous: { body: Body; page: number } | null;
  /** 接 ListPageTemplate 的 pagination 槽（游标形）；只在拿到业务答案后给。 */
  pagination: ListCursorPaginationProps | undefined;
  retry: () => void;
}

/**
 * 已迁到 ADR-0144 的目录页取数（票 catalogue-read-pagination/05）：按条件取第一页，下一页带上答复的游标，上一页由走过的游标回退，
 * 条件一变回第一页（决定一）。状态转移在 catalogue-cursor.ts。`load` 要是稳定引用（api.ts 的模块级读口函数），写成内联箭头会每次
 * 渲染重取；`conditions` 每次渲染可以是新对象，认的是它的签名。
 */
export function useCatalogueCursor<C extends CatalogueConditions, Body extends { page: CataloguePage }>(
  domain: QueryDomain,
  conditions: C,
  load: (conditions: C, after: string | null) => Promise<ApiResult<Body>>,
  table: string,
): CatalogueCursor<Body> {
  const [pageSize, setPageSize] = useTabViewState(`catalogue.${table}.pageSize`, catalogueDefaultPageSize);
  // 页大小是条件的一部分：换档之后旧游标对不上这一档，签名一变就回第一页。
  const sized = { ...conditions, pageSize };
  const signature = catalogueConditionsQuery(sized);
  const position = usePagePosition(`catalogue.${table}`, signature);
  const [stored, dispatch] = useReducer(catalogueCursorReducer<Body>, signature, startCatalogueCursor<Body>);
  // 条件变了：这一帧就按第一页算，同时把它记进状态——组件可以在渲染里更新自己的状态，React 丢掉这一帧、带着新状态重渲。
  const state = catalogueCursorReducer(stored, { kind: 'conditions', signature });
  if (state !== stored) dispatch({ kind: 'conditions', signature });
  const request = catalogueCursorRequest(state);

  // 翻页轨迹与垫底页归当前视图，取数、并发合并和作废归 QueryClient。
  // attempt 只区分本地加载态，同条件的刷新复用原查询键。
  const query = useAnswer(
    [domain, 'catalogue', table, signature, request.after ?? ''],
    () => load(sized, request.after),
  );
  const index = cursorPageNumber(state.trail);
  const manualRead = useRef<string | null>(null);
  useEffect(() => {
    // 用户点了刷新时，不能让写前的缓存提前结束刷新动画或报告成功。
    if (manualRead.current === request.key && query.fetching) return;
    manualRead.current = null;
    if (!query.answer) return;
    if (query.fetching) {
      // 重挂时立即显已有的成功答案，但不据过时的 next 恢复后续页。
      if (!position.advance(index)) dispatch({ kind: 'answered', key: request.key, answer: query.answer });
      return;
    }
    if (query.answer.kind === 'outcome') {
      const next = query.answer.body.page.next;
      if (position.advance(index) && next && !state.trail.afters.includes(next)) {
        dispatch({ kind: 'next', next });
        return;
      }
      position.remember(index);
    }
    dispatch({ kind: 'answered', key: request.key, answer: query.answer });
  }, [query.answer, query.fetching, request.key]);
  useReloadOnRegistration(query.retry);

  const answer = catalogueCursorAnswer(state);
  const page = answer?.kind === 'outcome' ? answer.body.page : null;
  return {
    answer,
    previous: catalogueCursorPrevious(state),
    retry: () => {
      const event = { kind: 'retry' } as const;
      manualRead.current = catalogueCursorRequest(catalogueCursorReducer(state, event)).key;
      dispatch(event);
      query.retry();
    },
    pagination:
      page === null
        ? undefined
        : {
            mode: 'cursor',
            page: cursorPageNumber(state.trail),
            size: page.size,
            total: page.total,
            next: page.next,
            onPrevious: () => dispatch({ kind: 'previous' }),
            onNext: (next) => dispatch({ kind: 'next', next }),
            pageSize: { value: pageSize, options: cataloguePageSizes, onChange: setPageSize },
          },
  };
}

const KEYWORD_SETTLE_MS = 300;

/**
 * 检索词停稳之后才交出去下推；首帧就是当前值（地址上带着 `?q=` 打开的页立刻按它取）。检索框是受控输入，每敲一个字就下推一问的话，
 * 答复互相追赶、表格区跟着逐字闪回加载中。框里的字与地址上的 `?q=` 照旧逐字跟手，只有发出去的那一问等它停稳。
 */
export function useSettledKeyword(keyword: string): string {
  const [settled, setSettled] = useState(keyword);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(keyword), KEYWORD_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [keyword]);
  return settled;
}
