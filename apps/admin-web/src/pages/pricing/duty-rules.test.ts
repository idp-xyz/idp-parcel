import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { approverLevelWordsOf } from '../party/approval-duty-rule';
import { pricingDutyRuleOutcomeNote, pricingDutyRuleSentence } from './duty-rules';

// 本文件钉计价两条职责规则的叫法：一句话按规则各自的两个角色说，没登上的结果一律不当成登上了。

test('一句话按各自的两个角色说', () => {
  equal(
    pricingDutyRuleSentence('priceCardApproval', { requiresDistinctSubjects: true }, approverLevelWordsOf),
    '录入的人与批准的人必须是不同的人',
  );
  equal(
    pricingDutyRuleSentence(
      'referenceReview',
      { requiresDistinctSubjects: false, requiredGrant: 'MASTER_DATA_AND_OPERATIONS_READ' },
      approverLevelWordsOf,
    ),
    '登记的人与复核的人可以是同一个人；复核的人另须持有「数据查看」授予',
  );
});

test('只有登上与重放算办完', () => {
  equal(pricingDutyRuleOutcomeNote('RECORDED').done, true);
  equal(pricingDutyRuleOutcomeNote('ALREADY_REGISTERED').done, true);
  for (const outcome of ['CONTENT_CONFLICT', 'GRANT_NOT_HOLDABLE', 'NOT_ACCEPTED', 'SOMETHING_NEW']) {
    equal(pricingDutyRuleOutcomeNote(outcome).done, false, outcome);
  }
});
