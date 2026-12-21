import { pageTitleById } from '../navigation';
import { tabHasUnsavedInput, tabsWithUnsavedInput } from '../templates/unsaved-input';
import { enterStationWith } from './station-entry';
import { moduleIdOfTab } from './workspace-state';

/**
 * 从外壳里的链接点进作业台：先问一句再走（有没提交输入的标签时），判断在 station-entry.ts。
 *
 * 直接读取尚有未提交输入的标签，无需从浏览器读取工作区。
 */
export function enterStation(address: string): boolean {
  return enterStationWith(address, {
    openTabIds: tabsWithUnsavedInput,
    hasUnsavedInput: tabHasUnsavedInput,
    titleOf: (tabId) => pageTitleById[moduleIdOfTab(tabId)] ?? tabId,
    ask: (message) => window.confirm(message),
    go: (hash) => {
      window.location.hash = hash;
    },
  });
}
