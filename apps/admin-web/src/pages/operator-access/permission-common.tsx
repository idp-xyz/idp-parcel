import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { formatInstant } from '../catalogue-view';
import { selectClass } from '../party/PublicationFormFields';
import type { OperatorGrantRecord } from './api';
import { grantStandingAt, grantStandingLabels } from './presentation';
import type { useGrantBatch } from './use-grant-batch';
import { StatusPill } from '../../components/StatusPill';
import { statusToneBanner } from '../../components/status-tone';

export const compactSelect = `${selectClass} min-w-0 !h-7 !py-0`;
export const period = (grant: OperatorGrantRecord) =>
  `${formatInstant(grant.effectiveStartsAt)} 至 ${grant.effectiveEndsAt ? formatInstant(grant.effectiveEndsAt) : '长期有效'}`;

// 面板开着时跨过生效、到期或撤销时刻，主动刷新判定，不用管理员重开页面。
export function useGrantClock(grants: OperatorGrantRecord[], until?: string) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const next = grants.flatMap((grant) => [grant.effectiveStartsAt, grant.effectiveEndsAt, grant.revocation?.revokedAt]).concat(until)
      .map((time) => Date.parse(time ?? '')).filter((at) => at > now.getTime()).sort((a, b) => a - b)[0];
    if (!next) return;
    const timer = window.setTimeout(() => setNow(new Date()), Math.min(2147483647, Math.max(1, next - Date.now() + 1)));
    return () => window.clearTimeout(timer);
  }, [grants, now, until]);
  return now;
}

const tones = { effective: 'good', pending: 'info', revoked: 'warn', expired: 'muted' } as const;

export function GrantState({ grant, now }: { grant: OperatorGrantRecord; now: Date }) {
  const state = grantStandingAt(grant, now);
  return (
    <div className="flex flex-col items-start gap-1">
      <StatusPill tone={tones[state]} label={grantStandingLabels[state]} />
      {state === 'pending' && <span className="type-caption text-idpxyz-textMuted">{formatInstant(grant.effectiveStartsAt)}</span>}
      {grant.revocation && state !== 'revoked' && state !== 'expired' && (
        <span className="type-caption text-idpxyz-textMuted">{formatInstant(grant.revocation.revokedAt)} 撤销</span>
      )}
    </div>
  );
}

export function PermissionWarnings({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <div className={`flex items-start gap-2 rounded border px-3 py-2 type-body ${statusToneBanner.warning}`}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="space-y-1">{items.map((item) => <p key={item}>{item}</p>)}</div>
    </div>
  );
}

export function FailedChanges({ batch }: { batch: ReturnType<typeof useGrantBatch> }) {
  return (
    <div role="alert" className="space-y-2 type-body">
      <h3 className="font-semibold">已保存 {batch.saved} 项，另有 {batch.failures.length} 项未确认</h3>
      {batch.failures.map(({ change, text }) => (
        <p key={change.key} className="break-words">{change.label} · <span className="text-idpxyz-danger">{text}</span></p>
      ))}
    </div>
  );
}
