import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { pageEmptyNote } from './list-conditions';

// Covers: 筛空时的那一句——页内筛空了要说翻页看看，读口答零行就只说没有匹配的。
test('只筛本页的条件把行筛空与读口答零行是两句话', () => {
  equal(pageEmptyNote('账单', 5), '这一页上没有匹配的账单；只筛本页的条件不看其余几页，翻页看看');
  equal(pageEmptyNote('账单', 0), '没有匹配的账单');
});
