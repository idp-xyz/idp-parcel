import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import {
  buildableSegmentsOf,
  formatWordsOf,
  newSegment,
  patternOfSegments,
  segmentsProblem,
  type FormatSegment,
} from './registration-number-format';

const digits = (min: number, max = min): FormatSegment => ({ kind: 'DIGITS', min, max });
const upper = (min: number, max = min): FormatSegment => ({ kind: 'UPPER', min, max });
const literal = (text: string): FormatSegment => ({ kind: 'LITERAL', min: text.length, max: text.length, text });

// Covers: 逐段搭 → 正则。固定位数写 {n}，范围写 {n,m}，一位不写量词；固定文字里的正则元字符要转义。
test('几段搭成一条正则', () => {
  equal(patternOfSegments([digits(8)]), '[0-9]{8}');
  equal(patternOfSegments([digits(2), literal('-'), digits(7)]), '[0-9]{2}\\-[0-9]{7}');
  equal(patternOfSegments([literal('GB'), digits(9, 12)]), 'GB[0-9]{9,12}');
  equal(patternOfSegments([{ kind: 'UPPER_DIGITS', min: 1, max: 1 }, upper(2)]), '[0-9A-Z][A-Z]{2}');
  equal(patternOfSegments([literal('CHE.'), digits(9)]), 'CHE\\.[0-9]{9}');
});

// Covers: 搭出来的正则与手写的同一个意思——拿真号试得过，差一位试不过。
test('搭出来的正则按整串匹配真号', () => {
  const pattern = new RegExp(`^(?:${patternOfSegments([digits(2), literal('-'), digits(7)])})$`);
  ok(pattern.test('12-3456789'));
  ok(!pattern.test('123456789'));
  ok(!pattern.test('12-34567890'));
});

test('搭的时候哪里不行说得出来', () => {
  equal(segmentsProblem([]), '至少搭一段。');
  equal(segmentsProblem([digits(8)]), null);
  equal(segmentsProblem([literal('')]), '第 1 段的固定文字还空着。');
  equal(segmentsProblem([digits(0)]), '第 1 段的位数要填正整数。');
  equal(segmentsProblem([digits(8), digits(5, 3)]), '第 2 段的最多位数不能比最少位数小。');
  equal(segmentsProblem([digits(41)]), '第 1 段最多 40 位。');
  equal(segmentsProblem([newSegment('LITERAL')]), '第 1 段的固定文字还空着。');
  deepEqual(newSegment(), digits(8));
});

// Covers: 册上的正则回到逐段搭——搭得出来的原样读回（搭 → 读 → 搭不变）；带选择、指定字符集、分组的回不去。
test('册上的正则能回到逐段搭的才回', () => {
  for (const segments of [[digits(8)], [digits(2), literal('-'), digits(7)], [literal('GB'), digits(9, 12)], [upper(1), digits(7), upper(1)]]) {
    deepEqual(buildableSegmentsOf(patternOfSegments(segments)), segments);
  }
  equal(buildableSegmentsOf('[0-9]{8}[A-Z]|[0-9]{9}[A-Z]'), null);
  equal(buildableSegmentsOf('[0-9A-HJ-NPQRTUWXY]{2}[0-9]{6}'), null);
  equal(buildableSegmentsOf('(GB)?[0-9]{9}'), null);
  equal(buildableSegmentsOf('(GB|XI)[0-9]{12}'), null);
  equal(buildableSegmentsOf('\\d{8}'), null);
  equal(buildableSegmentsOf('.+'), null);
});

// Covers: 把册上的正则读成人话——参考表里的几种真实写法都读得出来；读不成的不硬读。
test('正则读成人话', () => {
  deepEqual(formatWordsOf('[0-9]{10}'), { short: '10 位', lines: ['10 位数字'] });
  deepEqual(formatWordsOf('[0-9]{2}-[0-9]{7}'), { short: '10 位', lines: ['共 10 位：2 位数字，固定「-」，7 位数字'] });
  deepEqual(formatWordsOf('[0-9A-HJ-NPQRTUWXY]{2}[0-9]{6}[0-9A-HJ-NPQRTUWXY]{10}'), {
    short: '18 位',
    lines: ['共 18 位：2 位数字或部分大写字母，6 位数字，10 位数字或部分大写字母'],
  });
  deepEqual(formatWordsOf('[0-9]{8}[A-Z]|[0-9]{9}[A-Z]|[RST][0-9]{2}[A-Z]{2}[0-9]{4}[A-Z]'), {
    short: '9 至 10 位，3 种写法',
    lines: [
      '共 9 位：8 位数字，1 位大写字母',
      '共 10 位：9 位数字，1 位大写字母',
      '共 10 位：1 位（R、S、T 之一），2 位数字，2 位大写字母，4 位数字，1 位大写字母',
    ],
  });
  deepEqual(formatWordsOf('(GB|XI)[0-9]{12}'), { short: '14 位', lines: ['共 14 位：「GB」或「XI」，12 位数字'] });
  // 小写校验字母、空格、带变音符的大写字母都说得出来。
  deepEqual(formatWordsOf('[0-9]{1,6}[a-z]'), { short: '2 至 7 位', lines: ['共 2 至 7 位：1 至 6 位数字，1 位小写字母'] });
  deepEqual(formatWordsOf('(HRA|HRB) [0-9]{1,9} [A-ZÄÖÜ]{1,3}')?.lines, ['共 7 至 17 位：「HRA」或「HRB」，一个空格，1 至 9 位数字，一个空格，1 至 3 位大写字母']);
  deepEqual(formatWordsOf('[01][0-9]{9}')?.lines, ['共 10 位：1 位（0、1 之一），9 位数字']);
  deepEqual(formatWordsOf('[A-O][0-9]{1,7}')?.lines, ['共 2 至 8 位：1 位大写字母（A 至 O），1 至 7 位数字']);
  deepEqual(formatWordsOf('GB[0-9]{9}([0-9]{3})?'), null);
  deepEqual(formatWordsOf('.+'), null);
  deepEqual(formatWordsOf(''), null);
});
