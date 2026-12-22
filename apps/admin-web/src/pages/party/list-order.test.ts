import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { catalogueSortOf, matchesSearch, sortableOr } from './list-order';

// Covers: 搜索是包含匹配、不分大小写；空白搜索不筛；可选格按空串参与，名称未知的行不抛也不因此命中。
test('搜索包含匹配、空白不筛、可选格按空串参与', () => {
  deepEqual(matchesSearch('le-0', ['SYN-LE-01', undefined]), true);
  deepEqual(matchesSearch('   ', [undefined]), true);
  deepEqual(matchesSearch('x', [undefined, '']), false);
});

// Covers: 表头排序编成读口的 sort——只认对照里点了名的列，倒序带 `-`；编出来正是读口缺省序时不写（交 undefined），不在对照里的列
// 也交 undefined；原型链上的同名成员不被当成列。
test('catalogueSortOf 只下推读口点了名的维', () => {
  const columns = { 'effective-from': 'effectiveFrom', 'registered-at': 'registeredAt' };
  equal(catalogueSortOf({ key: 'effective-from', dir: 1 }, columns, '-registeredAt'), 'effectiveFrom');
  equal(catalogueSortOf({ key: 'effective-from', dir: -1 }, columns, '-registeredAt'), '-effectiveFrom');
  equal(catalogueSortOf({ key: 'registered-at', dir: -1 }, columns, '-registeredAt'), undefined);
  equal(catalogueSortOf({ key: 'registered-at', dir: -1 }, columns), '-registeredAt');
  equal(catalogueSortOf({ key: 'party-name', dir: 1 }, columns, '-registeredAt'), undefined);
  equal(catalogueSortOf({ key: 'toString', dir: 1 }, columns, '-registeredAt'), undefined);
});

// Covers: 记下的排序落在不可排的列上退回缺省序；可排的照旧。
test('sortableOr 不可排的列退回缺省序', () => {
  const columns = { 'registered-at': 'registeredAt' };
  const fallback = { key: 'registered-at', dir: -1 } as const;
  deepEqual(sortableOr({ key: 'party-name', dir: 1 }, columns, fallback), fallback);
  deepEqual(sortableOr({ key: 'registered-at', dir: 1 }, columns, fallback), { key: 'registered-at', dir: 1 });
});
