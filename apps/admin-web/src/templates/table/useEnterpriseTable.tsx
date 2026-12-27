import { selectionCell, selectionColumnWidth } from '../selection-checkbox';
import { isValidElement, useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import {
  columnOrderingFeature, columnPinningFeature, columnSizingFeature, columnVisibilityFeature,
  rowSelectionFeature, rowSortingFeature, tableFeatures, useTable,
} from '@tanstack/react-table';
import { usePersonalStorage } from '../../shell/view-scope';
import { useCurrentTabId } from '../current-tab';
import { ColumnSettings, ResizeHandle } from './ColumnSettings';
import { columnLayout, columnState, maxWidth, minWidth, readPreferences, shouldVirtualize, type Pin, type Preferences, type VirtualRows } from './preferences';

const features = tableFeatures({
  columnOrderingFeature, columnPinningFeature, columnSizingFeature, columnVisibilityFeature, rowSelectionFeature, rowSortingFeature,
});
// 页面传进来的已经是最终结果。不注册本地分页、筛选或排序的行模型。
interface Definition {
  id?: string;
  key?: string;
  header: ReactNode;
  width?: string | number;
  sortKey?: string;
  defaultPin?: Pin;
  defaultHidden?: boolean;
}
const idOf = (column: Definition) => column.key ?? column.id!;
function labelOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(labelOf).join('');
  if (isValidElement<{children?: ReactNode; 'aria-label'?: string}>(node)) return node.props['aria-label'] ?? labelOf(node.props.children);
  return '';
}
function sizeOf(width: Definition['width']) {
  if (typeof width === 'number') return width;
  return width?.endsWith('px') ? parseInt(width, 10) : 164;
}

interface Options<Row, Column> {
  name: string;
  columns: Column[];
  collapsed?: Set<string>;
  rows: readonly Row[];
  rowKey: (row: Row, index: number) => string;
  scrollRef: RefObject<HTMLDivElement | null>;
  sort?: { key: string; dir: number };
  selection?: { selected: ReadonlySet<string>; disabledKeys?: ReadonlySet<string> };
  policy?: VirtualRows;
  surface?: 'sidebar' | 'panelBg' | 'editor';
  /** 排在最后时横着滚也留在右边的那一列；人自己固定过右边的列就照人的。 */
  stay?: string;
}

// 同一模板切换子页时按键读取，不把上一次渲染的偏好写进下一张表。
function usePreferences(name: string, columns: Definition[]) {
  const ids = columns.map(idOf);
  const hidden = new Set(columns.filter(c => c.defaultHidden).map(idOf));
  const pins = new Map<string, Pin>();
  for (const c of columns) if (c.defaultPin) pins.set(idOf(c), c.defaultPin);
  const storage = usePersonalStorage();
  const module = useCurrentTabId()?.split('/')[0];
  const key = 'parcel-admin-web:columns:v1:' + JSON.stringify([module, name]);
  const [cache, setCache] = useState(() => ({ storage, key, raw: storage.getItem(key) }));
  if (cache.key !== key || cache.storage !== storage) setCache({ storage, key, raw: storage.getItem(key) });
  const current = readPreferences(cache.raw, ids, pins, hidden);
  const defaults = readPreferences(null, ids, pins, hidden);
  function save(next: Preferences) {
    const raw = JSON.stringify(next) === JSON.stringify(defaults) ? null : JSON.stringify(next);
    if (raw === null) storage.removeItem(key);
    else storage.setItem(key, raw);
    setCache({ storage, key, raw });
  }
  return { current, defaults, save };
}

