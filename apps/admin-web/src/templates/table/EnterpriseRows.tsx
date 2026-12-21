import { scrollDeltaToReveal } from '../workbench';
import { memo, useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

interface Model<Row> {
  id: string;
  original: { row: Row };
  getIsSelected(): boolean;
  getCanSelect(): boolean;
}
type RowProps = {
  'data-row-key': string;
  'data-index': number;
  'aria-rowindex': number;
  ref?: (element: HTMLTableRowElement | null) => void;
  onKeyDownCapture: (event: KeyboardEvent<HTMLTableRowElement>) => void;
};
interface Props<Row> {
  rows: Model<Row>[];
  scrollRef: RefObject<HTMLDivElement | null>;
  estimate?: number;
  columns: number;
  initialOffset?: number;
  selectedKey?: string | null;
  toggle?: (key: string) => void;
  children: (row: Row, model: Model<Row>, props: RowProps) => ReactNode;
}

// 只处理行本身的键盘事件。单元格控件、详情开关及工作台全局方向键继续走原有语义。
function rowKeys<Row>(owner: Props<Row>, index: number, focus: (index: number) => void) {
  return (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const item = owner.rows[index];
    if (event.key === ' ' && owner.toggle && item.getCanSelect()) {
      event.preventDefault();
      owner.toggle(item.id);
      return;
    }
    const page = Math.max(1, Math.floor((owner.scrollRef.current?.clientHeight ?? 0) / Math.max(1, event.currentTarget.offsetHeight)) - 1);
    const targets: Record<string, number> = { Home: 0, End: owner.rows.length - 1, PageUp: index - page, PageDown: index + page };
    if (owner.selectedKey === undefined) {
      targets.ArrowUp = index - 1;
      targets.ArrowDown = index + 1;
    }
    if (!Object.prototype.hasOwnProperty.call(targets, event.key)) return;
    event.preventDefault();
    focus(Math.max(0, Math.min(owner.rows.length - 1, targets[event.key])));
  };
}

export function revealTableRow(list: HTMLElement, row: HTMLElement) {
  // 表头粘在顶上，横向滚动条占着底边。外框的底边含滚动条，用它当可视底，最后一行会停在滚动条后面。
  const header = list.querySelector('thead')?.getBoundingClientRect().height ?? 0;
  const listBox = list.getBoundingClientRect();
  const rowBox = row.getBoundingClientRect();
  const style = getComputedStyle(list);
  const borderTop = Number.parseFloat(style.borderTopWidth) || 0;
  const borderBottom = Number.parseFloat(style.borderBottomWidth) || 0;
  const layoutBar = Math.max(0, list.offsetHeight - list.clientHeight - borderTop - borderBottom);
  // 不占高度的覆盖式滚动条量不出来：内容比可视区宽时，底边仍按一条滚动条让出。
  const overlayBar = layoutBar < 1 && list.scrollWidth > list.clientWidth + 1 ? 16 : 0;
  list.scrollTop += scrollDeltaToReveal({
    listTop: listBox.top + borderTop,
    listBottom: listBox.bottom,
    rowTop: rowBox.top,
    rowBottom: rowBox.bottom,
    header,
    bottom: borderBottom + layoutBar + overlayBar,
  });
}

function focusRow(container: HTMLElement | null, index: number) {
  const target = container?.querySelector<HTMLElement>('tr[data-index="' + index + '"]');
  if (!target) return false;
  target.focus({ preventScroll: true });
  if (container) revealTableRow(container, target);
  return true;
}

export function EnterpriseRows<Row>(props: Props<Row>) {
  if (props.estimate) return <Windowed {...props} />;
  return props.rows.map((model, index) => props.children(model.original.row, model, {
    'data-row-key': model.id, 'data-index': index, 'aria-rowindex': index + 2,
    onKeyDownCapture: rowKeys(props, index, i => focusRow(props.scrollRef.current, i)),
  }));
}

function Spacer({ height, columns }: { height: number; columns: number }) {
  if (height <= 0) return null;
  return <tr aria-hidden="true"><td colSpan={columns} style={{ height, padding: 0, border: 0 }} /></tr>;
}

// 滚动只更新进出可视区的行。父级的列、数据或权限变化时仍会重绘现有行。
type WindowRowProps<Row> = {
  owner: Props<Row>;
  index: number;
  measure: NonNullable<RowProps['ref']>;
  focus: (index: number) => void;
};
function RenderWindowRow<Row>({ owner, index, measure, focus }: WindowRowProps<Row>) {
  const model = owner.rows[index];
  return owner.children(model.original.row, model, {
    'data-row-key': model.id, 'data-index': index, 'aria-rowindex': index + 2,
    ref: measure, onKeyDownCapture: rowKeys(owner, index, focus),
  });
}
const WindowRow = memo(RenderWindowRow) as typeof RenderWindowRow;

function Windowed<Row>(props: Props<Row>) {
  const { rows, scrollRef, estimate, columns, selectedKey, initialOffset = 0 } = props;
  const [header, setHeader] = useState(34);
  const previous = useRef(initialOffset > 0 ? selectedKey : null);
  const pendingFocus = useRef<number | null>(null);
  const getItemKey = useCallback((index: number) => rows[index].id, [rows]);
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLTableRowElement>({
    count: rows.length, getScrollElement: () => scrollRef.current,
    getItemKey, estimateSize: () => estimate!,
    overscan: 6, initialOffset, scrollMargin: header, scrollPaddingStart: header,
    // 让 ResizeObserver 批量测量，不在挂载每一行时强制同步布局。保活标签被隐藏时忽略零高。
    measureElement: (el, entry, instance) => {
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? (entry ? el.offsetHeight : 0);
      return height || instance.itemSizeCache.get(el.dataset.rowKey!) || estimate!;
    },
  });
  useLayoutEffect(() => {
    const head = scrollRef.current?.querySelector('thead');
    if (!head) return;
    const observer = new ResizeObserver(() => { if (head.offsetHeight) setHeader(head.offsetHeight); });
    observer.observe(head);
    return () => observer.disconnect();
  }, [scrollRef]);
  const items = virtualizer.getVirtualItems();
  const first = items[0];
  const last = items[items.length - 1];
  const focus = useRef((index: number) => {
    if (focusRow(scrollRef.current, index)) return;
    pendingFocus.current = index;
    virtualizer.scrollToIndex(index, { align: 'auto' });
  }).current;
  useLayoutEffect(() => {
    if (pendingFocus.current !== null && focusRow(scrollRef.current, pendingFocus.current)) pendingFocus.current = null;
    if (previous.current === selectedKey) return;
    previous.current = selectedKey;
    const index = rows.findIndex(r => r.id === selectedKey);
    if (index < 0 || items.some(item => item.index === index)) return;
    if (scrollRef.current?.contains(document.activeElement)) pendingFocus.current = index;
    virtualizer.scrollToIndex(index, { align: 'auto' });
  });
  return (
    <>
      <Spacer columns={columns} height={first ? first.start - header : 0} />
      {items.map(item => <WindowRow key={item.key} owner={props} index={item.index} measure={virtualizer.measureElement} focus={focus} />)}
      <Spacer columns={columns} height={virtualizer.getTotalSize() - (last ? last.end - header : 0)} />
    </>
  );
}
