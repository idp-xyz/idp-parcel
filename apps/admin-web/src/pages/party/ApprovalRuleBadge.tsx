import { useEffect, useState } from 'react';
import { StatusPill } from '../../components/StatusPill';
import type { ApiResult } from '../catalogue-api';
import {
  approvalDutyRuleSentence,
  approvalRuleMissingWords,
  approvalRulePath,
  readApprovalDutyRule,
  type ApprovalDutyRuleReadBody,
} from './approval-duty-rule';

/**
 * 「审批与发布」页头的一格：本公司的审批规则是什么、登没登。批准的人点批准之前就该知道自己批不批得了——没登时谁也批不了，
 * 等点了批准才说，人已经核对完一整份内容。规则在「操作者与授予」里由管人的同事登，这里只读。
 *
 * 读不到（没有查阅读授予、网络不通）就不摆：这一格是提示，不为它挡住列表，也不摆一个说不清的状态。
 */
export function ApprovalRuleBadge() {
  const [answer, setAnswer] = useState<ApiResult<ApprovalDutyRuleReadBody> | null>(null);
  useEffect(() => {
    let cancelled = false;
    void readApprovalDutyRule().then((next) => {
      if (!cancelled) setAnswer(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  if (answer?.kind !== 'outcome') return null;
  if (!answer.body.registered || !answer.body.rule) {
    return (
      <span className="inline-flex items-center gap-2" title={approvalRuleMissingWords}>
        <StatusPill label="审批规则未登记" tone="warn" />
        <span className="type-caption text-idpxyz-textMuted">现在谁也批不了；请管人的同事到「{approvalRulePath}」登记</span>
      </span>
    );
  }
  return (
    <span className="type-caption text-idpxyz-textMuted" title={`在「${approvalRulePath}」里登记`}>
      审批规则：{approvalDutyRuleSentence(answer.body.rule)}
    </span>
  );
}
