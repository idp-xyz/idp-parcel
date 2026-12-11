import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { knownScopes, scopeNamesOf, scopeNamingOf, scopeText } from './scope-names';

const names = scopeNamesOf([{ scope: 'SYN-SCOPE/ops@v1', name: '运营决定 第一版', note: '', namedBy: 'OPERATOR/syn#a', namedAt: '2026-12-11T08:00:00Z' }]);

// Covers: 有名字的范围写成「名字（引用）」，没起名的照旧只有引用；页上列范围时去重、按出现次序，起过名没用着的排最后。
test('范围的写法与列法', () => {
  equal(scopeText(names, 'SYN-SCOPE/ops@v1'), '运营决定 第一版（SYN-SCOPE/ops@v1）');
  equal(scopeText(names, 'SYN-SCOPE/ops@v2'), 'SYN-SCOPE/ops@v2');
  deepEqual(knownScopes(names, ['SYN-SCOPE/intake@v1', undefined, ''], ['SYN-SCOPE/intake@v1', 'SYN-SCOPE/ops@v2']), [
    'SYN-SCOPE/intake@v1',
    'SYN-SCOPE/ops@v2',
    'SYN-SCOPE/ops@v1',
  ]);
});

// Covers: 起名要有范围编号与名称，名称与说明各有长度上限；范围引用原样送，名称与说明去首尾空白。
test('起名的载荷', () => {
  const built = scopeNamingOf({ scope: 'SYN-SCOPE/ops@v2', name: ' 运营决定 第二版 ', note: ' 加入退货处置 ' });
  ok('payload' in built);
  deepEqual(built.payload, { scope: 'SYN-SCOPE/ops@v2', name: '运营决定 第二版', note: '加入退货处置' });
  ok('problem' in scopeNamingOf({ scope: ' ', name: '名', note: '' }));
  ok('problem' in scopeNamingOf({ scope: 'SYN-SCOPE/ops@v2', name: ' ', note: '' }));
  ok('problem' in scopeNamingOf({ scope: 'SYN-SCOPE/ops@v2', name: '名'.repeat(41), note: '' }));
  ok('problem' in scopeNamingOf({ scope: 'SYN-SCOPE/ops@v2', name: '名', note: '说'.repeat(201) }));
});
