import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { formFieldLabels, notAcceptedTail, notAcceptedWords, outcomeTechnicalRows, withNotAcceptedTail } from './answer-rows';

test('登记答复的码三格：答复码必在，理由码与在等的原因码缺席时留空', () => {
  deepEqual(outcomeTechnicalRows('REGISTERED'), [
    { label: '答复码', value: 'REGISTERED' },
    { label: '拒绝理由码', value: '' },
    { label: '在等的原因码', value: '' },
  ]);
  deepEqual(outcomeTechnicalRows('REFUSED', 'VERSION_NOT_OVERWRITABLE', 'WAITING_FOR_X').map((row) => row.value), [
    'REFUSED',
    'VERSION_NOT_OVERWRITABLE',
    'WAITING_FOR_X',
  ]);
});

test('未受理带了哪一格、原话或细节就说出来，格名按表单上的名字；都没带不摆；别的答复码不管', () => {
  const labels = { charge: '要确认的费用' };
  equal(notAcceptedWords({ outcome: 'SOURCE_NOT_ACCEPTED', field: 'charge' }, labels), '不成立的那一格：要确认的费用');
  equal(notAcceptedWords({ outcome: 'INPUT_NOT_ACCEPTED', field: 'segment', refusal: 'SYN 原话' }), '不成立的那一格：segment；服务端说：SYN 原话');
  equal(notAcceptedWords({ outcome: 'INPUT_NOT_ACCEPTED', detail: 'SYN_DETAIL' }), '细节：SYN_DETAIL');
  equal(notAcceptedWords({ outcome: 'INPUT_NOT_ACCEPTED', detail: 'SYN_DETAIL' }, {}, true), undefined);
  equal(notAcceptedWords({ outcome: 'INPUT_NOT_ACCEPTED' }), undefined);
  equal(notAcceptedWords({ outcome: 'REGISTERED', field: 'charge' }), undefined);
});

test('未受理的补充句：原因在前、那一格按表单上的名字说，页面那句留作引子', () => {
  const body = { outcome: 'SOURCE_NOT_ACCEPTED', cause: '没填作废依据', field: 'basis' };
  equal(notAcceptedTail(body, { basis: '作废依据' }), '原因：没填作废依据；不成立的那一格：作废依据');
  equal(withNotAcceptedTail('没有作废。', body, { basis: '作废依据' }), '没有作废。原因：没填作废依据；不成立的那一格：作废依据。');
  // 没带原因与格名：只剩页面那句；不是未受理：不补。
  equal(withNotAcceptedTail('没有作废。', { outcome: 'SOURCE_NOT_ACCEPTED' }), '没有作废。');
  equal(notAcceptedTail({ outcome: 'STATEMENT_VOIDED', cause: '不该出现' }), undefined);
  deepEqual(formFieldLabels({ fields: [{ path: 'basis', label: '作废依据' }] }), { basis: '作废依据' });
  equal(formFieldLabels(undefined), undefined);
});
