import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { scopeOptionsOf, scopeRegistrationNote, scopeRegistrationProblem } from './scope-picker';

test('候选显叫法在前、编号在后，按编号排；值是编号', () => {
  deepEqual(
    scopeOptionsOf([
      { scope: 'SCOPE-TRUNK', name: '干线运输' },
      { scope: 'SCOPE-PARCEL', name: '跨境小包' },
    ]),
    [
      { value: 'SCOPE-PARCEL', label: '跨境小包 · SCOPE-PARCEL' },
      { value: 'SCOPE-TRUNK', label: '干线运输 · SCOPE-TRUNK' },
    ],
  );
});

test('新登记范围：两格都要填，说得出差哪一格；编号里不许有空格', () => {
  equal(scopeRegistrationProblem({ scope: '', name: '' }), '范围编号和叫法都要填。');
  equal(scopeRegistrationProblem({ scope: ' ', name: '跨境小包' }), '还差范围编号。');
  equal(scopeRegistrationProblem({ scope: 'SCOPE-PARCEL', name: '  ' }), '还差叫法。');
  equal(scopeRegistrationProblem({ scope: 'SCOPE PARCEL', name: '跨境小包' }), '范围编号里不能有空格。');
  equal(scopeRegistrationProblem({ scope: ' SCOPE-PARCEL ', name: ' 跨境小包 ' }), null);
});

test('登记的答复：登上、已有同名、已有另一个叫法都能选上这个编号，话各不相同；不认识的答复不算', () => {
  const draft = { scope: 'SCOPE-PARCEL', name: '跨境小包' };
  equal(scopeRegistrationNote('SAVED', draft).done, true);
  equal(scopeRegistrationNote('ALREADY_REGISTERED', draft).done, true);
  const conflict = scopeRegistrationNote('CONTENT_CONFLICT', draft);
  equal(conflict.done, true);
  equal(conflict.text.includes('没有改'), true);
  const unknown = scopeRegistrationNote('NOT_FOUND', draft);
  equal(unknown.done, false);
  equal(unknown.text.includes('NOT_FOUND'), true);
});
