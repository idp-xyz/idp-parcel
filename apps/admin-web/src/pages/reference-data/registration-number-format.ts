// 注册号格式的页面纯逻辑：把格式逐段搭出来（不必手写正则），以及把册上的正则读成人话。node:test 钉着。
//
// 登记口收的、册上存的始终是一条正则（服务端按整串匹配）。这里只在页面这一侧多做两件事：填表的人按「几位数字、
// 几位字母、固定文字」一段段搭，页面替他写成正则；册上已有的正则，凡是这种一段接一段的写法，都读回成「18 位：…」
// 这样的一句。读不成的（带分组、通配符的）不硬读，页面照旧把正则本身摆出来。

/**
 * 一段的种类：数字、大写字母、数字或大写字母、固定文字。OTHER 与 CHOICE 是读回时才有的：别的字符集（如只许部分字母），
 * 与几个固定写法里取一个（英国 EORI 的「GB」或「XI」）；搭的时候没有这两种。
 */
export type FormatSegmentKind = 'DIGITS' | 'UPPER' | 'UPPER_DIGITS' | 'LITERAL' | 'OTHER' | 'CHOICE';

export interface FormatSegment {
  kind: FormatSegmentKind;
  /** 这一段几位：最少与最多，相等即固定位数。固定文字的位数就是它的字数。 */
  min: number;
  max: number;
  /** 固定文字的内容；OTHER 时是原来的字符集写法（方括号里的那一段），CHOICE 时是用「|」隔开的几个写法。 */
  text?: string;
}

/** 搭的时候能选的三种字符，加固定文字。 */
export const buildableKinds = ['DIGITS', 'UPPER', 'UPPER_DIGITS', 'LITERAL'] as const satisfies readonly FormatSegmentKind[];

export const segmentKindWords: Readonly<Record<FormatSegmentKind, string>> = {
  DIGITS: '数字',
  UPPER: '大写字母',
  UPPER_DIGITS: '数字或大写字母',
  LITERAL: '固定文字',
  OTHER: '指定字符',
  CHOICE: '几个写法之一',
};

const classOfKind: Readonly<Record<string, string>> = { DIGITS: '[0-9]', UPPER: '[A-Z]', UPPER_DIGITS: '[0-9A-Z]' };

/** 一段位数的上限：注册号没有这么长的，填大了多半是手滑。 */
export const SEGMENT_LENGTH_LIMIT = 40;

