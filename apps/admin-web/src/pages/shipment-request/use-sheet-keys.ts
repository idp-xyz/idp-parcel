import { useEffect, useRef } from 'react';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { keysTaken } from '../party/party-workspace-parts';

/** 右栏开着时按 Esc 收起它，焦点在格子里也算；`?` 出说明。别的键归列表自己管。 */
export function useSheetKeys({ sheet, blocked, onClose, onHelp }: { sheet: boolean; blocked: boolean; onClose: () => void; onHelp?: () => void }) {
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const handler = useRef<(event: KeyboardEvent) => void>(() => undefined);
  handler.current = (event) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || blocked) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (event.key === 'Escape' && sheet && (!keysTaken(target) || target?.closest('[data-pane="detail"]'))) {
      event.preventDefault();
      onClose();
    } else if (event.key === '?' && onHelp && !keysTaken(target)) {
      event.preventDefault();
      onHelp();
    }
  };
  useEffect(() => {
    if (!active) return;
    // 赶在列表自己的 Esc 前面：不然一下就把详情也收了。
    const listener = (event: KeyboardEvent) => handler.current(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, [active]);
}
