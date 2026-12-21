// 持久化白名单只含列标识和呈现选项。数据、筛选、勾选、光标和滚动位置各自仍归页面管理。
export type Pin = 'left' | 'right';
export type Mode = 'auto' | 'standard' | 'virtual';
export type ColumnPreference = { id: string; hidden?: boolean; width?: number; pin?: Pin };
export type Preferences = { columns: ColumnPreference[]; mode: Mode };
export type VirtualRows = { estimate: number; threshold: number };
export const minWidth = 72;
export const maxWidth = 960;
export const clampWidth = (width: number) => Math.min(maxWidth, Math.max(minWidth, Math.round(width)));

export function readPreferences(raw: string | null, ids: string[], pins = new Map<string, Pin>(), hidden = new Set<string>()): Preferences {
  const remaining = new Set(ids);
  const columns: ColumnPreference[] = [];
  let saved;
  try { saved = raw ? JSON.parse(raw) : null; } catch { saved = null; }
  if (Array.isArray(saved?.columns)) {
    for (const item of saved.columns) {
      if (!remaining.delete(item?.id)) continue;
      const column: ColumnPreference = { id: item.id };
      if (item.hidden === true) column.hidden = true;
      if (item.pin === 'left' || item.pin === 'right') column.pin = item.pin;
      if (Number.isFinite(item.width)) column.width = clampWidth(item.width);
      columns.push(column);
    }
  }
  for (const id of remaining) {
    const column: ColumnPreference = { id };
    if (pins.has(id)) column.pin = pins.get(id);
    if (hidden.has(id)) column.hidden = true;
    columns.push(column);
  }
  if (columns.length && columns.every(c => c.hidden)) delete columns[0].hidden;
  const mode = saved?.mode === 'standard' || saved?.mode === 'virtual' ? saved.mode : 'auto';
  return { columns, mode };
}

export function shouldVirtualize(policy: VirtualRows | undefined, mode: Mode, count: number) {
  return !!policy && count > 0 && (mode === 'virtual' || (mode === 'auto' && count >= policy.threshold));
}

export function moveColumn(columns: ColumnPreference[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= columns.length || to >= columns.length) return columns;
  const next = columns.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function columnState(columns: ColumnPreference[], collapsed: ReadonlySet<string>) {
  // 自动收起只影响当下的分栏。若用户保留的全是次要列，至少展示其中一列。
  const shown = columns.filter(c => !c.hidden && !collapsed.has(c.id));
  const visible = new Set((shown.length ? shown : columns.filter(c => !c.hidden).slice(0, 1)).map(c => c.id));
  return {
    columnOrder: columns.map(c => c.id),
    columnVisibility: Object.fromEntries(columns.map(c => [c.id, visible.has(c.id)])),
    columnSizing: Object.fromEntries(columns.flatMap(c => c.width ? [[c.id, c.width]] : [])),
    columnPinning: {
      start: columns.filter(c => c.pin === 'left').map(c => c.id),
      end: columns.filter(c => c.pin === 'right').map(c => c.id),
    },
  };
}

// 固定布局只用于虚拟行或用户手动调宽、固定列。留一个非固定列吸收余量，避免滚动时固定列的偏移失准。
export function columnLayout(columns: {id: string; size: number; pin?: Pin; custom: boolean; fluid?: boolean}[], leading: number) {
  const widths = new Map(columns.map(c => [c.id, c.size]));
  const flexible = columns.filter(c => !c.pin && !c.custom);
  const stretch = flexible.find(c => c.fluid) ?? flexible[0];
  const offsets = new Map<string, {side: Pin; offset: number}>();
  let left = leading;
  let right = 0;
  for (const c of columns) {
    if (c.pin === 'left') {
      offsets.set(c.id, { side: 'left', offset: left });
      left += c.size;
    }
  }
  for (const c of columns.slice().reverse()) {
    if (c.pin === 'right') {
      offsets.set(c.id, { side: 'right', offset: right });
      right += c.size;
    }
  }
  const total = columns.reduce((sum, c) => sum + c.size, leading);
  return { widths, offsets, stretch: stretch?.id, total, pinnedWidth: left + right };
}
