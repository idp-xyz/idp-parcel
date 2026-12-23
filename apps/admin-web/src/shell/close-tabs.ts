// 人点了关标签、真关之前的那一问（纯 TypeScript，node:test 直接测）。标签一关，页面连同没提交的输入一起卸掉，重新打开也回不来。
// 页面办完事自己关自己、回到另一张，不经这里。

import { tabsWithUnsavedInput, titlesPreview } from './station-entry';
import type { WorkspaceState } from './workspace-state';

/** 这一下会关掉哪几张带着没提交输入的标签。固定着的不随「关其他」走，所以照关完还剩谁来算。 */
export function unsavedTabsClosedBy(state: WorkspaceState, operation: (state: WorkspaceState) => WorkspaceState, hasUnsavedInput: (tabId: string) => boolean): string[] {
  const kept = new Set(operation(state).tabs.map((tab) => tab.id));
  return tabsWithUnsavedInput(state.tabs.map((tab) => tab.id).filter((id) => !kept.has(id)), hasUnsavedInput);
}

export function closeTabsQuestion(titles: readonly string[]): string {
  return `「${titlesPreview(titles)}」标签上有没提交的输入，关掉就丢了。\n\n还是要关吗？`;
}
