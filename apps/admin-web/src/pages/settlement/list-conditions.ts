// 只筛本页的条件把行筛空时的那一句。纯函数，node:test 直接跑。

/** 只筛本页的条件把行筛空了，与读口答零行是两句话。 */
export function pageEmptyNote(subject: string, pageRows: number): string {
  return pageRows > 0 ? `这一页上没有匹配的${subject}；只筛本页的条件不看其余几页，翻页看看` : `没有匹配的${subject}`;
}
