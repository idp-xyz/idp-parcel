import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { hashBelongsToTab } from '../../shell/workspace-state';
import { approvalKindFromHash, approvalRulesHash, kinds, migrateApprovalHash } from './approval-address';

test('三项业务各自可分享，切换业务只使用一个审批规则标签', () => {
  for (const kind of kinds) {
    const hash = approvalRulesHash(kind);
    equal(approvalKindFromHash(hash), kind);
    equal(hashBelongsToTab(hash, 'approval-rules'), true);
    equal(migrateApprovalHash(hash), hash);
  }
  equal(approvalKindFromHash('#/approval-rules?kind=invalid'), 'commercial');
});

test('旧收藏直达审批规则，保留有效业务类型，不干扰操作者目录和新增登记', () => {
  equal(migrateApprovalHash('#/operator-access?q=Alice&tab=approval-rules'), '#/approval-rules');
  equal(
    migrateApprovalHash('#/operator-access?tab=approval-rules&kind=referenceReview'),
    '#/approval-rules?kind=referenceReview',
  );
  for (const hash of [
    '#/operator-access',
    '#/operator-access?tab=register',
    '#/operator-access?q=approval-rules',
    '#/other?tab=approval-rules',
  ]) {
    equal(migrateApprovalHash(hash), hash);
  }
});
