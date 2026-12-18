import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { approvalChanges } from './approval-changes';
import { includesEvent, readPolicies, sendChange, type Change, type Snapshot } from './approval-model';

const reasons: Record<string, string> = {
  CONTENT_CONFLICT: '已有其他人变更了规则，请核对最新版本后重新配置。',
  OUTSTANDING_CHANGE: '有待处理的变更，请先复核或撤回。',
  SELF_REVIEW: '请由另一位权限管理员复核。',
  NO_CHANGE: '与现行规则相同，本次没有新增版本。',
  INVALID_EFFECTIVE_TIME: '生效时间已过，请重新选择。',
};

export function useApprovalPolicies(onSaved: (c: Change) => void) {
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const confirmSaved = useCallback(
    (change: Change) => {
      onSaved(change);
      approvalChanges.dispatchEvent(new Event('change'));
    },
    [onSaved],
  );
  const [data, setData] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState<Change>();
  const [now, setNow] = useState(Date.now);
  const sequence = useRef(0);
  const posting = useRef(false);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    const result = await readPolicies();
    if (id !== sequence.current) return;
    if (result.kind !== 'outcome' || result.body.outcome !== 'APPROVAL_POLICIES_LISTED') {
      if (result.kind === 'notGranted' || result.kind === 'loginRequired') setData(undefined);
      setProblem(
        result.kind === 'notGranted'
          ? '需要「用户及权限管理」权限才能查看审批规则。'
          : result.kind === 'loginRequired'
            ? '请重新登录。'
            : '暂时无法读取最新规则与人员信息，请重试。',
      );
      return;
    }
    setNow(Date.parse(result.body.now));
    setData(result.body);
    setProblem('');
    return result.body;
  }, []);
  useEffect(() => {
    // 从人员授权页切回来立即核对候选人，保留当前标签内未保存的输入。
    if (!active) return;
    const load = () => {
      if (!posting.current && !document.hidden) void refresh();
    };
    load();
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', load);
    const timer = setInterval(load, 30000);
    return () => {
      if (!posting.current) sequence.current++;
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', load);
      clearInterval(timer);
    };
  }, [active, refresh]);
  useEffect(() => {
    if (!active || !data) return;
    const start = Date.now(),
      server = Date.parse(data.now);
    const timer = setInterval(() => setNow(server + Date.now() - start), 1000);
    return () => clearInterval(timer);
  }, [active, data]);

  useEffect(() => {
    if (retry && data && includesEvent(data, retry)) {
      setRetry(undefined);
      setNotice('已通过变更记录确认保存。');
      confirmSaved(retry);
    }
  }, [data, retry, confirmSaved]);

  async function save(change: Change) {
    if (posting.current) return;
    posting.current = true;
    sequence.current++;
    setBusy(true);
    setNotice('正在保存并核对变更记录…');
    const result = await sendChange(change);
    const latest = await refresh();
    const recorded = result.kind === 'outcome' && ['RECORDED', 'ALREADY_REGISTERED'].includes(result.body.outcome);
    const confirmed = latest && includesEvent(latest, change);
    if (confirmed || recorded) {
      setRetry(undefined);
      confirmSaved(change);
      setNotice(
        !confirmed
          ? '已保存，当前信息尚未更新，请刷新核对。'
          : !recorded
            ? '已通过变更记录确认保存。'
            : change.items
                  .map(({ kind }) => {
                    const row = latest.rules[kind].find((v) => v.events.some((e) => e.requestId === change.requestId));
                    return row?.state;
                  })
                  .includes('PENDING')
              ? '变更已提交，降低审批要求的规则待另一位管理员复核。'
              : '已保存，可在变更记录中查看。',
      );
    } else if (result.kind === 'transport' || result.kind === 'noAnswer') {
      setRetry(change);
      setNotice('暂时无法确认保存结果。可刷新核对，或用原请求重试，不会重复登记。');
    } else {
      setRetry(undefined);
      setNotice(
        result.kind === 'outcome'
          ? (reasons[result.body.outcome] ?? '无法提交，请核对最新规则。')
          : result.kind === 'notGranted'
            ? '当前账号没有「用户及权限管理」权限。'
            : '请核对输入及登录状态后重试。',
      );
    }
    posting.current = false;
    setBusy(false);
  }
  return {
    data,
    activeTab: active,
    busy,
    problem,
    notice,
    retry,
    now,
    refresh,
    save,
    clearNotice: () => {
      if (!retry && !busy) setNotice('');
    },
  };
}
