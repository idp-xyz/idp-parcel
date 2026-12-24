import { useId, useLayoutEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode, type RefObject, type UIEventHandler } from 'react';
import { ChevronRight, MoreHorizontal } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Guides, under } from './party-workspace-parts';

/** 行尾那一枚：这一行接下来该办的一件事。 */
export interface NextStep {
  label: string;
  title: string;
  run: () => void;
}
export interface TreePlace {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  /** 上面各层在这一行还要不要接着往下画竖线。 */
  guides: readonly boolean[];
  /** 下面还有东西的才有。 */
  open?: boolean;
}
export interface TreeColumn {
  key: string;
  header: string;
  width: number;
  /** 金额这类靠右摆的列，列头跟着靠右。 */
  end?: boolean;
}
export interface LineLook {
  kind: string;
  /** 落点、过去的……各页自己认的那几样。 */
  marks?: Readonly<Record<`data-${string}`, string | undefined>>;
  /** 右栏里看得到它的。 */
  selectable: boolean;
  /** 拿得起来的；`held` 是正拿着的就是它。 */
  lift?: { start: (event: PointerEvent) => void; held: boolean };
  drop?: string;
  name: ReactNode;
  /** 一句话横跨各列；不给就逐列摆 `cell`。 */
  words?: ReactNode;
  cell?: (column: string) => ReactNode;
  next: NextStep | null;
  /** 点一下是打开它、双击才是展开收起的那几行。 */
  folds?: boolean;
  /** 同一层里有的行能展开：不能展开的也空出箭头那一格，名称才对得齐。 */
  spaced?: boolean;
}
export interface TreeStage {
  scroll: { ref: RefObject<HTMLDivElement | null>; style?: CSSProperties; onScroll?: UIEventHandler };
  stageRef: RefObject<HTMLDivElement | null>;
}
const headHeight = 32;

