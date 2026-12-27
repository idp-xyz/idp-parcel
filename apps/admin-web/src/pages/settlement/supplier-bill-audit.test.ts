import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import {
  rangedAuditAnswerText,
  freeRanges,
  newAuditDecisionId,
  newClaimId,
  openDisputes,
  passHeadroom,
  totalOf,
  undecidedRanges,
  type LineAuditDecision,
  type RangedAuditAnswer,
} from './supplier-bill-audit';

const decision = (id: string, verdict: LineAuditDecision['verdict'], from: number, to: number, resolvesDispute?: string): LineAuditDecision => ({
  decision: id,
  verdict,
  rangeFrom: String(from),
  rangeTo: String(to),
  ...(resolvesDispute ? { resolvesDispute } : {}),
});

const range = (from: number, to: number) => ({ from: BigInt(from), to: BigInt(to) });

test('还没审的各段：主张金额扣掉直接给的各段，再审不另占', () => {
  const decisions = [decision('p', 'PASSED', 0, 4000), decision('d', 'DISPUTED', 6000, 8000), decision('r', 'PASSED', 6000, 7000, 'd')];
  deepEqual(undecidedRanges('8500', decisions), [range(4000, 6000), range(8000, 8500)]);
  equal(totalOf(undecidedRanges('8500', decisions)), 2500n);
  deepEqual(undecidedRanges('8500', []), [range(0, 8500)]);
  deepEqual(freeRanges(range(0, 10), [range(0, 10)]), []);
});

test('还没解完的争议：扣掉点名它的再审，覆盖完的不再列', () => {
  const decisions = [
    decision('d1', 'DISPUTED', 0, 3000),
    decision('d2', 'DISPUTED', 3000, 5000),
    decision('re1', 'PASSED', 0, 1000, 'd1'),
    decision('re2', 'REJECTED', 3000, 5000, 'd2'),
  ];
  const open = openDisputes(decisions);
  equal(open.length, 1);
  equal(open[0].dispute.decision, 'd1');
  deepEqual(open[0].open, [range(1000, 3000)]);
});

test('还能通过多少：已匹配金额减已通过，不小于零', () => {
  equal(passHeadroom('8000', [decision('p', 'PASSED', 0, 5000), decision('d', 'DISPUTED', 5000, 8500)]), 3000n);
  equal(passHeadroom('0', []), 0n);
  equal(passHeadroom('100', [decision('p', 'PASSED', 0, 200)]), 0n);
});

test('标识：主张标识与审核决定标识都由页面生成，不含账单号，前缀避开应付单号', () => {
  const now = new Date(Date.UTC(2026, 10, 2, 3, 4, 5));
  equal(newClaimId(now, 'a1-b2c3d4e5'), 'BILL-20261102-030405-A1B2C3');
  equal(newAuditDecisionId(now, 'zz'), 'AUDIT-20261102-030405-ZZ');
});

test('审核答复各说各的：形成应付、争议、拒绝、超出、定过、没登', () => {
  const said = (body: RangedAuditAnswer) => rangedAuditAnswerText(body, 'CNY', (amount, currency) => `${amount}/${currency}`, (operator) => (operator === 'iss#auditor' ? '审核员乙' : operator));
  equal(said({ outcome: 'PAYABLE_FORMED', documentNumber: 'AP-202611-00001', amount: '5000', currency: 'CNY' }), '形成应付 AP-202611-00001，5000/CNY');
  match(said({ outcome: 'PAYABLE_FORMED', payable: 'AUDIT-1', documentNumberAbsence: 'NUMBERING_TIME_ZONE_NOT_CONFIGURED' }), /AUDIT-1（/);
  match(said({ outcome: 'DISPUTE_RECORDED' }), /先不付/);
  match(said({ outcome: 'REJECTION_RECORDED' }), /追加账单/);
  // 未受理带了原因就示原因，不再让人猜。
  match(said({ outcome: 'SOURCE_NOT_ACCEPTED', cause: '这一版账单的接收里没有这一行：L9', field: 'line' }), /没有找到这一行.*原因：这一版账单的接收里没有这一行：L9；不成立的那一格：账单行。/);
  match(said({ outcome: 'LINE_NOT_AUDITABLE', matchedAmount: '8000', passedAmount: '5000' }), /最多付 8000\/CNY，已经通过 5000\/CNY/);
  match(said({ outcome: 'EXPECTED_COST_EXCEEDED', expectedAmount: '550', expectedPassedAmount: '550' }), /这笔成本一共 550\/CNY，各张账单上已经通过 550\/CNY，再付就超了/);
  match(said({ outcome: 'RANGE_ALREADY_DECIDED' }), /刚有人定过了/);
  match(said({ outcome: 'AUDIT_UNDECIDED', undecidedReason: 'AUDIT_AUTHORITY_UNCONFIGURED' }), /由谁审还没登.*结算参数/);
  match(said({ outcome: 'AUDIT_UNDECIDED', undecidedReason: 'AUDIT_AUTHORITY_NOT_OPERATOR' }), /照操作者重登/);
  match(said({ outcome: 'AUDIT_UNDECIDED' }), /过一会儿再按一次/);
  match(said({ outcome: 'NUMBERING_RULE_COLLISION', documentType: 'AUDITED_PAYABLE' }), /应付单号/);
  match(said({ outcome: 'DOCUMENT_NUMBER_TOO_LONG', documentType: 'AUDITED_PAYABLE' }), /法人代码太长.*应付单号/);
  equal(said({ outcome: 'ACTOR_NOT_AUDITOR', registeredAuditor: 'iss#auditor' }), '没有定上：付还是不付，只由登记的审核人（审核员乙）定，超过升级金额的由再批的人定；挂争议不限');
  match(said({ outcome: 'AUDIT_MUST_ESCALATE', escalationApprover: 'iss#auditor' }), /超过了升级金额，要付得由 审核员乙 再批$/);
  match(said({ outcome: 'AUDIT_MUST_ESCALATE' }), /还没定是谁。到「结算参数 › 供应商」里定/);
});
