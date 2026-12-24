import { useEffect, useRef, useState } from 'react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import type { ApiResult } from '../catalogue-api';
import { correctGrantBasis, registerOperatorGrant, revokeOperatorGrant, type OperatorGrantRecord, type OperatorWriteResponseBody } from './api';
import { createGrantNumbering, isGrantRecorded, type GrantDraft } from './grant-checklist';
import { operatorWriteOutcomeLabel } from './presentation';
import { permissionName, revisionOf } from './permission-model';

interface Change {
  key: string;
  label: string;
  write: () => Promise<ApiResult<OperatorWriteResponseBody>>;
}

function problem(answer: ApiResult<OperatorWriteResponseBody>): string {
  switch (answer.kind) {
    case 'outcome': return isGrantRecorded(answer.body.outcome) ? '' : operatorWriteOutcomeLabel(answer.body.outcome);
    case 'callerProblem': return `请检查填写内容（${answer.code}）`;
    case 'notGranted': return '你的账号缺少用户及权限管理权限。';
    case 'loginRequired': return '登录已失效，请重新登录。';
    case 'unconfigured': return '操作者渠道尚未配置。';
    default: return '未收到保存结果，请重试。';
  }
}

export function permissionChanges(add: GrantDraft[], remove: OperatorGrantRecord[], basis: string, revokedAt: string): Change[] {
  const batchId = crypto.randomUUID();
  const numberGrant = createGrantNumbering();
  return [
    ...add.map((draft) => {
      const payload = numberGrant({ ...draft, batchId });
      return { key: payload.grantId, label: `新增 · ${permissionName(payload)}`, write: () => registerOperatorGrant(payload) };
    }),
    ...remove.map((grant) => {
      const payload = { grantId: grant.grantId, revokedAt, basis, batchId };
      return { key: grant.grantId, label: `撤销 · ${permissionName(grant)}`, write: () => revokeOperatorGrant(payload) };
    }),
  ];
}

export function reasonCorrections(grants: OperatorGrantRecord[], basis: string): Change[] {
  const batchId = crypto.randomUUID();
  return grants.map((grant) => {
    const payload = { grantId: grant.grantId, expectedRevision: revisionOf(grant), basis, batchId };
    return { key: grant.grantId, label: permissionName(grant), write: () => correctGrantBasis(payload) };
  });
}

interface Failure { change: Change; text: string }

// 逐笔写入，重试只用原先未确认的请求，保留首次选择的时间、编号、版本和批次。
export function useGrantBatch(onSaved: () => void, success = '已保存') {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(0);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [progress, setProgress] = useState('');
  // 表单一收，后面的几项不再送：离开时那句「停下以后不再往下办」要说到做到。
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const submit = async (batch: Change[]) => {
    if (busy || !batch.length) return;
    setBusy(true);
    const failed: Failure[] = [];
    try {
      for (const [index, change] of batch.entries()) {
        if (!live.current) return;
        setProgress(`正在保存 ${index + 1} / ${batch.length}`);
        const text = problem(await change.write());
        if (text) failed.push({ change, text });
      }
      if (!live.current) return;
      const count = saved + batch.length - failed.length;
      setSaved(count);
      setFailures(failed);
      if (!failed.length) {
        addToast({ type: 'success', title: `${success} ${count} 项权限` });
        onSaved();
      }
    } finally {
      setBusy(false);
    }
  };
  return { submit, busy, progress, saved, failures, retry: () => submit(failures.map(({ change }) => change)) };
}
