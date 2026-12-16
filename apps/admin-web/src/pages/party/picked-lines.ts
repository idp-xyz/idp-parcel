// 「从候选里勾几项，也可以自己写几行」这种格的文本：草稿里是一段多行文本、一行一项，勾选与自己写的都落在这一段上。交付方式与索赔
// 材料两处共用。只读写这一种输入格式，不裁门——重复的项与整张空由服务端答。
//
// 纯函数，node:test 直接跑。

/** 多行文本 → 一项一串：按行切、去首尾空白、空行不是项。 */
export function linesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/**
 * 多行文本拆成两半：在候选里的是勾上的，其余是自己写的。自己写的那半逐行原样留着（空行、行尾空白都在），人正在打字时
 * 不会被整理掉。
 */
export function splitPicked(text: string, offered: readonly string[]): { picked: string[]; ownText: string } {
  const lines = text === '' ? [] : text.split(/\r?\n/);
  const isOffered = (line: string) => offered.includes(line.trim());
  return { picked: lines.filter(isOffered).map((line) => line.trim()), ownText: lines.filter((line) => !isOffered(line)).join('\n') };
}

function joined(picked: readonly string[], ownText: string): string {
  return ownText === '' ? picked.join('\n') : [...picked, ownText].join('\n');
}

/** 勾上或去掉一种候选；勾上的按候选的次序排，自己写的排在后面。 */
export function withPicked(text: string, offered: readonly string[], item: string, on: boolean): string {
  const { picked, ownText } = splitPicked(text, offered);
  return joined(offered.filter((candidate) => (candidate === item ? on : picked.includes(candidate))), ownText);
}

/** 改自己写的那半，勾上的不动。 */
export function withOwnLines(text: string, offered: readonly string[], ownText: string): string {
  return joined(splitPicked(text, offered).picked, ownText);
}
