import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { fieldCaption, nextHelpState, type HelpState } from './field-help';

test('必填标记独立于字段名称，保留重复项序号与名称内部符号', () => {
  deepEqual(fieldCaption('注册号码 *（2）'), { text: '注册号码（2）', required: true });
  deepEqual(fieldCaption('注册地（国家/地区）*'), { text: '注册地（国家/地区）', required: true });
  deepEqual(fieldCaption('尺寸（长*宽）'), { text: '尺寸（长*宽）', required: false });
  deepEqual(fieldCaption('公司编码', true), { text: '公司编码', required: true });
});

test('悬停、聚焦和点按互不抢占，关闭后过期的离开事件不会重新打开帮助', () => {
  equal(nextHelpState('closed', 'enter'), 'hover');
  equal(nextHelpState('hover', 'leave'), 'closed');
  equal(nextHelpState('hover', 'focus'), 'focus');
  equal(nextHelpState('focus', 'leave'), 'focus');
  equal(nextHelpState('hover', 'toggle'), 'pinned');
  equal(nextHelpState('closed', 'toggle'), 'pinned');
  equal(nextHelpState('pinned', 'leave'), 'pinned');
  equal(nextHelpState('pinned', 'toggle'), 'closed');
  for (const current of ['focus', 'hover', 'pinned', 'closed'] as HelpState[]) {
    equal(nextHelpState(nextHelpState(current, 'dismiss'), 'leave'), 'closed');
  }
});
