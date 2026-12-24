// 贴进来的一串号认成哪几条。纯函数，node:test 直接钉。

/** 从表格、邮件里贴来的：换行、制表符、空格、逗号、顿号、分号都当隔开。大小写不分，同一个号贴两遍算一次。 */
export function matchNumbers(text: string, options: readonly { value: string; numbers: readonly string[] }[]): { found: string[]; unknown: string[] } {
  const by = new Map<string, string[]>();
  for (const { value, numbers } of options) for (const number of new Set(numbers.map((each) => each.trim().toUpperCase()).filter(Boolean))) by.set(number, [...(by.get(number) ?? []), value]);
  const found = new Set<string>();
  const unknown = new Map<string, string>();
  for (const typed of text.split(/[\s,，、;；]+/).filter(Boolean)) {
    const hit = by.get(typed.toUpperCase());
    // 同一个号对上了两条，说不清是哪一条：不替人勾。
    if (hit?.length === 1) found.add(hit[0]);
    else unknown.set(typed.toUpperCase(), typed);
  }
  return { found: [...found], unknown: [...unknown.values()] };
}
