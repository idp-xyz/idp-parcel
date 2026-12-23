// Covers: 填着的时候同事先改了同一条——我没动的格跟着最新的走，我改过的留着。
import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { rebaseDraft } from './rebase-draft';

test('没动的格换成最新的，改过的留着', () => {
  const opened = { name: 'SYN-渠道', carrier: '', basis: '', revision: '2' };
  deepEqual(rebaseDraft(opened, { ...opened, carrier: 'SYN-C', basis: 'SYN-DOC' }, { name: 'SYN-渠道新名', carrier: '', basis: '', revision: '3' }), { name: 'SYN-渠道新名', carrier: 'SYN-C', basis: 'SYN-DOC', revision: '3' });
  deepEqual(rebaseDraft(opened, opened, { ...opened, revision: '3' }), { ...opened, revision: '3' });
});

test('两个人改了同一格，留我填的', () => {
  const opened = { name: 'SYN-渠道', revision: '2' };
  deepEqual(rebaseDraft(opened, { ...opened, name: 'SYN-我改的' }, { name: 'SYN-同事改的', revision: '3' }), { name: 'SYN-我改的', revision: '3' });
});
