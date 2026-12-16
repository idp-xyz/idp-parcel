import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { linesOf, splitPicked, withOwnLines, withPicked } from './picked-lines';

test('方式多行文本一行一项：去首尾空白、空行不算项、不去重（重复由服务端答）', () => {
  deepEqual(linesOf('METHOD/in-person\n  METHOD/locker  \n\nMETHOD/in-person\r\n'), [
    'METHOD/in-person',
    'METHOD/locker',
    'METHOD/in-person',
  ]);
  deepEqual(linesOf(''), []);
});

test('勾选与自己写的落在同一段文本上：勾选按候选次序，自己写的排在后面、逐行原样', () => {
  const offered = ['SYN-A', 'SYN-B', 'SYN-C'];
  const text = withPicked(withPicked('门卫代收', offered, 'SYN-C', true), offered, 'SYN-A', true);
  equal(text, 'SYN-A\nSYN-C\n门卫代收');
  deepEqual(splitPicked(text, offered), { picked: ['SYN-A', 'SYN-C'], ownText: '门卫代收' });
  equal(withPicked(text, offered, 'SYN-C', false), 'SYN-A\n门卫代收');
  const typing = withOwnLines(text, offered, '门卫代收\n');
  equal(splitPicked(typing, offered).ownText, '门卫代收\n', '刚敲的回车不能被整理掉');
  equal(withOwnLines('SYN-A\n门卫代收', offered, ''), 'SYN-A');
  deepEqual(splitPicked('', offered), { picked: [], ownText: '' });
  equal(withPicked('', offered, 'SYN-A', false), '', '什么都没勾时整节仍算没声明');
});
