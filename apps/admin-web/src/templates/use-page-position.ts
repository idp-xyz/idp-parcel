import { useLayoutEffect, useRef, useState } from 'react';
import { pageQuery, pageToRestore, type PagePosition } from './page-position';
import { useTabViewRef } from './workspace-view-state';

// 目录游标只在本次加载中有效。只记页码，重新取得每一页的 next，保证向前翻页也有可用的轨迹。
export function usePagePosition(key: string, conditions: string) {
  const bookmark = useTabViewRef<PagePosition>(`${key}.bookmark`, () => ({ query: '', page: 1 }), true);
  const replay = useRef(false);
  const desired = pageToRestore(bookmark.current, conditions);
  useLayoutEffect(() => {
    if (bookmark.current.query !== pageQuery(conditions)) {
      bookmark.current = { query: pageQuery(conditions), page: 1 };
      replay.current = false;
    } else if (desired > 1) {
      replay.current = true;
    }
  }, [bookmark, conditions]);
  return {
    page: desired,
    advance: (page: number) => replay.current && page < desired,
    remember(page: number) {
      replay.current = false;
      bookmark.current = { query: pageQuery(conditions), page };
    },
  };
}

export function useNumberedPage(key: string, conditions: string) {
  const position = usePagePosition(key, conditions);
  const [current, move] = useState({ conditions, page: position.page });
  if (current.conditions !== conditions) move({ conditions, page: 1 });
  const setPage = (page: number) => {
    position.remember(page);
    move({ conditions, page });
  };
  return [current.conditions === conditions ? current.page : 1, setPage] as const;
}
