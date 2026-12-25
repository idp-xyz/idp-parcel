import { equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { admissionClosureNote, closureReasonProblem, maxClosureReasonLength } from './admission-closure';

const closure = { reason: '货已送达，当时没建清关单', closedBy: 'SYN-ISSUER#SYN-OPERATOR-01', closedAt: '2026-12-21T08:00:00Z' };

test('缘故必填、有上限，按字数不按编码单元算', () => {
  ok(closureReasonProblem('   ')?.includes('写明'));
  equal(closureReasonProblem('货已退回'), null);
  equal(closureReasonProblem('😀'.repeat(maxClosureReasonLength)), null);
  ok(closureReasonProblem('长'.repeat(maxClosureReasonLength + 1))?.includes('最多'));
});

test('收起来不说成放行；别人先收过的说出原来怎么写的，不说成这次记下了', () => {
  const closed = admissionClosureNote({ outcome: 'CLOSED', closure });
  ok(closed.done && !closed.title.includes('放行'), closed.title);
  const earlier = admissionClosureNote({ outcome: 'ALREADY_CLOSED', closure });
  ok(earlier.done && earlier.title.includes(closure.reason) && earlier.title.includes('没有记下'), earlier.title);
  ok(admissionClosureNote({ outcome: 'NOTHING_TO_CLOSE' }).done);
});

test('没收成的几格表单留着', () => {
  for (const outcome of ['JUDGEMENT_NOT_FOUND', 'UNREADABLE', 'NOT_ACCEPTED'] as const) ok(!admissionClosureNote({ outcome }).done, outcome);
});