/** 层级视图：行多时只画看得见的几十行，名称那一列横着滚也留在左边。每一行写什么、能做什么由各页给（`look`）。 */
export function WorkspaceTree<Row extends TreePlace>({
  label,
  heading,
  className = '',
  rows,
  columns,
  nameWidth = 230,
  endWidth = 112,
  current,
  selected,
  scroll,
  stageRef,
  look,
  onPick,
  onToggle,
  onMenu,
}: TreeStage & {
  label: string;
  heading: ReactNode;
  className?: string;
  rows: readonly Row[];
  columns: readonly TreeColumn[];
  nameWidth?: number;
  endWidth?: number;
  current: string | null;
  /** 右栏里看着的、表单正在办的那一行。 */
  selected: string | null;
  look: (row: Row) => LineLook;
  onPick: (row: Row) => void;
  onToggle: (row: Row) => void;
  onMenu: (row: Row, x: number, y: number) => void;
}) {
  const id = useId();
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.ref.current,
    estimateSize: (i) => (rows[i].level === 0 ? 46 : 44),
    getItemKey: (i) => rows[i].key,
    overscan: 12,
    scrollMargin: headHeight,
    scrollPaddingStart: headHeight,
    scrollPaddingEnd: 10,
    paddingEnd: 72,
  });
  useLayoutEffect(() => virtual.measure(), [rows, virtual]);
  const at = current === null ? -1 : rows.findIndex((r) => r.key === current);
  const shown = useRef(current);
  useLayoutEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    if (at >= 0) virtual.scrollToIndex(at);
  }, [current, at, virtual]);
  const items = virtual.getVirtualItems();
  const layout = {
    '--bp-cols': [`minmax(${nameWidth}px,1fr)`, ...columns.map((c) => c.width + 'px'), endWidth + 'px'].join(' '),
    minWidth: nameWidth + endWidth + columns.reduce((sum, c) => sum + c.width + 12, 12) + 20,
  } as CSSProperties;
  const inert = (target: EventTarget) => target instanceof Element && !!target.closest('button,a');
  return (
    <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-scroll" data-pane="list">
      <div ref={stageRef} role="treegrid" aria-label={label} aria-rowcount={rows.length + 1} aria-activedescendant={items.some((i) => i.index === at) ? id + at : undefined} tabIndex={0} className={'sw-tree ws-tree ' + className} style={layout}>
        <div role="rowgroup" className="sw-head">
          <div role="row" aria-rowindex={1} className="sw-row sw-row-head">
            <div role="columnheader" className="bp-stick flex items-center gap-2 pl-3">
              {heading}
            </div>
            {columns.map((c) => (
              <div key={c.key} role="columnheader" className={'truncate' + (c.end ? ' text-right' : '')}>
                {c.header}
              </div>
            ))}
            <div role="columnheader">
              <span className="sr-only">下一步与更多操作</span>
            </div>
          </div>
        </div>
        <div role="rowgroup" style={{ height: virtual.getTotalSize() - headHeight, position: 'relative' }}>
          {items.map((item) => {
            const row = rows[item.index];
            const line = look(row);
            const { lift, next } = line;
            return (
              <div
                key={item.key}
                role="row"
                id={id + item.index}
                aria-rowindex={item.index + 2}
                aria-level={row.level + 1}
                aria-posinset={row.position}
                aria-setsize={row.siblings}
                aria-expanded={row.open}
                aria-selected={line.selectable ? row.key === selected : undefined}
                data-kind={line.kind}
                data-level={row.level}
                data-key={row.key}
                {...line.marks}
                data-current={current === row.key || undefined}
                data-drop={line.drop}
                data-lifted={lift?.held || undefined}
                data-draggable={lift ? '' : undefined}
                className="sw-row sw-row-body bp-row"
                style={{ height: item.size, transform: `translateY(${item.start - headHeight}px)` }}
                onPointerDown={lift?.start}
                onClick={(e) => {
                  if (!inert(e.target)) onPick(row);
                }}
                onDoubleClick={(e) => {
                  if (line.folds && row.open !== undefined && !inert(e.target)) onToggle(row);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onMenu(row, e.clientX, e.clientY);
                }}
              >
                <div role="gridcell" className="sw-name bp-stick">
                  <Guides row={row} />
                  {row.open !== undefined ? (
                    <button type="button" tabIndex={-1} className="sw-twisty" aria-label={row.open ? '收起' : '展开'} onClick={() => onToggle(row)}>
                      <ChevronRight aria-hidden className={'h-3.5 w-3.5 transition-transform' + (row.open ? ' rotate-90' : '')} />
                    </button>
                  ) : (
                    <span className={line.words === undefined && row.level > 0 && !line.spaced ? 'w-[6px] shrink-0' : 'w-[14px] shrink-0'} />
                  )}
                  {line.name}
                </div>
                {line.words === undefined ? (
                  columns.map((c) => (
                    <div key={c.key} role="gridcell" className="min-w-0 overflow-hidden">
                      {line.cell?.(c.key)}
                    </div>
                  ))
                ) : (
                  <div role="gridcell" className="min-w-0" style={{ gridColumn: 'span ' + columns.length }}>
                    {line.words}
                  </div>
                )}
                <div role="gridcell" className="bp-end">
                  {next ? (
                    <button type="button" tabIndex={-1} className="bp-next" title={next.title} onClick={next.run}>
                      {next.label}
                    </button>
                  ) : null}
                  <button type="button" tabIndex={-1} className="sw-icon bp-more" aria-haspopup="menu" aria-label="更多操作" title="更多操作（右键也可以）" onClick={(e) => onMenu(row, ...under(e.currentTarget))}>
                    <MoreHorizontal aria-hidden className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** 淡色的一句，太长截断，悬停看全。 */
export const Quiet = ({ children, title }: { children: ReactNode; title?: string }) => (
  <span className="block truncate text-idpxyz-breadcrumb" title={title ?? (typeof children === 'string' ? children : undefined)}>
    {children}
  </span>
);
/** 一格两行：上面是要看的，下面小字补充。 */
export const Pair = ({ first, second, title }: { first: ReactNode; second?: ReactNode; title?: string }) => (
  <span className="block min-w-0" title={title}>
    <span className="block truncate leading-[18px]">{first}</span>
    {second ? <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{second}</span> : null}
  </span>
);
export const toneText = {
  good: '',
  muted: 'text-idpxyz-breadcrumb',
  info: 'text-[color:var(--ds-status-info-fg)]',
  warn: 'text-[color:var(--ds-status-warning-fg)]',
  bad: 'text-idpxyz-danger',
} as const;
