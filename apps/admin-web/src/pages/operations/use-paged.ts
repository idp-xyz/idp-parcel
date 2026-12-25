import { useState } from 'react';

/** 整册一次读回的，在屏上一页一页翻。`look` 是眼前搜着、筛着什么：换了就回到头一页。 */
export function usePaged<Row>(rows: readonly Row[], pageSize = 100, look = '') {
  const [turned, setTurned] = useState({ look, page: 1 });
  const asked = turned.look === look ? turned.page : 1;
  const setAsked = (page: number) => setTurned({ look, page });
  const last = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(asked, last);
  return {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    /** 翻到第几行所在的那一页。 */
    showRow: (index: number) => setAsked(Math.floor(index / pageSize) + 1),
    pagination: last > 1 ? { mode: 'cursor' as const, page, size: pageSize, total: rows.length, next: page < last ? String(page + 1) : null, onPrevious: () => setAsked(page - 1), onNext: () => setAsked(page + 1) } : undefined,
  };
}
