import { test } from 'node:test';
import { equal, ok } from 'node:assert/strict';
import { admissionClosureNote, closureLine, closureReasonProblem, maxClosureReasonLength } from './admission-closure';
import { judgementRows } from './record-rows';

const closure = { reason: '货已送达，当时没建清关单', closedBy: 'SYN-ISSUER#SYN-OPERATOR-01', closedAt: '2026-12-21T08:00:00Z' };
const names = new Map([['SYN-ISSUER#SYN-OPERATOR-01', '合成甲']]);

test('原因必填、有上限，按字数不按编码单元算', () => {
  ok(closureReasonProblem('   ')?.includes('写明'));
  equal(closureReasonProblem('货已退回'), null);
  equal(closureReasonProblem('😀'.repeat(maxClosureReasonLength)), null);
  ok(closureReasonProblem('长'.repeat(maxClosureReasonLength + 1))?.includes('最多'));
});

test('了结成功不说放行；已有人了结过的说出是谁、为什么，不说成自己记下了', () => {
  const closed = admissionClosureNote('SYN-PCL-01', { outcome: 'CLOSED', closure });
  ok(closed.done && closed.tone === 'success' && !closed.title.includes('放行'), closed.title);
  const earlier = admissionClosureNote('SYN-PCL-01', { outcome: 'ALREADY_CLOSED', closure }, names);
  ok(earlier.done && earlier.title.includes('合成甲') && earlier.title.includes(closure.reason) && earlier.title.includes('没有记下'), earlier.title);
  ok(admissionClosureNote('SYN-PCL-01', { outcome: 'NOTHING_TO_CLOSE' }).done);
});

test('没了结成的几格留住弹窗，照错误说', () => {
  for (const outcome of ['JUDGEMENT_NOT_FOUND', 'UNREADABLE', 'NOT_ACCEPTED'] as const) {
    const note = admissionClosureNote('SYN-PCL-01', { outcome });
    ok(!note.done && note.tone === 'error', outcome);
  }
});

test('放行记录：了结过的一行带谁、何时、为什么，没了结的不带', () => {
  const row = {
    judgement: 'J-1', object: 'SYN-PCL-01', intent: 'HANDOVER', node: 'A', actionAt: closure.closedAt, crossZone: 'CROSSING',
    answer: 'UNDECIDED', zones: [], judgedAt: closure.closedAt,
    findings: [{ action: 'CROSS_CUSTOMS_MOVEMENT', answer: 'UNDECIDED', bases: [] }],
  };
  const [closed] = judgementRows([{ ...row, closure }], (node) => node, names);
  ok(closed.values.findings.endsWith(closureLine(closure, names)), closed.values.findings);
  const [open] = judgementRows([row]);
  ok(!open.values.findings.includes('了结'), open.values.findings);
});