function escapeLiteral(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

/** 这几段哪里还不行；都行交回 null。 */
export function segmentsProblem(segments: readonly FormatSegment[]): string | null {
  if (segments.length === 0) return '至少搭一段。';
  for (const [index, segment] of segments.entries()) {
    const where = `第 ${index + 1} 段`;
    if (segment.kind === 'LITERAL') {
      if ((segment.text ?? '') === '') return `${where}的固定文字还空着。`;
      if (/\s/.test(segment.text ?? '')) return `${where}的固定文字里不能有空格。`;
      continue;
    }
    if (segment.kind === 'OTHER' || segment.kind === 'CHOICE') return `${where}逐段搭不出来，请改用正则。`;
    if (!Number.isInteger(segment.min) || !Number.isInteger(segment.max) || segment.min < 1) return `${where}的位数要填正整数。`;
    if (segment.max < segment.min) return `${where}的最多位数不能比最少位数小。`;
    if (segment.max > SEGMENT_LENGTH_LIMIT) return `${where}最多 ${SEGMENT_LENGTH_LIMIT} 位。`;
  }
  return null;
}

/** 几段 → 正则。调用前先过 segmentsProblem；这里不再查。 */
export function patternOfSegments(segments: readonly FormatSegment[]): string {
  return segments
    .map((segment) => {
      if (segment.kind === 'LITERAL') return escapeLiteral(segment.text ?? '');
      if (segment.kind === 'CHOICE') return `(${segment.text ?? ''})`;
      const body = segment.kind === 'OTHER' ? `[${segment.text ?? ''}]` : classOfKind[segment.kind];
      if (segment.min === 1 && segment.max === 1) return body;
      return segment.min === segment.max ? `${body}{${segment.min}}` : `${body}{${segment.min},${segment.max}}`;
    })
    .join('');
}

/** 字符集（方括号里的那一段）是哪一种。只许部分字母的（统一社会信用代码不用 I、O、Z、S、V）归 OTHER，原样留着。 */
function kindOfClass(body: string): FormatSegmentKind {
  if (body === '0-9') return 'DIGITS';
  if (body === 'A-Z') return 'UPPER';
  if (body === '0-9A-Z' || body === 'A-Z0-9') return 'UPPER_DIGITS';
  return 'OTHER';
}

/** 一段接一段的正则 → 几段；带分组、通配符、选择的读不成，交回 null。 */
function segmentsOfSequence(pattern: string): FormatSegment[] | null {
  const segments: FormatSegment[] = [];
  let position = 0;
  const pushLiteral = (character: string) => {
    const last = segments[segments.length - 1];
    if (last?.kind === 'LITERAL') {
      last.text = `${last.text ?? ''}${character}`;
      last.min += 1;
      last.max += 1;
    } else {
      segments.push({ kind: 'LITERAL', min: 1, max: 1, text: character });
    }
  };
  while (position < pattern.length) {
    const character = pattern[position];
    if (character === '[') {
      const close = pattern.indexOf(']', position + 1);
      if (close < 0) return null;
      const body = pattern.slice(position + 1, close);
      if (body === '' || body.startsWith('^') || body.includes('\\') || body.includes('[')) return null;
      position = close + 1;
      let min = 1;
      let max = 1;
      const quantifier = /^\{(\d+)(?:,(\d+))?\}/.exec(pattern.slice(position));
      if (quantifier) {
        min = Number(quantifier[1]);
        max = quantifier[2] === undefined ? min : Number(quantifier[2]);
        position += quantifier[0].length;
      }
      if (min < 1 || max < min) return null;
      segments.push({ kind: kindOfClass(body), min, max, ...(kindOfClass(body) === 'OTHER' ? { text: body } : {}) });
      continue;
    }
    if (character === '(') {
      // 只认「几个固定写法里取一个」这一种括号：里面是用「|」隔开的字母数字，后面不带量词。
      const group = /^\(([A-Za-z0-9]+(?:\|[A-Za-z0-9]+)+)\)(?![?*+{])/.exec(pattern.slice(position));
      if (!group) return null;
      const lengths = group[1].split('|').map((option) => option.length);
      segments.push({ kind: 'CHOICE', min: Math.min(...lengths), max: Math.max(...lengths), text: group[1] });
      position += group[0].length;
      continue;
    }
    if (character === '\\') {
      const escaped = pattern[position + 1];
      // 只认转义的标点（\. \- \/）；\d \w 之类是另一种写法的字符集，不在这里猜。
      if (escaped === undefined || /[A-Za-z0-9]/.test(escaped)) return null;
      pushLiteral(escaped);
      position += 2;
      continue;
    }
    if (/[A-Za-z0-9 _/:#-]/.test(character)) {
      pushLiteral(character);
      position += 1;
      continue;
    }
    return null;
  }
  return segments.length === 0 ? null : segments;
}

/** 按顶层的「|」拆成几种写法；括号里的「|」不算顶层。 */
function alternativesOf(pattern: string): string[] | null {
  const parts: string[] = [];
  let current = '';
  let inClass = false;
  let depth = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '\\') {
      current += character + (pattern[index + 1] ?? '');
      index += 1;
    } else if (character === '[') {
      inClass = true;
      current += character;
    } else if (character === ']') {
      inClass = false;
      current += character;
    } else if ((character === '(' || character === ')') && !inClass) {
      depth += character === '(' ? 1 : -1;
      current += character;
    } else if (character === '|' && !inClass && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += character;
    }
  }
  parts.push(current);
  return parts.some((part) => part === '') ? null : parts;
}

/**
 * 册上的正则能不能回到「逐段搭」里接着改：只有一种写法，且每段都是搭得出来的那几种。能就交回几段，不能交回 null
 * （页面留在正则那一栏）。
 */
export function buildableSegmentsOf(pattern: string): FormatSegment[] | null {
  const alternatives = alternativesOf(pattern.trim());
  if (alternatives === null || alternatives.length !== 1) return null;
  const segments = segmentsOfSequence(alternatives[0]);
  if (segments === null || segments.some((segment) => segment.kind === 'OTHER' || segment.kind === 'CHOICE')) return null;
  return segments;
}

function lengthWords(min: number, max: number): string {
  return min === max ? `${min} 位` : `${min} 至 ${max} 位`;
}

function segmentWords(segment: FormatSegment): string {
  // 单独一个空格写成「固定「 」」没人看得出来。
  if (segment.kind === 'LITERAL') return segment.text === ' ' ? '一个空格' : `固定「${segment.text ?? ''}」`;
  if (segment.kind === 'CHOICE') return (segment.text ?? '').split('|').map((option) => `「${option}」`).join('或');
  if (segment.kind === 'OTHER') {
    const body = segment.text ?? '';
    const hasDigits = /[0-9]/.test(body);
    const hasUpper = /[A-Z]/.test(body);
    // 只有三五个候选字符时直接点名（新加坡 UEN 的首位只许 R、S、T），比「指定字符」有用。
    if (!body.includes('-') && body.length <= 6) return `${lengthWords(segment.min, segment.max)}（${[...body].join('、')} 之一）`;
    // 只是一段大写字母时把两头点出来（卢森堡登记号的分部字母只到 O）。
    const span = /^([A-Z])-([A-Z])$/.exec(body);
    if (span !== null) return `${lengthWords(segment.min, segment.max)}大写字母（${span[1]} 至 ${span[2]}）`;
    // 小写字母（奥地利公司登记号的校验字母）与带变音符的大写字母（德国登记法院的地点标记）各有其名，别的才归「指定字符」。
    const kind =
      body === 'a-z'
        ? '小写字母'
        : body === 'A-Za-z0-9'
          ? '字母或数字'
          : /^A-Z[^\x00-\x7F]+$/.test(body)
            ? '大写字母'
            : hasDigits && hasUpper
              ? '数字或部分大写字母'
              : hasUpper
                ? '部分大写字母'
                : hasDigits
                  ? '部分数字'
                  : segmentKindWords.OTHER;
    return `${lengthWords(segment.min, segment.max)}${kind}`;
  }
  return `${lengthWords(segment.min, segment.max)}${segmentKindWords[segment.kind]}`;
}

function describeSequence(segments: readonly FormatSegment[]): { min: number; max: number; words: string } {
  const min = segments.reduce((sum, segment) => sum + segment.min, 0);
  const max = segments.reduce((sum, segment) => sum + segment.max, 0);
  if (segments.length === 1 && segments[0].kind !== 'LITERAL') return { min, max, words: segmentWords(segments[0]) };
  return { min, max, words: `共 ${lengthWords(min, max)}：${segments.map(segmentWords).join('，')}` };
}

export interface FormatWords {
  /** 列表上用的短句：「18 位」「9 至 10 位，3 种写法」。 */
  short: string;
  /** 详情里用的整句，每种写法一条。 */
  lines: string[];
}

/** 把册上的正则读成人话；读不成（带分组、通配符）交回 null，页面照旧摆正则。 */
export function formatWordsOf(pattern: string): FormatWords | null {
  const alternatives = alternativesOf(pattern.trim());
  if (alternatives === null) return null;
  const described: { min: number; max: number; words: string }[] = [];
  for (const alternative of alternatives) {
    const segments = segmentsOfSequence(alternative);
    if (segments === null) return null;
    described.push(describeSequence(segments));
  }
  const min = Math.min(...described.map((entry) => entry.min));
  const max = Math.max(...described.map((entry) => entry.max));
  const short = described.length === 1 ? lengthWords(min, max) : `${lengthWords(min, max)}，${described.length} 种写法`;
  return { short, lines: described.map((entry) => entry.words) };
}

/** 新加一段时的缺省：八位数字，最常见的那一种。 */
export function newSegment(kind: FormatSegmentKind = 'DIGITS'): FormatSegment {
  return kind === 'LITERAL' ? { kind, min: 0, max: 0, text: '' } : { kind, min: 8, max: 8 };
}

/** 列表上「格式」一格：只有一种写法且一句话说得完的写整句（「10 位数字」），否则写短句；读不成人话的交回 null。 */
export function formatListWords(pattern: string): string | null {
  const words = formatWordsOf(pattern);
  if (words === null) return null;
  return words.lines.length === 1 && words.lines[0].length <= 24 ? words.lines[0] : words.short;
}

/** 一条格式放得进来的号是什么形状：最短最长各几位、是不是只有数字。几种写法的取并。读不成的交回 null。 */
export interface FormatShape {
  min: number;
  max: number;
  digitsOnly: boolean;
}

export function formatShapeOf(pattern: string): FormatShape | null {
  const alternatives = alternativesOf(pattern.trim());
  if (alternatives === null) return null;
  let shape: FormatShape | null = null;
  for (const alternative of alternatives) {
    const segments = segmentsOfSequence(alternative);
    if (segments === null) return null;
    const min = segments.reduce((sum, segment) => sum + segment.min, 0);
    const max = segments.reduce((sum, segment) => sum + segment.max, 0);
    const digitsOnly = segments.every(
      (segment) => segment.kind === 'DIGITS' || ((segment.kind === 'LITERAL' || segment.kind === 'CHOICE') && /^[0-9|]+$/.test(segment.text ?? '')),
    );
    shape = shape === null ? { min, max, digitsOnly } : { min: Math.min(shape.min, min), max: Math.max(shape.max, max), digitsOnly: shape.digitsOnly && digitsOnly };
  }
  return shape;
}
