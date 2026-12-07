import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { revisionFollowingId } from './revision-suggestion';

const latest = new Map([
  ['SYN-A', 3],
  ['SYN-B', 1],
]);
const suggest = (id: string) => (latest.get(id.trim()) ?? 0) + 1;

test('序号空着时随编号逐字算出：册上没有的是 1，有的是最新一笔加一', () => {
  equal(revisionFollowingId({ id: '', revision: '' }, 'S', suggest), '1');
  equal(revisionFollowingId({ id: 'SYN-', revision: '1' }, 'SYN-A', suggest), '4');
  equal(revisionFollowingId({ id: 'SYN-A', revision: '4' }, 'SYN-AB', suggest), '1');
});

test('编号清空，跟着算的序号也清空', () => {
  equal(revisionFollowingId({ id: 'SYN-A', revision: '4' }, '', suggest), '');
});

test('人改过的序号不跟着编号变', () => {
  equal(revisionFollowingId({ id: 'SYN-A', revision: '7' }, 'SYN-B', suggest), '7');
});
