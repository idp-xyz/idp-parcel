// 只判断两次筛选是否相同。存两个独立累加值及长度，不把可能带姓名或单号的查询串再复制进分页状态。
export function pageQuery(query: string): string {
  let a = 0;
  let b = 0;
  for (let i = 0; i < query.length; i++) {
    a = (Math.imul(a, 31) + query.charCodeAt(i)) >>> 0;
    b = (Math.imul(b, 101) + query.charCodeAt(i)) >>> 0;
  }
  return [query.length, a, b].join('.');
}

export interface PagePosition { query: string; page: number }

export function pageToRestore(position: PagePosition, query: string) {
  return position.query === pageQuery(query) && Number.isSafeInteger(position.page) && position.page > 0
    ? position.page : 1;
}
