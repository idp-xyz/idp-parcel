// 词表没收录的码怎么上屏。

/** 词表没收录的码原样示码，不猜词——封闭集扩了、页面还没跟上时如实露码。 */
export function labelOf(table: Record<string, string>, code: string): string {
  return table[code] ?? code;
}
