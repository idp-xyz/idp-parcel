import { labelFor } from '../../vocabulary/status';
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { formatInstant } from '../moment';
import { operatorLabel, type OperatorNames } from '../operator-access/operator-names';
import type { EnablementRevisionRecord } from './api';
import type { useScheduledEnablement } from './use-scheduled-enablement';
import { compareEnablementTimes, currentEnablement, standingOf } from './enablement';
import { pendingChange, splitReason } from './enablement-model';

type Scope = ReturnType<typeof useScheduledEnablement>;

export function CopyCode({ code, label = '代码' }: { code: string; label?: string }) {
  const [feedback, setFeedback] = useState('');
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 font-mono font-medium text-idpxyz-accent"
      aria-label={'复制' + label + ' ' + code}
      title={feedback || '复制' + label}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(code);
          setFeedback('已复制');
        } catch {
          setFeedback('复制失败，请手动复制');
        }
        setTimeout(() => setFeedback(''), 2000);
      }}
    >
      {code}
      {feedback === '已复制' ? <Check size={13} /> : <Copy size={13} />}
      <span role="status" className="sr-only">
        {feedback}
      </span>
    </button>
  );
}

export function referenceStatusText(scope: Scope, code: string) {
  if (!scope.asOf) return scope.answer ? '读取失败' : '读取中…';
  const pending = pendingChange(scope.byCode.get(code), scope.asOf);
  const status = labelFor(standingOf(scope.byCode, code), 'country-standing');
  if (!pending) return status;
  const next = labelFor(pending.status === 'ENABLED' ? 'PENDING_ENABLE' : 'PENDING_DISABLE', 'country-standing');
  return status + ' · ' + next + ' ' + formatInstant(pending.effectiveFrom, { precision: 'minute' });
}

export function ReferenceStanding({ scope, code }: { scope: Scope; code: string }) {
  if (!scope.asOf) return <span className="text-idpxyz-breadcrumb">{scope.answer ? '读取失败' : '读取中…'}</span>;
  const standing = standingOf(scope.byCode, code);
  const pending = pendingChange(scope.byCode.get(code), scope.asOf);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <StatusPill code={standing} scope="country-standing" />
      {pending && (
        <span title={formatInstant(pending.effectiveFrom)}>
          <StatusPill scope="country-standing" code={pending.status === 'ENABLED' ? 'PENDING_ENABLE' : 'PENDING_DISABLE'} />
        </span>
      )}
    </div>
  );
}

function Audit({ entry, names }: { entry: EnablementRevisionRecord; names: OperatorNames }) {
  const { reason, note } = splitReason(entry.source);
  return (
    <div className="space-y-1 break-words type-value">
      <div>
        操作人　{operatorLabel(entry.registeredBy, names)} · {formatInstant(entry.recordedAt)}
      </div>
      <div>生效时间　{formatInstant(entry.effectiveFrom)}</div>
      {reason && <div>操作原因　{reason}</div>}
      {note && (
        <div>
          {reason ? '补充说明' : '来源单据'}　{note}
        </div>
      )}
    </div>
  );
}

export function EnablementHistory({ scope, code, names }: { scope: Scope; code: string; names: OperatorNames }) {
  const record = scope.byCode.get(code);
  const current = currentEnablement(record, scope.asOf ?? '');
  const pending = pendingChange(record, scope.asOf ?? '');
  const history = [...(record?.history ?? [])].sort((a, b) => b.revision - a.revision);
  return (
    <>
      {pending && (
        <p className="rounded bg-idpxyz-activeItem p-2">
          计划于 {formatInstant(pending.effectiveFrom)} {pending.status === 'ENABLED' ? '启用' : '停用'}，生效前不可重复操作。
        </p>
      )}
      {current ? <Audit entry={current} names={names} /> : scope.asOf && <p className="text-idpxyz-breadcrumb">尚无已生效的登记。</p>}
      {history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-idpxyz-accent">变更历史（{history.length}）</summary>
          {history.map((entry) => (
            <div key={entry.revision} className="mt-2 border-l-2 border-idpxyz-border pl-3">
              <strong>
                第 {entry.revision} 次 · {entry.status === 'ENABLED' ? '启用' : '停用'}
                {entry === current ? '（当前）' : compareEnablementTimes(entry.effectiveFrom, scope.asOf ?? '') > 0 ? '（待生效）' : ''}
              </strong>
              <Audit entry={entry} names={names} />
            </div>
          ))}
        </details>
      )}
    </>
  );
}
