import { useEffect, useState } from 'react';
import { currentOperatorId } from '../../auth/oidc';
import { approverMustDiffer, readApprovalDutyRule } from './approval-duty-rule';
import { useKept } from './use-party-network';

export interface Approver {
  /** 登录的是谁和审批规则都问过了；问完以前分不出轮到谁。 */
  ready: boolean;
  /** 登录的是谁；认不出是 null。 */
  me: string | null;
  /** 提交和批准要不要是两个人。 */
  distinct: boolean;
  retry: () => void;
}

/** 审批规则留住上一回读到的：右栏打开时会重问同一份，页面跟着变回「没问过」就把右栏卸下来，卸了又问，停不下来。 */
export function useApprover(enabled = true): Approver {
  const duty = useKept(readApprovalDutyRule, { enabled });
  const [me, setMe] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void currentOperatorId()
      .catch(() => null)
      .then((id) => live && setMe(id));
    return () => {
      live = false;
    };
  }, []);
  return { ready: me !== undefined && duty.answer !== null, me: me ?? null, distinct: approverMustDiffer(duty.answer), retry: duty.query.retry };
}