export function useEnterpriseTable<Row, Column extends Definition>({
  name, columns, rows, rowKey, collapsed = new Set(), selection, sort, scrollRef, policy, surface = 'panelBg', stay,
}: Options<Row, Column>) {
  const prefs = usePreferences(name, columns);
  const { current } = prefs;
  const byId = new Map(columns.map(c => [idOf(c), c]));
  const labels = new Map(columns.map((c, i) => [idOf(c), labelOf(c.header) || '第 ' + (i + 1) + ' 列']));
  const state = columnState(current.columns, collapsed);
  const sorted = columns.find(c => c.sortKey && c.sortKey === sort?.key);
  const data = useMemo(() => rows.map((row, index) => ({ key: rowKey(row, index), row })), [rows, rowKey]);
  const table = useTable({
    features, data, getRowId: item => item.key,
    columns: columns.map(c => ({ id: idOf(c), size: sizeOf(c.width), minSize: minWidth, maxSize: maxWidth })),
    manualSorting: true,
    enableRowSelection: row => !!selection && !selection.disabledKeys?.has(row.id),
    state: {
      ...state,
      sorting: sort && sorted ? [{ id: idOf(sorted), desc: sort.dir < 0 }] : [],
      rowSelection: Object.fromEntries(Array.from(selection?.selected ?? [], key => [key, true as const])),
    },
  }, () => null);
  const visible = [...table.getStartVisibleLeafColumns(), ...table.getCenterVisibleLeafColumns(), ...table.getEndVisibleLeafColumns()];
  const body = table.getRowModel().rows;
  const virtual = shouldVirtualize(policy, current.mode, rows.length);
  const leading = selection ? selectionColumnWidth : 0;
  const layout = columnLayout(visible.map(c => ({
    id: c.id, size: c.getSize(), fluid: byId.get(c.id)?.width === undefined, custom: state.columnSizing[c.id] !== undefined,
    pin: c.getIsPinned() === 'start' ? 'left' : c.getIsPinned() === 'end' ? 'right' : undefined,
  })), leading);
  const fixed = virtual || layout.offsets.size > 0 || visible.some(c => state.columnSizing[c.id] !== undefined);
  const [available, setAvailable] = useState(0);
  const pinned = layout.offsets.size > 0;
  const staying = stay !== undefined && visible[visible.length - 1]?.id === stay && !layout.offsets.has(stay) ? stay : null;
  const watched = pinned || staying !== null;
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container || !watched) return;
    // 只有被横向滚动遮住的边界需要分隔线，滚动时不重绘所有行。
    const edges = () => {
      const x = container.scrollLeft;
      const end = container.scrollWidth - container.clientWidth;
      container.style.setProperty('--table-start-edge', x > 0 ? 'inset -1px 0 var(--idpxyz-border)' : 'none');
      container.style.setProperty('--table-end-edge', x > 0 && x < end - 1 ? 'inset 1px 0 var(--idpxyz-border)' : 'none');
      container.style.setProperty('--table-stay-edge', x < end - 1 ? 'inset 1px 0 var(--idpxyz-border)' : 'none');
    };
    const measure = () => {
      if (container.clientWidth) setAvailable(container.clientWidth);
      edges();
    };
    container.addEventListener('scroll', edges, { passive: true });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    const tableElement = container.querySelector('table');
    if (tableElement) observer.observe(tableElement);
    return () => {
      observer.disconnect();
      container.removeEventListener('scroll', edges);
      container.style.removeProperty('--table-start-edge');
      container.style.removeProperty('--table-end-edge');
      container.style.removeProperty('--table-stay-edge');
    };
  }, [scrollRef, watched, rows.length, layout.total]);
  const freeze = pinned && available >= layout.pinnedWidth + 96;
  // 列表窄到只剩一两列、或人自己固定的几列已经占满时不留：留着的那一列会盖住正要看的那一列。
  const stays = staying !== null && available >= (freeze ? Math.max(320, layout.pinnedWidth + (layout.widths.get(staying) ?? 0) + 96) : 320);
  const tableStyle: CSSProperties | undefined = fixed ? {
    tableLayout: 'fixed', width: layout.stretch ? '100%' : layout.total, minWidth: layout.total,
  } : undefined;
  const colgroup = fixed ? (
    <colgroup>
      {selection && <col style={{ width: leading }} />}
      {visible.map(c => <col key={c.id} style={{ width: c.id === layout.stretch ? undefined : c.getSize() }} />)}
    </colgroup>
  ) : null;
  const left = table.getStartVisibleLeafColumns();
  const leftEdge = left[left.length - 1]?.id ?? null;
  const rightEdge = table.getEndVisibleLeafColumns()[0]?.id;
  function cell(id: string | null, header = false, active = false, tint?: string): CSSProperties | undefined {
    const pin = id === null ? { side: 'left', offset: 0 } : layout.offsets.get(id);
    const base: CSSProperties = header ? {
      position: surface === 'sidebar' ? 'sticky' : 'relative',
      ...(fixed ? { whiteSpace: 'normal', overflowWrap: 'anywhere' } : {}),
    } : fixed ? { overflowWrap: 'anywhere', overflow: 'hidden' } : {};
    if (id === null) Object.assign(base, selectionCell);
    if (id !== null && id === staying && stays) return {
      ...base, position: 'sticky', right: 0, zIndex: header ? 12 : 1,
      backgroundColor: 'var(--idpxyz-' + (active ? 'activeItem' : surface) + ')',
      // 行上自己的底色是半透明的，照样叠在不透的底上，这一格才和同一行别的格一个颜色。
      backgroundImage: tint && !active ? `linear-gradient(${tint}, ${tint})` : undefined,
      boxShadow: 'var(--table-stay-edge, none)',
    };
    if (!pin || !freeze) return id === null || header || fixed ? base : undefined;
    const color = active ? 'activeItem' : surface;
    return {
      ...base, position: 'sticky', [pin.side]: pin.offset, zIndex: header ? 12 : 1,
      backgroundColor: 'var(--idpxyz-' + color + ')',
      boxShadow: id === leftEdge ? 'var(--table-start-edge, none)' :
        id === rightEdge ? 'var(--table-end-edge, none)' : undefined,
    };
  }
  function handle(id: string) {
    return <ResizeHandle label={labels.get(id)!} width={layout.widths.get(id)!}
      resize={width => prefs.save({ ...current, columns: current.columns.map(c => c.id === id ? { ...c, width } : c) })} />;
  }
  return {
    columns: visible.map(c => byId.get(c.id)!),
    rows: body, virtual, fixed, cell, colgroup, tableStyle, handle,
    settings: columns.length > 0 && <ColumnSettings key={name} {...prefs} labels={labels} collapsed={collapsed} policy={policy} />,
  };
}
