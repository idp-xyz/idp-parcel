import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { versionedCodeText } from './route-selection';

test('不是「编码@版本」拼法的引用原样交回', () => {
  equal(versionedCodeText('SYN-CAND-1'), 'SYN-CAND-1');
  equal(versionedCodeText('SYN-LINE-1@'), 'SYN-LINE-1@');
  equal(versionedCodeText('SYN-CAND@north'), 'SYN-CAND@north');
  equal(versionedCodeText('SYN-LINE-1@12'), 'SYN-LINE-1（第 12 版）');
});
