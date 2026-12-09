import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { blockingItemLines } from './blocking-items';

test('挡着关闭的事项逐项成行，状态说中文，冲突带上相互矛盾的事实', () => {
  deepEqual(blockingItemLines(undefined), []);
  deepEqual(
    blockingItemLines([
      { obligation: '放行', scope: 'DU-1', state: 'UNRESOLVED', basis: '等放行回执' },
      { obligation: '税费', scope: 'DU-1', state: 'CONFLICT', basis: 'B', conflictsWith: ['F1', 'F2'] },
    ]),
    ['放行（DU-1）——未解决，依据 等放行回执', '税费（DU-1）——冲突，依据 B；相互矛盾：F1、F2'],
  );
});
