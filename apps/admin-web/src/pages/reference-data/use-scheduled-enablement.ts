import { useEffect } from 'react';
import type { EnablementKind } from './api';
import { useEnablement } from './EnablementControls';
import { pendingChange } from './enablement-model';

// 国家、币种及其关联详情共用同一判据。仅在定时记录到点后刷新，以读回的状态决定动作。
export function useScheduledEnablement(kind: EnablementKind) {
  const scope = useEnablement(kind);
  const { asOf, byCode, reload } = scope;
  let next = Number.POSITIVE_INFINITY;
  for (const record of byCode.values()) {
    const change = pendingChange(record, asOf ?? '');
    if (change) next = Math.min(next, Date.parse(change.effectiveFrom));
  }
  useEffect(() => {
    if (!asOf || !Number.isFinite(next)) return;
    // 以同一份响应里的服务器时间推算，避免本机时钟快慢造成提前切换。
    const timer = window.setTimeout(reload, Math.min(2147483647, Math.max(0, next - Date.parse(asOf)) + 100));
    const wake = () => {
      if (!document.hidden) reload();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [asOf, next, reload]);
  return scope;
}
