import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { matchNumbers } from './pasted-numbers';

const options = [
  { value: 'A', numbers: ['SYN-BOX-1', 'P-A'] },
  { value: 'B', numbers: ['SYN-BOX-2', 'P-B', 'SAME'] },
  { value: 'C', numbers: ['', 'P-C', 'SAME'] },
];

test('贴进来的一串号：各种隔法都认、大小写不分、贴重的算一次，几个号都叫得出的是同一条', () => {
  deepEqual(matchNumbers('syn-box-1\nP-B，SYN-BOX-2\t P-A、', options), { found: ['A', 'B'], unknown: [] });
});

test('认不出的点名；一个号对上两条的不替人勾，也点名', () => {
  deepEqual(matchNumbers('SYN-BOX-9 same P-C syn-box-9', options), { found: ['C'], unknown: ['syn-box-9', 'same'] });
  deepEqual(matchNumbers('  ', options), { found: [], unknown: [] });
  deepEqual(matchNumbers('same P-C NOPE', options, true), { found: [...new Set([...options.filter(({ numbers }) => numbers.some((each) => each.toUpperCase() === 'SAME')).map(({ value }) => value), 'C'])], unknown: ['NOPE'] });
});
