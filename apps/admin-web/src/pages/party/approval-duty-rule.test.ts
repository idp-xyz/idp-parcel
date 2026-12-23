import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  approvalDutyRuleDraftProblem,
  approvalDutyRuleOutcomeNote,
  approvalDutyRulePayloadOf,
  approvalDutyRuleSentence,
  approverLevelWordsOf,
  emptyApprovalDutyRuleDraft,
  separationWords,
  approverMustDiffer,
} from './approval-duty-rule';

test('要不要不同的人必须由人选：没选不能交，也不替他选', () => {
  equal(emptyApprovalDutyRuleDraft.separation, '');
  equal(approvalDutyRuleDraftProblem(emptyApprovalDutyRuleDraft) !== null, true);
  equal(approvalDutyRuleDraftProblem({ separation: 'SAME_ALLOWED', level: '' }), null);
  equal(approvalDutyRuleDraftProblem({ separation: 'DISTINCT', level: '' }), null);
});

test('报文：不另外要求授予时不带那一格，带了就原样送', () => {
  deepEqual(approvalDutyRulePayloadOf({ separation: 'DISTINCT', level: '' }), { requiresDistinctSubjects: true });
  deepEqual(approvalDutyRulePayloadOf({ separation: 'SAME_ALLOWED', level: 'REGISTRY_CONFIGURATION_WRITE' }), {
    requiresDistinctSubjects: false,
    requiredApproverLevel: 'REGISTRY_CONFIGURATION_WRITE',
  });
});

test('规则读成一句话：分不分开在前，另要的授予在后；没要就不提', () => {
  const at = '2026-12-03T08:00:00Z';
  equal(separationWords({ requiresDistinctSubjects: true }), '必须是不同的人');
  equal(separationWords({ requiresDistinctSubjects: false }), '可以是同一个人');
  equal(approvalDutyRuleSentence({ requiresDistinctSubjects: false, registeredAt: at }), '录入的人与批准的人可以是同一个人');
  equal(
    approvalDutyRuleSentence({ requiresDistinctSubjects: true, requiredApproverLevel: 'MASTER_DATA_AND_OPERATIONS_READ', registeredAt: at }),
    '录入的人与批准的人必须是不同的人；批准的人另须持有「数据查看」授予',
  );
});

test('授予的叫法与操作者页同词；不认识的码原样显，不编一个名字', () => {
  equal(approverLevelWordsOf(undefined), '不另外要求');
  equal(approverLevelWordsOf('REGISTRY_CONFIGURATION_WRITE'), '「业务配置管理」');
  equal(approverLevelWordsOf('SYN-LEVEL-NEW'), 'SYN-LEVEL-NEW');
});

test('登记的答复：只有登上与重放算成了，冲突、持不到与不认识的都不算', () => {
  equal(approvalDutyRuleOutcomeNote('REGISTERED').done, true);
  equal(approvalDutyRuleOutcomeNote('ALREADY_REGISTERED').done, true);
  equal(approvalDutyRuleOutcomeNote('CONTENT_CONFLICT').done, false);
  equal(approvalDutyRuleOutcomeNote('APPROVER_LEVEL_NOT_HOLDABLE').done, false);
  const unknown = approvalDutyRuleOutcomeNote('SOMETHING_NEW');
  equal(unknown.done, false);
  equal(unknown.text.includes('SOMETHING_NEW'), true);
});

// Covers: 只有读到规则、写明可以是同一个人时才许自己批自己交的；没读到、没登记都当要换人。
test('没读到审批规则时当要换一个人批', () => {
  const read = (rule?: object) => ({ kind: 'outcome', status: 200, body: { registered: !!rule, rule } }) as unknown as Parameters<typeof approverMustDiffer>[0];
  equal(approverMustDiffer(read({ requiresDistinctSubjects: false })), false);
  equal(approverMustDiffer(read({ requiresDistinctSubjects: true })), true);
  equal(approverMustDiffer(read()), true);
  equal(approverMustDiffer({ kind: 'transport', message: 'SYN' }), true);
  equal(approverMustDiffer(null), true);
});
