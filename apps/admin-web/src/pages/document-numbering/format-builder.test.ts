import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  cleanFixedText,
  formatPartsOf,
  hasSequence,
  sequenceDigitsOf,
  templateOfParts,
  withPartAdded,
  withPartChanged,
  withPartMoved,
  withPartRemoved,
  type FormatPart,
} from './format-builder';

// Covers: 逐段搭格式——模板拆成段再拼回原样；搭建器不会造的部件原样留着。
test('模板拆成几段，再拼回去一字不差', () => {
  deepEqual(formatPartsOf('IDP{yyyy}{mm}{dd}{seq:6}'), [
    { kind: 'text', text: 'IDP' },
    { kind: 'date', token: 'yyyy' },
    { kind: 'date', token: 'mm' },
    { kind: 'date', token: 'dd' },
    { kind: 'sequence', scrambled: false, digits: 6 },
  ]);
  deepEqual(formatPartsOf('{yy}-{q}-{seqx}'), [
    { kind: 'date', token: 'yy' },
    { kind: 'text', text: '-' },
    { kind: 'date', token: 'q' },
    { kind: 'text', text: '-' },
    { kind: 'sequence', scrambled: true, digits: null },
  ]);
  deepEqual(formatPartsOf(''), []);
  for (const template of [
    'IDP{yyyy}{mm}{dd}{seq:6}',
    'STMT-{yyyy}{mm}-{seq:5}',
    'EX-{yyyy}{mm}{dd}-{seq:4}',
    '{seq}',
    'A{hh}{mi}-{rand:4}-{seq36:5}{check}',
    'X{seqx:8}Y',
  ]) {
    equal(templateOfParts(formatPartsOf(template)), template);
  }
  // 时分、随机数、字母数字流水、校验位不是搭建器会造的段，原样留着。
  deepEqual(
    formatPartsOf('A{hh}-{rand:4}{seq36:5}').filter((part) => part.kind === 'other'),
    [
      { kind: 'other', raw: '{hh}' },
      { kind: 'other', raw: '{rand:4}' },
      { kind: 'other', raw: '{seq36:5}' },
    ],
  );
});

// Covers: 加一段的落点——流水收尾时新段排到它前面；流水本身与流水不在末尾时排到末尾。
test('流水在最后时，新加的文字与日期排到它前面', () => {
  const parts = formatPartsOf('P{seq:5}');
  equal(templateOfParts(withPartAdded(parts, { kind: 'date', token: 'yyyy' })), 'P{yyyy}{seq:5}');
  equal(templateOfParts(withPartAdded(parts, { kind: 'text', text: '-' })), 'P-{seq:5}');
  equal(templateOfParts(withPartAdded(formatPartsOf('{seq:5}-P'), { kind: 'date', token: 'mm' })), '{seq:5}-P{mm}');
  const none = formatPartsOf('P{yyyy}');
  equal(hasSequence(none), false);
  const added = withPartAdded(none, { kind: 'sequence', scrambled: false, digits: 5 });
  equal(templateOfParts(added), 'P{yyyy}{seq:5}');
  equal(hasSequence(added), true);
});

// Covers: 改一段、删一段、挪一段；挪到头挪不动。
test('改、删、挪都只动那一段', () => {
  const parts = formatPartsOf('P{yyyy}{mm}-{seq:5}');
  equal(templateOfParts(withPartChanged(parts, 1, { kind: 'date', token: 'yy' })), 'P{yy}{mm}-{seq:5}');
  equal(templateOfParts(withPartChanged(parts, 4, { kind: 'sequence', scrambled: true, digits: 6 })), 'P{yyyy}{mm}-{seqx:6}');
  equal(templateOfParts(withPartRemoved(parts, 2)), 'P{yyyy}-{seq:5}');
  equal(templateOfParts(withPartMoved(parts, 0, 1)), '{yyyy}P{mm}-{seq:5}');
  equal(templateOfParts(withPartMoved(parts, 4, -1)), 'P{yyyy}{mm}{seq:5}-');
  equal(templateOfParts(withPartMoved(parts, 0, -1)), 'P{yyyy}{mm}-{seq:5}');
  equal(templateOfParts(withPartMoved(parts, 4, 1)), 'P{yyyy}{mm}-{seq:5}');
  // 清空的固定文字不在模板里占位置。
  const emptied: FormatPart[] = withPartChanged(parts, 3, { kind: 'text', text: '' });
  equal(templateOfParts(emptied), 'P{yyyy}{mm}{seq:5}');
});

// Covers: 固定文字不收花括号；位数框空着即不写位数，其余夹进一到十二。
test('固定文字去掉花括号，位数夹进范围', () => {
  equal(cleanFixedText('AB{yyyy}-'), 'AByyyy-');
  equal(sequenceDigitsOf(''), null);
  equal(sequenceDigitsOf('  '), null);
  equal(sequenceDigitsOf('abc'), null);
  equal(sequenceDigitsOf('6'), 6);
  equal(sequenceDigitsOf('0'), 1);
  equal(sequenceDigitsOf('40'), 12);
  equal(sequenceDigitsOf('5.9'), 5);
});
