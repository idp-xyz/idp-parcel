import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { columnLayout, columnState, moveColumn, readPreferences, shouldVirtualize } from './preferences';
import { rowsToCsv } from '../list-selection';

const ids = ['code', 'name', 'status'];
test('列设置只恢复仍获展示的列，新列按原顺序补入，无关字段不进入偏好', () => {
  const raw = JSON.stringify({ mode: 'standard', columns: [
    { id: 'obsolete', width: 105 }, { id: 'status', pin: 'right', hidden: true, value: 'discard' },
    null, { id: 'code', width: 20 }, { id: 'code', width: 600 },
  ] });
  deepEqual(readPreferences(raw, ids), { mode: 'standard', columns: [
    { id: 'status', hidden: true, pin: 'right' }, { id: 'code', width: 72 }, { id: 'name' },
  ] });
});

test('损坏的存储、非法枚举和极端宽度回退，不保留整表隐藏', () => {
  for (const raw of [null, 'null', '{', '[]', '{"columns":{}}']) {
    deepEqual(readPreferences(raw, ids), { mode: 'auto', columns: ids.map(id => ({ id })) });
  }
  deepEqual(readPreferences('{"mode":"x","columns":[{"id":"code","pin":"__proto__","hidden":true,"width":9999}]}', ['code']),
    { mode: 'auto', columns: [{ id: 'code', width: 960 }] });
  deepEqual(readPreferences(null, []), { mode: 'auto', columns: [] });
});

test('拖动和键盘调序不改原定义，固定列沿用调序后的顺序', () => {
  const original = readPreferences(null, ids).columns;
  const moved = moveColumn(original, 2, 0);
  deepEqual(moveColumn(original, 0, -1), original);
  deepEqual(moveColumn(original, 1, 3), original);
  deepEqual(original.map(c => c.id), ids);
  const state = columnState(moved.map(c => ({ ...c, pin: c.id === 'name' ? 'right' : 'left' })), new Set());
  deepEqual(state.columnOrder, ['status', 'code', 'name']);
  deepEqual(state.columnPinning, { start: ['status', 'code'], end: ['name'] });
});

test('详情收起次要列不覆盖个人选择，返回宽屏恢复，至少有一列', () => {
  const columns = [{ id: 'code', hidden: true }, { id: 'name', width: 253 }, { id: 'status' }];
  const narrow = columnState(columns, new Set(['name', 'status']));
  deepEqual(narrow.columnVisibility, { code: false, name: true, status: false });
  deepEqual(narrow.columnSizing, { name: 253 });
  deepEqual(columnState(columns, new Set()).columnVisibility, { code: false, name: true, status: true });
});

test('固定列按实际列宽累加，左边给勾选列留位置，弹性列吸收余量', () => {
  const layout = columnLayout([
    { id: 'code', size: 80, pin: 'left', custom: false },
    { id: 'region', size: 120, pin: 'left', custom: true },
    { id: 'calling', size: 100, custom: false },
    { id: 'name', size: 160, custom: false, fluid: true },
    { id: 'status', size: 90, pin: 'right', custom: false },
    { id: 'action', size: 100, pin: 'right', custom: false },
  ], 44);
  equal(layout.total, 694);
  equal(layout.stretch, 'name');
  equal(layout.pinnedWidth, 434);
  deepEqual(layout.offsets.get('region'), { side: 'left', offset: 124 });
  deepEqual(layout.offsets.get('status'), { side: 'right', offset: 100 });
  equal(columnLayout([{ id: 'name', size: 250, custom: true }], 0).stretch, undefined);
});

test('只允许经过验证的表启用虚拟滚动，阈值按本次结果计算，用户可随时退回完整渲染', () => {
  const policy = { threshold: 200, estimate: 57 };
  equal(shouldVirtualize(undefined, 'virtual', 10000), false);
  equal(shouldVirtualize(policy, 'auto', 199), false);
  equal(shouldVirtualize(policy, 'auto', 200), true);
  equal(shouldVirtualize(policy, 'virtual', 1), true);
  equal(shouldVirtualize(policy, 'virtual', 0), false);
  equal(shouldVirtualize(policy, 'standard', 10000), false);
});

test('导出使用投影列和全部已选数据，忽略操作列，区号和类似公式的内容按文本处理', () => {
  const rows = [{ code: 'CN', name: '=2+3', calling: '+86' }, { code: 'GB', name: ' @x', calling: '-1' }];
  const csv = rowsToCsv(rows, [{ id: 'calling', header: '区号' }, { id: 'name', header: '名称' }, { id: 'actions', header: '操作' }],
    (r, c) => c.id === 'calling' ? r.calling : c.id === 'name' ? r.name : undefined);
  equal(csv.slice(1), "区号,名称\r\n'+86,'=2+3\r\n-1,' @x\r\n");
});

test('默认固定的是操作列，用户可以取消固定或移动、隐藏操作列', () => {
  const pins = new Map([['action', 'right' as const]]);
  const base = readPreferences(null, ['action', 'name'], pins);
  equal(base.columns[0].pin, 'right');
  const raw = JSON.stringify({ columns: [{ id: 'name' }, { id: 'action', hidden: true }] });
  deepEqual(readPreferences(raw, ['action', 'name'], pins).columns, [{ id: 'name' }, { id: 'action', hidden: true }]);
});

test('新加的选配列默认隐藏，已主动显示的列刷新后仍显示，重置后回到默认', () => {
  const hidden = new Set(['operator', 'city']);
  const columns = ['company', 'operator', 'city'];
  const defaults = readPreferences(null, columns, undefined, hidden);
  deepEqual(defaults.columns.map(c => !!c.hidden), [false, true, true]);
  const old = JSON.stringify({ columns: [{ id: 'operator' }, { id: 'company' }] });
  const saved = readPreferences(old, columns, undefined, hidden);
  deepEqual(saved.columns, [{ id: 'operator' }, { id: 'company' }, { id: 'city', hidden: true }]);
  deepEqual(readPreferences(null, columns, undefined, hidden), defaults);
});
