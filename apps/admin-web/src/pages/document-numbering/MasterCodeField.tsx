import { useEffect, useRef, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { useMasterRules } from './use-master-rules';
import { assignMasterCode } from './master-api';
import { masterIssue, type MasterKind } from './master-codes';

// 请求标识跟随一次建档意图。丢失响应时重试用原标识，配套登记也沿用同一结果。
export function useMasterCode(kind: MasterKind | null) {
  const [ticket, setTicket] = useState<{ kind: MasterKind; code: string }>();
  const [error, setError] = useState('');
  const request = useRef<Partial<Record<MasterKind, string>>>({});
  const enabled = kind !== null;
  const { answer, retry, pending } = useMasterRules(enabled);
  const rules = answer?.kind === 'outcome' ? answer.body.rules : undefined;
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener('focus', retry);
    return () => window.removeEventListener('focus', retry);
  }, [enabled, retry]);
  const rule = rules?.find(row => row.kind === kind);
  const reserved = kind && ticket?.kind === kind ? ticket.code : '';
  const preview = reserved || rule?.next || '';
  const issue = error || (enabled && answer && !rules ? '未能读取编码规则。' : '') || (rule && !preview ? '当前前缀的流水已用完，请在「编号规则」中更换前缀。' : '');
  const reload = () => { setError(''); retry(); };
  function releaseIntent() {
    // 只丢弃表单的请求标识。已发出的编码在服务器上继续保留。
    if (!kind || !reserved) return;
    delete request.current[kind];
    setTicket(undefined);
    reload();
  }
  async function take() {
    if (reserved) return reserved;
    if (!rule || !preview) return '';
    const key = request.current[rule.kind] ??= crypto.randomUUID();
    const answer = await assignMasterCode(rule, key);
    if (answer.kind === 'outcome' && answer.body.outcome === 'ASSIGNED' && answer.body.code) {
      setTicket({ kind: rule.kind, code: answer.body.code });
      setError('');
      return answer.body.code;
    }
    setError(answer.kind === 'outcome' ? masterIssue(answer.body) || '取号失败。' : '未能确认取号结果，请重试。');
    return '';
  }
  return { rule, unruled: rules !== undefined && !rule, preview, reserved, issue, reload, take, releaseIntent, pending: pending && !rules && !error,
    partyManual: rules?.find(r => r.kind === 'BUSINESS_PARTY')?.allowManual };
}

export function CodeIssue({ code }: { code: ReturnType<typeof useMasterCode> }) {
  return code.issue ? <span role="alert" className="flex items-center gap-2 text-idpxyz-danger type-body">
    {code.issue}<button type="button" className="text-idpxyz-accent underline" onClick={code.reload}>刷新规则</button>
  </span> : null;
}

// 这些表单还用编码指名已有对象登记新版本，必须让用户明确区分新取号和沿用原码。
export function MasterCodeField({ kind, id, label, value, disabled, onChange }: {
  kind: MasterKind; id?: string; label: string; value: string; disabled?: boolean; onChange: (code: string) => void;
}) {
  const code = useMasterCode(kind);
  const [busy, setBusy] = useState(false);
  const taking = useRef(false);
  const previous = useRef(value);
  useEffect(() => {
    if (previous.current && !value) code.releaseIntent();
    previous.current = value;
  }, [value, code]);
  const allocate = async () => {
    if (taking.current) return;
    taking.current = true;
    setBusy(true);
    try {
      const assigned = await code.take();
      if (assigned) onChange(assigned);
    } finally {
      taking.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-center gap-2">
        <Input id={id} aria-label={label} className="min-w-0 flex-1 font-mono type-value"
          value={value} disabled={disabled || busy}
          placeholder={code.unruled ? undefined : code.rule?.allowManual ? '手填编码或自动取号' : '已有编码或自动取号'}
          onChange={event => onChange(event.target.value)} />
        {/* 服务端还没有这一类的编码规则，就只能自己填。 */}
        {!value && !code.unruled && <Button type="button" size="sm" variant="outline" disabled={busy || disabled || !code.preview}
          onClick={allocate}>{busy ? '取号中…' : '自动取号'}</Button>}
      </div>
      <CodeIssue code={code} />
      {!value && code.preview && <p className="type-caption text-idpxyz-breadcrumb">
        预览 {code.preview}，取号后永久保留。
      </p>}
      {code.rule && !code.rule.allowManual && (!value || value !== code.reserved) &&
        <p className="type-caption text-idpxyz-breadcrumb">新建时请自动取号。手填仅适用于已有编码。</p>}
    </div>
  );
}
