import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import {
  amountProblem,
  chargesOnStatement,
  disputedMinorOf,
  disputeLabel,
  disputeNumberAbsenceNote,
  openedAtProblem,
  localInputToInstant,
  newDisputeId,
  openDisputesOf,
  registrationAnswerText,
  resolutionAnswerText,
  textProblem,
} from './dispute-forms';
test('一张单上的费用取单自己的行；单不在册就没有可选的', () => {
  deepEqual(
    chargesOnStatement({ outcome: 'STATEMENT_LINES_LISTED', currency: 'CNY', lines: [{ charge: 'A', amount: '9600' }] }),
    [{ charge: 'A', amount: '9600', currency: 'CNY' }],
  );
  deepEqual(chargesOnStatement({ outcome: 'STATEMENT_NOT_FOUND' }), []);
});

test('提出时间：不早于发出，不晚于作废；作废之前提出的照收', () => {
  const published = '2026-11-01T08:00:00Z';
  const voided = '2026-11-01T10:00:00Z';
  equal(openedAtProblem('2026-11-01T07:00:00Z', published, voided) !== null, true);
  equal(openedAtProblem('2026-11-01T09:00:00Z', published, voided), null);
  equal(openedAtProblem('2026-11-01T10:00:00Z', published, voided), null);
  equal(openedAtProblem('2026-11-01T11:00:00Z', published, voided), '这张单已作废，作废之后提出的异议不再登记在这张单上');
  equal(openedAtProblem('2026-11-01T11:00:00Z', published, undefined), null);
  const now = Date.parse('2026-11-01T12:00:00Z');
  equal(openedAtProblem('2026-11-01T12:00:00Z', published, undefined, now), null);
  equal(openedAtProblem('2026-11-01T12:01:00Z', published, undefined, now), '客户提出的时间不能晚于现在：先有客户提出，才有这次登记');
});

test('还在等人处理的争议：未处理与待复核；终局三种不列', () => {
  const statement = {
    disputes: [
      { dispute: 'D1', charge: 'A', disputedAmount: '1', reason: 'r', openedAt: 't' },
      { dispute: 'D2', charge: 'A', disputedAmount: '1', reason: 'r', openedAt: 't', resolution: 'PENDING_REVIEW' },
      { dispute: 'D3', charge: 'A', disputedAmount: '1', reason: 'r', openedAt: 't', resolution: 'REJECTED' },
    ],
  };
  deepEqual(openDisputesOf(statement).map((dispute) => dispute.dispute), ['D1', 'D2']);
});

test('争议编号由页面定下，带时间与一段随机串，只用字母数字', () => {
  equal(newDisputeId(new Date('2026-11-01T09:05:07Z'), 'a1-b2c3d4e5'), 'DISPUTE-20261101-090507-A1B2C3');
});

test('金额：照单上按元填、换成最小单位、不超过这笔费用；小数位没读到不猜', () => {
  equal(amountProblem('', '9600', 2), '填客户不认的金额');
  equal(amountProblem('0', '9600', 2), '金额要大于 0');
  equal(amountProblem('16.001', '9600', 2) !== null, true);
  equal(amountProblem('96.01', '9600', 2), '不能超过这笔费用的金额 96.00');
  equal(amountProblem('16.00', '9600', 2), null);
  equal(amountProblem('16', '9600', 2), null);
  equal(amountProblem('16.00', '9600', undefined), '这张单的币种小数位还没读到，稍后再填');
  equal(disputedMinorOf('16.00', 2), '1600');
  equal(disputedMinorOf('16', 2), '1600');
  equal(disputedMinorOf('16', 0), '16');
  equal(disputedMinorOf('16.00', undefined), null);
});

test('文字格：不空、至多 1000 字', () => {
  equal(textProblem(' ', '理由'), '写一句理由');
  equal(textProblem('长'.repeat(1001), '理由') !== null, true);
  equal(textProblem('客户说重量不对', '理由'), null);
});

