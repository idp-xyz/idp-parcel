import { test } from 'node:test';
import { deepEqual, ok } from 'node:assert/strict';
import { closeTabsQuestion, unsavedTabsClosedBy } from './close-tabs';
import { closeAll, closeOthers, closeTab, closeToRight, initialWorkspaceState, type WorkspaceState } from './workspace-state';

const tabs = (...ids: string[]): WorkspaceState => ({ ...initialWorkspaceState(), activeTabId: ids[0], tabs: ids.map((id) => ({ id, name: id, pinned: id.startsWith('钉') })) });
const closing = (state: WorkspaceState, operation: (state: WorkspaceState) => WorkspaceState, ...unsaved: string[]) => unsavedTabsClosedBy(state, operation, (id) => unsaved.includes(id));

test('只问这一下真会关掉的那几张', () => {
  const state = tabs('钉住的', '甲', '乙', '丙');
  deepEqual(closing(state, (s) => closeTab(s, '甲'), '甲', '乙'), ['甲']);
  deepEqual(closing(state, (s) => closeTab(s, '甲'), '乙'), [], '关的那张没有没提交的就不问');
  deepEqual(closing(state, (s) => closeOthers(s, '乙'), '钉住的', '甲', '乙', '丙'), ['甲', '丙'], '固定的不随着关');
  deepEqual(closing(state, (s) => closeToRight(s, '甲'), '甲', '丙'), ['丙']);
  deepEqual(closing(state, closeAll, '钉住的', '丙'), ['丙']);
});

test('问句说清是哪张标签、会丢什么', () => {
  const question = closeTabsQuestion(['产品与渠道', '产品与渠道']);
  ok(question.includes('「产品与渠道」标签上有没提交的输入'));
  ok(question.includes('关掉就丢了'));
});
