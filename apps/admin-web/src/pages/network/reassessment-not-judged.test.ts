import { test } from 'node:test';
import { equal, ok } from 'node:assert/strict';
import type { ReassessmentNotJudgedRecord } from './api';
import { notJudgedNeedsAction, notJudgedStep, reassessmentNotJudgedReasonLabels } from './reassessment-not-judged';

const row = (reason: string, evidenceGap?: string) => ({ reason, evidenceGap }) as ReassessmentNotJudgedRecord;

// Covers: 每一格未判原因都有白话与该做的事；只有时间早于参照点的三格不用处理；没定何时不再改道的指到选线规则。
test('未判原因逐格说得出该做什么', () => {
  for (const reason of Object.keys(reassessmentNotJudgedReasonLabels)) {
    ok(!notJudgedStep(row(reason)).includes('不认得'), reason);
    equal(notJudgedNeedsAction(row(reason)), !reason.startsWith('TRIGGER_PRECEDES_'), reason);
  }
  ok(notJudgedStep(row('FREEZE_FORM_UNCONFIGURED')).includes('「不再改道」'));
  ok(notJudgedStep(row('PLAN_APPLICABILITY_UNCLEAR', 'SYN-GAP')).includes('SYN-GAP'));
  ok(notJudgedStep(row('SYN-UNKNOWN')).includes('SYN-UNKNOWN'));
});
