// 「改用新的编号格式」里逐段搭格式的模型（纯逻辑，node:test 钉着）。一份格式是从左到右的几段：固定文字、日期部件、
// 开立方的代码、流水号、校验位。人在界面上增删、换位、改每一段，这里把它们拼成平台库认的模板写法。
//
// 这里只**写**模板，不判它合不合法——合法与否仍只由预览口与登记口答（rows.ts 文件头说的同一条）。所以老格式或手写里
// 出现的、搭建器自己不会造的部件（时分秒、随机数、字母数字流水等）原样留作一段，不丢也不改写。

/** 搭建器会造的日期部件。 */
export type DateToken = 'yyyy' | 'yy' | 'mm' | 'dd' | 'q';

/** 随开立方取值的部件：法人、网点或仓、客户或货主。哪类单据能用哪几个由读口答。 */
export type ContextPartToken = 'le' | 'site' | 'owner';

export type FormatPart =
  | { kind: 'text'; text: string }
  | { kind: 'date'; token: DateToken }
  /** 开立时换成开立方的代码，流水也按它分开数。 */
  | { kind: 'context'; token: ContextPartToken }
  /** 校验位。用哪种算法不写在格式里，另记在规则版本上。 */
  | { kind: 'check' }
  /** digits 为 null 即不写位数：普通流水不补零，加扰流水取平台库的默认位数。 */
  | { kind: 'sequence'; scrambled: boolean; digits: number | null }
  /** 搭建器不会造的部件，带着花括号原样留着。 */
  | { kind: 'other'; raw: string };

// 与 rows.ts 的 tokenPattern 同形：只用来切分。
const tokenPattern = /\{([a-z0-9]+)(?::(\d+))?\}/g;

const dateTokenSet: ReadonlySet<string> = new Set<DateToken>(['yyyy', 'yy', 'mm', 'dd', 'q']);
const contextTokenSet: ReadonlySet<string> = new Set<ContextPartToken>(['le', 'site', 'owner']);

export const dateTokenOptions: readonly { value: DateToken; label: string }[] = [
  { value: 'yyyy', label: '年（四位，如 2026）' },
  { value: 'yy', label: '年（两位，如 26）' },
  { value: 'mm', label: '月（两位）' },
  { value: 'dd', label: '日（两位）' },
  { value: 'q', label: '季度（1 到 4）' },
];

export const MIN_SEQUENCE_DIGITS = 1;
export const MAX_SEQUENCE_DIGITS = 12;

function partOfToken(raw: string, name: string, width: string | undefined): FormatPart {
  if (dateTokenSet.has(name) && width === undefined) return { kind: 'date', token: name as DateToken };
  if (contextTokenSet.has(name) && width === undefined) return { kind: 'context', token: name as ContextPartToken };
  if (name === 'check' && width === undefined) return { kind: 'check' };
  if (name === 'seq' || name === 'seqx') {
    return { kind: 'sequence', scrambled: name === 'seqx', digits: width === undefined ? null : Number(width) };
  }
  return { kind: 'other', raw };
}

/** 把一份模板拆成几段。空模板答空数组。 */
export function formatPartsOf(template: string): FormatPart[] {
  const parts: FormatPart[] = [];
  let cursor = 0;
  for (const match of template.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ kind: 'text', text: template.slice(cursor, index) });
    parts.push(partOfToken(match[0], match[1], match[2]));
    cursor = index + match[0].length;
  }
  if (cursor < template.length) parts.push({ kind: 'text', text: template.slice(cursor) });
  return parts;
}

function templateOfPart(part: FormatPart): string {
  switch (part.kind) {
    case 'text':
      return part.text;
    case 'date':
    case 'context':
      return `{${part.token}}`;
    case 'check':
      return '{check}';
    case 'sequence': {
      const name = part.scrambled ? 'seqx' : 'seq';
      return part.digits === null ? `{${name}}` : `{${name}:${part.digits}}`;
    }
    case 'other':
      return part.raw;
  }
}

/** 把几段拼回模板。空的固定文字不占位置。 */
export function templateOfParts(parts: readonly FormatPart[]): string {
  return parts.map(templateOfPart).join('');
}

/** 固定文字里不收花括号：花括号是部件的写法，混进文字里会被当成部件。 */
export function cleanFixedText(text: string): string {
  return text.replace(/[{}]/g, '');
}

/** 位数框里的字落成位数：空着即不写位数，其余夹进允许的范围。 */
export function sequenceDigitsOf(input: string): number | null {
  if (input.trim() === '') return null;
  const digits = Math.trunc(Number(input));
  if (!Number.isFinite(digits)) return null;
  return Math.min(MAX_SEQUENCE_DIGITS, Math.max(MIN_SEQUENCE_DIGITS, digits));
}

export function hasSequence(parts: readonly FormatPart[]): boolean {
  return parts.some((part) => part.kind === 'sequence');
}

export function hasCheck(parts: readonly FormatPart[]): boolean {
  return parts.some((part) => part.kind === 'check');
}

export function hasContext(parts: readonly FormatPart[], token: ContextPartToken): boolean {
  return parts.some((part) => part.kind === 'context' && part.token === token);
}

/** 一份模板里有没有校验位。表单据此决定带不带校验位算法。 */
export function templateUsesCheck(template: string): boolean {
  return hasCheck(formatPartsOf(template));
}

/**
 * 加一段。号通常以流水收尾、校验位在流水之后：新加的文字、日期与开立方代码排到收尾的流水（和校验位）前面，免得人每
 * 加一段都要再挪一次；流水排到收尾的校验位前面；校验位总在最后。
 */
export function withPartAdded(parts: readonly FormatPart[], part: FormatPart): FormatPart[] {
  if (part.kind === 'check') return [...parts, part];
  let tail = parts.length;
  if (tail > 0 && parts[tail - 1].kind === 'check') tail -= 1;
  if (part.kind !== 'sequence' && tail > 0 && parts[tail - 1].kind === 'sequence') tail -= 1;
  return [...parts.slice(0, tail), part, ...parts.slice(tail)];
}

export function withPartChanged(parts: readonly FormatPart[], index: number, part: FormatPart): FormatPart[] {
  return parts.map((existing, at) => (at === index ? part : existing));
}

export function withPartRemoved(parts: readonly FormatPart[], index: number): FormatPart[] {
  return parts.filter((_, at) => at !== index);
}

/** 把一段往前（-1）或往后（+1）挪一位；挪不动时原样交回。 */
export function withPartMoved(parts: readonly FormatPart[], index: number, delta: -1 | 1): FormatPart[] {
  const target = index + delta;
  if (index < 0 || index >= parts.length || target < 0 || target >= parts.length) return [...parts];
  const next = [...parts];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** 每一段在界面上叫什么类型。 */
export function partKindLabel(part: FormatPart): string {
  switch (part.kind) {
    case 'text':
      return '固定文字';
    case 'date':
      return '日期';
    case 'context':
      return '开立方';
    case 'check':
      return '校验位';
    case 'sequence':
      return '流水号';
    case 'other':
      return '其他部件';
  }
}
