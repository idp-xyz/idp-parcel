import { useState } from 'react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import type { ApiResult } from '../catalogue-api';
import { registerOperatorGrant, type OperatorGrantPayload, type OperatorWriteResponseBody } from './api';
import { createGrantNumbering, isGrantRecorded, type GrantChecklistPlan } from './grant-checklist';
import { faceLabel, grantQualifier, operatorWriteOutcomeLabel } from './presentation';

function grantWriteLine(answer: ApiResult<OperatorWriteResponseBody>): string {
  switch (answer.kind) {
    case 'outcome':
      return operatorWriteOutcomeLabel(answer.body.outcome);
    case 'callerProblem':
      return `请检查填写内容（${answer.code}）`;
    case 'notGranted':
      return '你的账号缺少用户及权限管理权限。';
    case 'loginRequired':
      return '登录已失效，请重新登录。';
    case 'unconfigured':
      return '操作者渠道尚未配置。';
    default:
      return '未收到保存结果，请重试。';
  }
}

interface GrantFailure {
  payload: OperatorGrantPayload;
  label: string;
  text: string;
}

/** 首次保存确定编号和生效时间。遇到部分失败，只按原始内容重试未确认的项。 */
export function useGrantBatch(onSaved: () => void) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(0);
  const [failures, setFailures] = useState<GrantFailure[]>([]);
  const [completed, setCompleted] = useState(0);

  const submit = async (plan: GrantChecklistPlan) => {
    if (busy || (!failures.length && (plan.problem || !plan.payloads.length))) return;
    const batch = failures.length ? failures.map(({ payload }) => payload) : plan.payloads.map(createGrantNumbering());
    setBusy(true);
    setCompleted(0);
    const failed: GrantFailure[] = [];
    try {
      for (const payload of batch) {
        const answer = await registerOperatorGrant(payload);
        if (answer.kind !== 'outcome' || !isGrantRecorded(answer.body.outcome)) {
          const label = grantQualifier(payload) || faceLabel(payload.capabilityFace);
          failed.push({ payload, label, text: grantWriteLine(answer) });
        }
        setCompleted((previous) => previous + 1);
      }
      const count = saved + batch.length - failed.length;
      setSaved(count);
      setFailures(failed);
      if (!failed.length) {
        addToast({ type: 'success', title: `已保存 ${count} 项权限` });
        onSaved();
      }
    } finally {
      setBusy(false);
    }
  };

  return { submit, busy, completed, saved, failures };
}
