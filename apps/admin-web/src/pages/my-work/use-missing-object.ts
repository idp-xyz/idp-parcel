import { usePersonalStorage } from '../../shell/view-scope';
import { useEffect } from 'react';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { hashForTab } from '../../shell/workspace-state';
import { useCurrentTabId } from '../../templates/current-tab';
import { recentObjectFromHash, withdrawRecentObject } from './recent-objects';

/**
 * 对象页读回来答了「没有这个对象」时调：把这张标签的地址从最近对象里撤回，理由见 recent-objects.ts 的头注。
 *
 * 撤的是本页所在标签的地址，不是地址栏当下的：标签保活之后几张页同时挂着，答复回来时人可能已经切走了。同一份正文
 * 摆在列表页右栏里时，所在标签是列表、不是对象地址，这里什么也不做。标签重新激活时外壳会再记一次，所以激活也算
 * 一次触发，跟在它后面再撤。
 */
export function useWithdrawMissingObject(missing: boolean): void {
  const storage = usePersonalStorage();
  const tabId = useCurrentTabId();
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  useEffect(() => {
    if (!missing || !active || tabId === undefined) return;
    const address = recentObjectFromHash(hashForTab(tabId));
    if (address) withdrawRecentObject(storage, address);
  }, [missing, active, tabId, storage]);
}
