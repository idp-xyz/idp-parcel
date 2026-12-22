import { useEffect, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';

/** 刷新收尾时报什么：答出来了报「已刷新」，没答出来报原因。 */
export type RefreshOutcome = { ok: true } | { ok: false; message?: string };

export interface PartyRefresh {
  onRefresh: () => void;
  /** 有没有一问在途，由调用方给。 */
  refreshing: boolean;
  refreshOutcome: RefreshOutcome;
}

/** 刷新钮：按了转起来，收尾报一句。 */
export function PartyRefreshButton({ onRefresh, refreshing, refreshOutcome }: PartyRefresh) {
  const { addToast } = useToast();
  // 只报用户按钮触发的那一次刷新，且要先看到在途再看到结束：首取或别处触发的重取不冒这一句（做法同 WorkbenchPageTemplate）。
  const requested = useRef(false);
  const seen = useRef(false);
  useEffect(() => {
    if (!requested.current) return;
    if (refreshing) {
      seen.current = true;
      return;
    }
    if (!seen.current) return;
    requested.current = false;
    seen.current = false;
    if (refreshOutcome.ok) addToast({ type: 'success', title: '已刷新' });
    else addToast({ type: 'error', title: '刷新未形成答案', message: refreshOutcome.message });
  }, [refreshing, refreshOutcome, addToast]);

  const handleRefresh = () => {
    if (refreshing) return;
    requested.current = true;
    seen.current = false;
    onRefresh();
  };

  return (
    <Button
      className="text-idpxyz-breadcrumb"
      variant="ghost"
      size="icon"
      onClick={handleRefresh}
      disabled={refreshing}
      title={refreshing ? '刷新中…' : '刷新'}
      aria-label={refreshing ? '刷新中…' : '刷新'}
    >
      <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
    </Button>
  );
}
