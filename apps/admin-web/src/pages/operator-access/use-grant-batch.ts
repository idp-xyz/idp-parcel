import { useState } from 'react';
import type { ApiResult } from '../catalogue-api';
import { registerOperatorGrant, type OperatorWriteResponseBody } from './api';
import { createGrantNumbering, isGrantRecorded, type GrantChecklistPlan } from './grant-checklist';
import { faceLabel, grantQualifier, operatorWriteOutcomeLabel } from './presentation';

function grantWriteLine(answer: ApiResult<OperatorWriteResponseBody>): string {
  switch (answer.kind) {
    case 'outcome':
      return operatorWriteOutcomeLabel(answer.body.outcome);
    case 'callerProblem':
      return `请求的格式不对（${answer.code}）`;
    case 'notGranted':
      return '你的账号没有操作者接入管理授予。';
    case 'loginRequired':
      return '登录已失效，请重新登录。';
    case 'unconfigured':
      return '操作者渠道尚未配置。';
    default:
      return '答案未形成，请稍后重试。';
  }
}

interface GrantResult {
  grantId: string;
  label: string;
  text: string;
}

/** 一组勾选逐笔登记，按权限名称给出结果。只要有一笔确认成功，关闭时就需要重读。 */
export function useGrantBatch(plan: GrantChecklistPlan | null) {
  const [numberGrant] = useState(createGrantNumbering);
  const [busy, setBusy] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [results, setResults] = useState<GrantResult[]>([]);

  const submit = async () => {
    if (!plan || plan.payloads.length === 0 || plan.problem || busy) return;
    setBusy(true);
    setResults([]);
    try {
      for (const draft of plan.payloads) {
        const payload = numberGrant(draft);
        const answer = await registerOperatorGrant(payload);
        if (answer.kind === 'outcome' && isGrantRecorded(answer.body.outcome)) setRecorded(true);
        const label = grantQualifier(payload) || faceLabel(payload.capabilityFace);
        const row = { grantId: payload.grantId, label, text: grantWriteLine(answer) };
        setResults((rows) => [...rows, row]);
      }
    } finally {
      setBusy(false);
    }
  };

  return { submit, busy, recorded, results };
}