test('本地时间到分换成 UTC 到秒；写坏的不猜', () => {
  equal(localInputToInstant('昨天'), null);
  equal(localInputToInstant('2026-11-01T09:05')?.endsWith(':00Z'), true);
});

test('答复译成一句人话，负向答案不说成功', () => {
  equal(registrationAnswerText({ outcome: 'DISPUTE_OPENED', dispute: 'D1' }).startsWith('已登记'), true);
  equal(registrationAnswerText({ outcome: 'STATEMENT_VOIDED_TAKES_NO_DISPUTE' }).includes('替代单'), false);
  equal(registrationAnswerText({ outcome: 'STATEMENT_VOIDED_TAKES_NO_DISPUTE' }).includes('作废之后提出'), true);
  equal(registrationAnswerText({ outcome: 'SOURCE_NOT_ACCEPTED' }).startsWith('没有登记'), true);
  equal(resolutionAnswerText({ outcome: 'DISPUTE_RESOLVED', resolution: 'REJECTED' }), '已处理：拒绝。');
  equal(resolutionAnswerText({ outcome: 'DISPUTE_ALREADY_RESOLVED', resolution: 'ACCEPTED' }), '这一项已经处理完了（接受），不能再改。');
});

test('争议以争议号为主标识；没有争议号的显示争议标识，并按记下的原因注明', () => {
  equal(disputeLabel({ dispute: 'DISPUTE-20261101-090507-A1B2C3', documentNumber: 'DSP-202611-00001' }), 'DSP-202611-00001');
  equal(disputeLabel({ dispute: 'DISPUTE-20261101-090507-A1B2C3' }), 'DISPUTE-20261101-090507-A1B2C3');
  equal(disputeNumberAbsenceNote({ documentNumber: 'DSP-202611-00001' }), undefined);
  equal(disputeNumberAbsenceNote({ documentNumberAbsence: 'ISSUED_BEFORE_NUMBERING' }), '上线前开立，无单据号');
  equal(disputeNumberAbsenceNote({ documentNumberAbsence: 'NUMBERING_TIME_ZONE_NOT_CONFIGURED' }), '开立时单据编号时区未配置，无单据号');
});

test('登记答复说争议号；没号的说为什么；撞号指到规则册', () => {
  equal(
    registrationAnswerText({ outcome: 'DISPUTE_OPENED', dispute: 'X', documentNumber: 'DSP-202611-00001' }),
    '已登记争议 DSP-202611-00001，等财务核实处理。',
  );
  equal(
    registrationAnswerText({ outcome: 'DISPUTE_OPENED', dispute: 'X', documentNumberAbsence: 'NUMBERING_TIME_ZONE_NOT_CONFIGURED' }),
    '已登记争议 X（开立时单据编号时区未配置，无单据号），等财务核实处理。',
  );
  match(registrationAnswerText({ outcome: 'DOCUMENT_NUMBER_TOO_LONG', documentType: 'STATEMENT_DISPUTE' }), /法人代码太长.*单据编号/);
  const collided = registrationAnswerText({ outcome: 'NUMBERING_RULE_COLLISION', documentType: 'STATEMENT_DISPUTE' });
  equal(collided.includes('设置 → 编号规则 → 单据编号') && collided.includes('争议号'), true);
});

test('争议两口未受理：页面那句之后接服务端的原因与那一格', () => {
  equal(
    registrationAnswerText({ outcome: 'SOURCE_NOT_ACCEPTED', cause: '册上没有这张对账单：SYN-STMT-1', field: 'statement' }),
    '没有登记：对账单、费用、金额或时间对不上——费用要在这张单上，金额不超过这笔费用，客户提出的时间不早于单子发出、也不晚于现在。' +
      '原因：册上没有这张对账单：SYN-STMT-1；不成立的那一格：对账单。',
  );
  equal(
    resolutionAnswerText({ outcome: 'SOURCE_NOT_ACCEPTED', cause: '没填争议标识', field: 'dispute' }),
    '没有处理：找不到这一项争议，或处理时间早于客户提出的时间。原因：没填争议标识；不成立的那一格：争议。',
  );
});
