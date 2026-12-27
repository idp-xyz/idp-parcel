import { downloadTextFile } from './download-text-file';
import { useEnterpriseTable } from './table/useEnterpriseTable';
import { EnterpriseRows, revealTableRow } from './table/EnterpriseRows';
import type { VirtualRows } from './table/preferences';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, RefreshCw, Search } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { NoResults } from '../components/states';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useSplitResize, useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { pageTitleById } from '../navigation';
import { CursorPaginationBar, type ListCursorPaginationProps } from './ListPageTemplate';
import { useAddressSavedViews } from './saved-address-view';
import { clearSelection, rowsToCsv, selectedOnPage, toggleAllOnPage, toggleSelected } from './list-selection';
import { skeletonOf } from './loading-shape';
import { PageSelectAllCheckbox, stopRowEvent } from './selection-checkbox';
import { StateSlot, type StateSlotProps, type TemplateViewState } from './state-slot';
import { actionColumnKey, listRatioCap, stepSelection, workbenchDetailMinWidth, workbenchKeyAction, type WorkbenchFocus, type WorkbenchSort } from './workbench';
import { useTabViewRef } from './workspace-view-state';

/** 命令头里的一格指标。可点即筛选，active 表示它正是当前筛选。custom 替换数值位（如进度条）。 */
export interface WorkbenchKpi {
  label: string;
  value: ReactNode;
  tone?: string;
  icon?: ReactNode;
  pulse?: boolean;
  active?: boolean;
  onClick?: () => void;
  custom?: ReactNode;
}

/** 工具条上的状态胶囊，带计数。 */
export interface WorkbenchChip {
  id: string;
  label: ReactNode;
  count?: number;
  active: boolean;
  onClick: () => void;
}

/** 圈进批量动作的行，按 rowKey 记。 */
export interface WorkbenchSelection {
  /** 不可操作的行不参与逐行选择和表头全选。 */
  disabledKeys?: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}

export interface WorkbenchColumn<Row> {
  key: string;
  header: ReactNode;
  /** 给了才能点表头排序；值交给 onSort。 */
  sortKey?: string;
  right?: boolean;
  /** 详情栏打开时收起的次要列，让列表在窄栏里仍读得清主身份与状态。 */
  hideWhenDetailOpen?: boolean;
  /** 只在详情里读，不进目录列。目录用来扫身份和状态；打开这一版才要看的决定放这里。 */
  detailOnly?: boolean;
  /** 只在目录表里。详情里同一件事由 detailOnly 的行来写，不排第二遍。 */
  tableOnly?: boolean;
  /** 列表可用宽度达到此像素值才展示；随分栏拖动和窗口缩放更新，与详情是否打开无关。 */
  minListWidth?: number;
  width?: string;
  defaultHidden?: boolean;
  defaultPin?: 'left' | 'right';
  /** 导出列需明确给出文本，避免导出动作、隐藏字段或界面内部标识。 */
  csvText?: (row: Row) => string;
  render: (row: Row) => ReactNode;
}

/** 模板自己管着状态的几个控件，交给自排页头的页面摆。 */
export interface WorkbenchHeadParts {
  /** 接在检索框上，`/` 才聚得到它。 */
  searchRef: RefObject<HTMLInputElement | null>;
  settings: ReactNode;
  refresh: ReactNode;
  saved: ReactNode;
}

export interface WorkbenchPageTemplateProps<Row> {
  title: string;
  /**
   * 页面自己排页头：给了就替掉命令头与工具条那两行（title 之外，与那两行有关的参数不再用）。检索、分页、分栏、右栏与离开前的
   * 询问仍由模板管。
   */
  head?: (parts: WorkbenchHeadParts) => ReactNode;
  /**
   * 列表区不画表，改画这一件（同一批行的另一种看法）。它自己管滚动与方向键，模板只留 `/` 与 Esc；行全筛没了、还没读到时照旧由模板说。
   */
  board?: ReactNode;
  /** 页面内工作台的稳定键；给出时在工作区标签往返中恢复分栏与滚动，多个工作台分别命名。 */
  viewStateKey?: string;
  /** 只给已验证行高和键盘操作的长列表启用。 */
  virtualRows?: VirtualRows;
  /**
   * 保存视图记在哪个页面下。不传时用 viewStateKey：它本身是页面 id，或用点、冒号前的那一段是页面 id。
   * 键与页面 id 对不上时（公司主体的键是 legal-entities）由页面传这个。
   */
  savedModuleId?: string;
  subtitle?: string;
  /**
   * 标题旁的插槽（票 business-party-ux/07）：一页几本读册之间的切换签放这里，与标题同一行，不再在模板上面另占一条。
   * 它是页面级的切换，不是一册的指标，所以不进 kpis。不传不渲染，渲染逐字节同。
   */
  titleAside?: ReactNode;
  /** 紧挨着标题的小控件，例如这一页的帮助。不进 titleAside：那边是跟标题并排的一组成块内容。 */
  titleHelp?: ReactNode;
  kpis?: WorkbenchKpi[];
  /** 刷新钮；refreshing 由调用方按「有没有一问在途」给，收尾时模板报 toast。 */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** 列表仍可显示，但关联信息刷新失败时，避免误报整页刷新成功。 */
  refreshError?: string;
  primaryAction?: ReactNode;
  /** 不传就不摆检索框。读口没有检索词的册子不摆一个按了没有用的框。 */
  search?: { value: string; onChange: (value: string) => void; placeholder?: string };
  statusChips?: WorkbenchChip[];
  beforeToolbar?: ReactNode;
  extraFilters?: ReactNode;
  toolbarRight?: ReactNode;
  columns: WorkbenchColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  /**
   * 多选：给了才长出复选列与批量栏，不给时 DOM 里没有一个复选框。它和 selectedKey 是两件事——selectedKey 是右栏在看哪一行，
   * 这里是圈进批量动作的那几行；勾一行不开详情。选中集由调用方持有，换页、换筛选清不清由它定。
   */
  selection?: WorkbenchSelection;
  /** 有勾选时工具条下面那一栏里的动作。「已选 N 项」与「取消选择」是栏的固定件；没给 selection 时它无处可长。 */
  bulkActions?: ReactNode;
  /** 由业务页提供已选的完整记录，包含当前过滤范围外的选择。 */
  csvSelection?: { rows: Row[]; fileName: string };
  /** 旁边开着页面自己的右栏或表单：列表和开着右栏时一样窄，次要列照样收起；选中的那一行照样标出来，模板自己的右栏不开。 */
  aside?: boolean;
  /** 需要人处理的行（橙底）；判据是业务决定，模板只摆。 */
  rowAttention?: (row: Row) => boolean;
  /**
   * 一行里各格怎么纵向对齐。缺省居中。`baseline` 让各格的第一行字落在同一条线上：行里有的格是两行（名称加编码）、
   * 有的只有一行或一枚徽章时，居中会让单行的值悬在邻格两行字的中间，横着读视线要上下跳。
   */
  rowAlign?: 'middle' | 'baseline';
  sort?: WorkbenchSort;
  onSort?: (key: string) => void;
  /**
   * 读口分页的翻页条。永远摆在列表栏的底，不进工具条：行多行少它都在同一处，说的是左边这一栏的页，详情打开后也不伸到右边
   * 那一栏下面（2026-12-01 用户定，与仓配各页同一种摆法）。只在 ready 态摆——没读到、读空了时没有页可翻。
   */
  pagination?: ListCursorPaginationProps;
  /**
   * 列表栏的底，摆在翻页条之下。要垫着上一页的翻页条重读的页（仓配各页）不给 pagination，自己把翻页条放这里。
   * 不给时列表栏底下什么也不加。
   */
  listFooter?: ReactNode;
  /** ready 态下筛没了时的那句话；与 viewState 的空态（册上本来就没有）是两件事。 */
  noMatchText: string;
  onClearFilters?: () => void;
  renderDetail: (key: string) => ReactNode;
  /** 页面态由调用方注入：非 ready 只替换列表区，命令头与工具条保留。 */
  viewState: TemplateViewState;
  stateOverride?: StateSlotProps['override'];
}

// 主题色在 tailwind.config.js 里是裸 `var(--idpxyz-…)`，Tailwind 不给它们生成 `/NN` 透明度变体——不报错，类直接不存在，
// 边框随之落回 preflight 的浅灰（暗色主题下就是白线）。本文件一律用主题实色令牌（hover / activeItem / border）。
// 自己收 Esc 与方向键的部件（菜单上下选、弹层里 Esc 关弹层、下拉选项）；页签条单列，见 workbenchKeyAction。
const OVERLAY_SELECTOR = '[role="menu"],[role="dialog"],[role="listbox"],[role="combobox"]';

/** 与关注行的 bg-orange-500/5 同一个颜色，给不透底的那一格叠上去用。 */
const attentionTint = 'rgb(249 115 22 / 0.05)';

function focusOf(target: EventTarget | null): WorkbenchFocus {
  if (!(target instanceof HTMLElement)) return 'free';
  const tag = target.tagName;
  // 多选列的复选框不算在打字：它只认空格。勾完一行焦点就停在它上面，这时 `/`、方向键与 Esc 该照常管用，不然人得先点一下
  // 别处键盘才回来。只认列表里的——详情栏表单里的复选框照旧算输入，在表单里按 Esc 不该把栏连同草稿一起收掉。
  if (tag === 'INPUT' && (target as HTMLInputElement).type === 'checkbox' && target.closest('[data-pane="list"]')) return 'free';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return 'typing';
  if (target.closest(OVERLAY_SELECTOR)) return 'overlay';
  if (target.closest('[role="tablist"]')) return 'tablist';
  return 'free';
}

/**
 * 单据工作台（票 admin-web-group-legal-entities/15）：形态照 idp-prism 采购订单页的 DocumentWorkbench——命令头（标题 +
 * 可点指标 + 刷新 + 主动作）· 工具条（`/` 聚焦的检索 + 带计数的状态胶囊）· 可拖分隔的主从分栏 · 表头点排序、关注行
 * 橙底、选中行左侧强调条 · ↑/↓ 换行、Esc 收详情。
 *
 * 与参照页的差别都是本仓规矩逼出来的：页面态走 StateSlot（未配置 ≠ 暂无数据）；批量勾选列只在调用方接了 selection 时
 * 才长（有批量命令端点的册才接，没有的摆出来就是假动作）；翻页条在列表栏的底（pagination）；键盘只在本标签是工作区活动标签时生效，壳层会把非活动标签
 * 留在 DOM 里。行上不接双击：第一击开栏会收列、行跟着重排，第二击可能落到另一行上；开整页对象归详情栏的动作。
 */
export function WorkbenchPageTemplate<Row>({
  title,
  head,
  board,
  viewStateKey,
  virtualRows,
  savedModuleId,
  subtitle,
  titleAside,
  titleHelp,
  kpis,
  onRefresh,
  refreshing = false,
  refreshError,
  primaryAction,
  search,
  statusChips,
  beforeToolbar,
  extraFilters,
  toolbarRight,
  columns,
  rows,
  rowKey,
  selectedKey,
  onSelect,
  selection,
  bulkActions,
  csvSelection,
  aside = false,
  rowAttention,
  rowAlign = 'middle',
  sort,
  onSort,
  noMatchText,
  pagination,
  listFooter,
  onClearFilters,
  renderDetail,
  viewState,
  stateOverride,
}: WorkbenchPageTemplateProps<Row>) {
  const savedKeyHead = viewStateKey?.split(/[.:]/)[0];
  const savedModule =
    savedModuleId ??
    (viewStateKey !== undefined && pageTitleById[viewStateKey] !== undefined
      ? viewStateKey
      : savedKeyHead !== undefined && pageTitleById[savedKeyHead] !== undefined
        ? savedKeyHead
        : undefined);
  const addressSaved = useAddressSavedViews(savedModule, true);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [listWidth, setListWidth] = useState<number | null>(null);
  const hasResponsiveColumns = columns.some((column) => column.minListWidth !== undefined);
  // 换成 board 画时表那一块整个拆掉，换回来是新的一块：量宽、恢复滚动、滚到选中行都要对着它再做一遍。
  const listed = !(viewState.kind === 'ready' && board !== undefined && rows.length > 0);
  useLayoutEffect(() => {
    if (!hasResponsiveColumns) return;
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      // 隐藏容器的零宽不能覆盖最后一次有效测量。
      if (list.clientWidth > 0) setListWidth(list.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [hasResponsiveColumns, listed]);
  const split = useSplitResize('horizontal');
  const [splitWidth, setSplitWidth] = useState(0);
  useLayoutEffect(() => {
    const container = split.containerRef.current;
    if (!container) return;
    const measure = () => {
      if (container.clientWidth > 0) setSplitWidth(container.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [split.containerRef]);
  // 拖动条只把列表限在两成到八成。宽屏上八成仍会把右边压得很窄，这里再按详情栏的最小宽度封一次。
  const listRatio = Math.min(split.ratio, listRatioCap(splitWidth, workbenchDetailMinWidth));
  const ready = viewState.kind === 'ready';
  // 两栏并排摆不下时，详情占满、列表先让开；收起详情就回到列表。
  const crowded = splitWidth > 0 && splitWidth < workbenchDetailMinWidth + 160;
  const detailOpen = ready && !aside && selectedKey !== null && rows.some((row) => rowKey(row) === selectedKey);
  // 详情栏开合与分栏比例一变，列表宽就变，在绘制前重量一次。只靠 ResizeObserver 时，它回调里的 setState 排到下一帧，
  // 这一帧先按旧宽画出全部列、下一帧再收起窄列——带着详情切回本标签时，列表先按全宽的列挤出来再收窄，看着是一闪
  // （用户 2026-11-03 指出：打开详情再切标签回来列表会闪，不开详情没有）。布局副作用里的 setState 在绘制前同步重渲。
  useLayoutEffect(() => {
    if (!hasResponsiveColumns) return;
    const list = listRef.current;
    if (list && list.clientWidth > 0) setListWidth(list.clientWidth);
  }, [hasResponsiveColumns, detailOpen, split.ratio]);
  const layoutSnapshot = useTabViewRef(
    `workbench.${viewStateKey ?? title}.layout`,
    () => ({ ratio: 50, scrollTop: 0, scrollLeft: 0 }), true,
  );
  const splitRestored = useRef(false);
  useLayoutEffect(() => {
    split.setRatio(layoutSnapshot.current.ratio);
  }, [split.setRatio, layoutSnapshot]);
  useLayoutEffect(() => {
    if (!splitRestored.current && split.ratio !== layoutSnapshot.current.ratio) return;
    splitRestored.current = true;
    layoutSnapshot.current.ratio = split.ratio;
  }, [split.ratio, layoutSnapshot]);
  const tabPanel = useWorkspaceTabPanel();
  const activeTab = tabPanel?.isActiveTab ?? true;
  const { addToast } = useToast();
  useLayoutEffect(() => {
    if (!ready || !listRef.current) return;
    listRef.current.scrollTop = layoutSnapshot.current.scrollTop;
    listRef.current.scrollLeft = layoutSnapshot.current.scrollLeft;
  }, [ready, listed, layoutSnapshot]);

  // 刷新收尾报一次 toast：只报用户按钮触发的那一次，且要先看到在途再看到结束，免得首取或别处触发的重取也冒一句。
  const refreshRequested = useRef(false);
  const refreshSeen = useRef(false);
  useEffect(() => {
    if (!refreshRequested.current) return;
    if (refreshing) {
      refreshSeen.current = true;
      return;
    }
    if (!refreshSeen.current) return;
    refreshRequested.current = false;
    refreshSeen.current = false;
    if (!refreshError && (viewState.kind === 'ready' || viewState.kind === 'empty')) {
      addToast({ type: 'success', title: '已刷新' });
    } else {
      addToast({
        type: 'error',
        title: '刷新未形成答案',
        message: refreshError ?? ('description' in viewState ? viewState.description : undefined),
      });
    }
  }, [refreshing, refreshError, viewState, addToast]);

  const handleRefresh = () => {
    if (!onRefresh || refreshing) return;
    refreshRequested.current = true;
    refreshSeen.current = false;
    onRefresh();
  };

  const catalogue = columns.filter(column => !column.detailOnly);
  const grid = useEnterpriseTable({
    name: 'workbench.' + (viewStateKey ?? title), columns: catalogue, rows, rowKey, sort, selection, scrollRef: listRef,
    policy: virtualRows, stay: actionColumnKey,
    collapsed: new Set(catalogue.filter(c => ((detailOpen || aside) && c.hideWhenDetailOpen) ||
      (c.minListWidth !== undefined && listWidth !== null && listWidth < c.minListWidth)).map(c => c.key)),
  });
  const visibleColumns = grid.columns;
  const keys = grid.rows.map(row => row.id);
  const selectable = grid.rows.filter(row => row.getCanSelect()).map(row => row.id);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const boarded = board !== undefined;
  useEffect(() => {
    if (!activeTab) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const action = workbenchKeyAction(event.key, focusOf(event.target), detailOpen);
      if (action === null || (boarded && action.startsWith('select-'))) return;
      event.preventDefault();
      if (action === 'focus-search') searchRef.current?.focus();
      else if (action === 'close-detail') onSelect(null);
      else if (ready) {
        // 焦点在列表某一行上时从那一行起步：Tab 到一行未选中的行再按 ↓，该是它的下一行，不是原先选中那行的下一行。
        const focusedRowKey =
          event.target instanceof HTMLElement && event.target.matches('tr[data-row-key]') && listRef.current?.contains(event.target)
            ? event.target.dataset.rowKey ?? null
            : null;
        const next = stepSelection(keysRef.current, focusedRowKey ?? selectedKey, action);
        if (next !== null) onSelect(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTab, selectedKey, detailOpen, onSelect, ready, boarded]);

  // 缓存命中时首帧已经有行。恢复的选中项不能抢走用户上次手动滚到的位置。
  const previousSelection = useRef(layoutSnapshot.current.scrollTop > 0 ? selectedKey : null);
  // 选中行换了就把它滚进可视区：方向键一路按下去不该把选中行按到屏幕外。焦点原在列表的某一行上时，焦点也跟到新选中
  // 的行：点过一行再按方向键，焦点框不该留在原来那行、和新行的选中底色各在一处（用户 2026-11-03 指出）。只在焦点原本
  // 就落在本列表的一行上时才移；焦点在检索框、详情栏、页头按钮或页面空白处时，方向键照样能换选中，但焦点不被拉回列表。
  useEffect(() => {
    // 没画表时不记：换回来时选中的已经是另一行，才知道要滚过去。
    if (!listed || previousSelection.current === selectedKey) return;
    previousSelection.current = selectedKey;
    if (selectedKey === null) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(selectedKey)}"]`);
    if (!list || !row) return;
    revealTableRow(list, row);
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== row && focused.matches('tr[data-row-key]') && list?.contains(focused)) {
      row.focus({ preventScroll: true });
    }
  }, [selectedKey, listed]);

  const SortIcon = ({ sortKey }: { sortKey: string }) =>
    !sort || sort.key !== sortKey ? (
      <ArrowUpDown className="h-3 w-3 opacity-40" aria-hidden="true" />
    ) : sort.dir === -1 ? (
      <ArrowDown className="h-3 w-3" aria-hidden="true" />
    ) : (
      <ArrowUp className="h-3 w-3" aria-hidden="true" />
    );

  // 缺省不加类：格的纵向对齐照浏览器对表格格的缺省（居中），与没有这个口时样子相同。
  const cellAlign = rowAlign === 'baseline' ? 'align-baseline' : '';
  const selectedCount = selection?.selected.size ?? 0;
  const exportColumns = visibleColumns.flatMap(c => c.csvText ? [{ id: c.key, header: c.header, text: c.csvText }] : []);

  const onRowKeyDown = (event: ReactKeyboardEvent<HTMLTableRowElement>, key: string) => {
    if (event.target !== event.currentTarget || event.key !== 'Enter') return;
    event.preventDefault();
    onSelect(selectedKey === key ? null : key);
  };

  const table =
    rows.length === 0 ? (
      <NoResults message={noMatchText} search={search} onClear={onClearFilters} />
    ) : (
      <table className="w-full type-body" style={grid.tableStyle} aria-rowcount={rows.length + 1} data-virtual={grid.virtual}>
        {grid.colgroup}
        <thead className="sticky top-0 z-10 bg-idpxyz-panelBg">
          <tr className="border-b border-idpxyz-border text-left text-idpxyz-breadcrumb">
            {selection && (
              <th scope="col" className="py-2" style={grid.cell(null, true)}>
                <PageSelectAllCheckbox
                  state={selectedOnPage(selection.selected, selectable)}
                  disabled={selectable.length === 0}
                  onToggle={() => selection.onChange(toggleAllOnPage(selection.selected, selectable))}
                />
              </th>
            )}
            {visibleColumns.map((column, index) => (
              // 表头不折行。列宽按内容收时，格里只有一个字，表头会竖着排成一字一行。
              <th
                key={column.key}
                scope="col"
                className={`whitespace-nowrap px-3 py-2 font-medium ${index === 0 && !selection ? 'pl-6' : ''} ${column.right ? 'text-right' : ''} ${
                  index === visibleColumns.length - 1 ? 'pr-6' : ''
                }`}
                style={{ width: grid.fixed ? undefined : column.width, ...grid.cell(column.key, true) }}
                aria-sort={
                  column.sortKey && sort?.key === column.sortKey
                    ? sort.dir === 1
                      ? 'ascending'
                      : 'descending'
                    : undefined
                }
              >
                {column.sortKey && onSort ? (
                  <button
                    type="button"
                    onClick={() => onSort(column.sortKey!)}
                    className={`inline-flex items-center gap-1 hover:text-idpxyz-textBright ${
                      column.right ? 'w-full flex-row-reverse justify-start' : ''
                    }`}
                  >
                    {column.header}
                    <SortIcon sortKey={column.sortKey} />
                  </button>
                ) : (
                  column.header
                )}
                {grid.handle(column.key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <EnterpriseRows rows={grid.rows} scrollRef={listRef} selectedKey={selectedKey}
            columns={visibleColumns.length + (selection ? 1 : 0)} estimate={grid.virtual ? virtualRows?.estimate : undefined}
            initialOffset={layoutSnapshot.current.scrollTop}
            toggle={selection && (key => selection.onChange(toggleSelected(selection.selected, key)))}>
            {(row, model, rowProps) => {
              const key = model.id;
              const selected = selectedKey === key;
              const attention = rowAttention?.(row) ?? false;
              return (
                <tr
                  key={key}
                  {...rowProps}
                  tabIndex={0}
                  aria-selected={selected}
                  onClick={() => onSelect(selected ? null : key)}
                  onKeyDown={(event) => onRowKeyDown(event, key)}
                  // 行只在选中时上底色，鼠标经过不变：浅色主题里悬停与选中两种底色几乎同一个浅蓝，划过的行看着像被选中了
                  // （用户 2026-11-03 裁定「完全去掉悬停」）。点哪行由指针形状与选中后的底色和左竖线交代。
                  // 焦点框只画在未选中的行上：方向键让焦点跟着选中走，焦点与选中落在同一行时，底色加左竖线已经说明了「在这」，
                  // 再套一圈框就是一行两个记号。Tab 进列表落在未选中的行上时框照旧出现。
                  className={`cursor-pointer border-b border-idpxyz-border transition-colors ${
                    selected
                      ? 'bg-idpxyz-activeItem shadow-[inset_2px_0_0_0_var(--idpxyz-accent)] focus-visible:outline-none'
                      : `focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-idpxyz-accent ${
                          attention ? 'bg-orange-500/5' : ''
                        }`
                  }`}
                >
                  {selection && (
                    // 勾一行是圈进批量动作，不是看它：格内的点击不冒泡成行的单击，详情栏不跟着开合。
                    <td style={grid.cell(null, false, selected)} className="py-2.5" onClick={stopRowEvent}>
                      <input
                        type="checkbox"
                        aria-label={`选择 ${key}`}
                        disabled={!model.getCanSelect()}
                        checked={model.getIsSelected()}
                        onChange={() => selection.onChange(toggleSelected(selection.selected, key))}
                      />
                    </td>
                  )}
                  {visibleColumns.map((column, index) => (
                    <td
                      key={column.key}
                      style={grid.cell(column.key, false, selected, attention ? attentionTint : undefined)}
                      className={`px-3 py-2.5 ${cellAlign} ${index === 0 && !selection ? 'pl-6' : ''} ${column.right ? 'text-right' : ''} ${
                        index === visibleColumns.length - 1 ? 'pr-6' : ''
                      }`}
                    >
                      {column.render(row)}
                    </td>
                  ))}
                </tr>
              );
            }}
          </EnterpriseRows>
        </tbody>
      </table>
    );

  const refresh = onRefresh ? (
    <Button
      className="text-idpxyz-breadcrumb"
      variant="ghost"
      size="icon"
      onClick={handleRefresh}
      disabled={refreshing}
      title={refreshing ? '刷新中…' : '刷新'}
      aria-label={refreshing ? '刷新中…' : '刷新'}
    >
      <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
    </Button>
  ) : null;
  const saved = addressSaved.props ? (
    <span className="flex shrink-0 items-center gap-1">
      <select
        aria-label="保存视图"
        className="h-8 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-caption text-idpxyz-text"
        value={addressSaved.props.current ?? ''}
        onChange={(event) => {
          if (event.target.value !== '') addressSaved.props?.onSelect(event.target.value);
        }}
      >
        <option value="">保存视图</option>
        {addressSaved.props.list.map((view) => (
          <option key={view.id} value={view.id}>
            {view.label}
          </option>
        ))}
      </select>
      <Button variant="outline" size="sm" onClick={addressSaved.props.onSave}>
        保存当前视图
      </Button>
    </span>
  ) : null;

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-idpxyz-editor">
      {addressSaved.dialog}
      {head ? head({ searchRef, settings: grid.settings, refresh, saved }) : (
      <>
      {/* 命令头可换行（票 group-legal-entities-uiux/10）：指标组在 2xl 以下独占第二行、组内再按需换行，不横向裁切——
          此前是一行 overflow-x-auto，窄一点就把后面几格裁掉、不给任何提示，md 以下更是整组藏起。 */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-idpxyz-border px-6 py-3">
        <div className="min-w-0 shrink-0">
          <div className="flex items-center gap-1">
            <h1 className="type-title font-semibold leading-tight text-idpxyz-textBright">{title}</h1>
            {titleHelp}
          </div>
          {subtitle && <p className="truncate type-body text-idpxyz-breadcrumb">{subtitle}</p>}
        </div>
        {titleAside != null && <div className="flex max-w-full shrink-0 items-center overflow-x-auto overflow-y-hidden">{titleAside}</div>}
        {kpis && kpis.length > 0 && (
          <>
            <div className="hidden h-7 w-px shrink-0 bg-idpxyz-border 2xl:block" />
            <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-x-4 gap-y-1 2xl:order-none 2xl:basis-auto">
              {kpis.map((kpi) =>
                kpi.custom != null ? (
                  <div key={kpi.label} className="flex flex-col gap-0.5 px-1">
                    {/* 指标标签不做大写字距（票 business-party-ux/07）：那是给拉丁字母设计的，本仓标签是中文，对它不起作用。 */}
                    <span className="whitespace-nowrap type-body text-idpxyz-breadcrumb">
                      {kpi.label}
                    </span>
                    {kpi.custom}
                  </div>
                ) : (
                  <button
                    key={kpi.label}
                    type="button"
                    onClick={kpi.onClick}
                    disabled={!kpi.onClick}
                    aria-pressed={kpi.onClick ? kpi.active === true : undefined}
                    title={kpi.label}
                    className={`flex shrink-0 flex-col items-start gap-0.5 rounded px-1.5 py-0.5 transition-colors disabled:cursor-default ${
                      kpi.active ? 'bg-idpxyz-activeItem ring-1 ring-idpxyz-accent' : 'hover:bg-idpxyz-hover'
                    }`}
                  >
                    <span className="flex items-center gap-1 whitespace-nowrap type-body leading-none text-idpxyz-breadcrumb">
                      {kpi.icon}
                      {kpi.label}
                    </span>
                    <span
                      // 激活态的底色上语气字色不足 4.5:1（票 group-legal-entities-uiux/08 评审），激活时数值改用正文亮色，
                      // 语气由图标与激活描边承载。
                      className={`type-title font-semibold leading-none ${
                        kpi.active ? 'text-idpxyz-textBright' : (kpi.tone ?? 'text-idpxyz-textBright')
                      } ${
                        kpi.pulse ? 'animate-pulse' : ''
                      }`}
                    >
                      {kpi.value}
                    </span>
                  </button>
                ),
              )}
            </div>
          </>
        )}
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
          {viewState.kind !== 'notGranted' && grid.settings}
          {refresh}
          {saved}
          {viewState.kind !== 'notGranted' && primaryAction}
        </div>
      </div>

      {beforeToolbar}
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-6 py-2.5">
        {search ? (
          <div className="flex w-64 items-center gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg px-3 py-1.5 type-body focus-within:border-idpxyz-accent focus-within:ring-1 focus-within:ring-idpxyz-accent">
            <Search className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              value={search.value}
              onChange={(event) => search.onChange(event.target.value)}
              placeholder={search.placeholder ?? '搜索…'}
              aria-label={search.placeholder ?? '搜索'}
              className="min-w-0 flex-1 bg-transparent text-idpxyz-text placeholder-idpxyz-breadcrumb outline-none"
              onKeyDown={(event) => event.key === 'Escape' && event.currentTarget.blur()}
            />
            <kbd className="rounded border border-idpxyz-border px-1 type-body text-idpxyz-breadcrumb">/</kbd>
          </div>
        ) : null}
        {statusChips && statusChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {statusChips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={chip.onClick}
                aria-pressed={chip.active}
                className={`rounded px-2 py-1 type-body transition-colors ${
                  chip.active
                    ? 'bg-idpxyz-accent text-white'
                    : 'text-idpxyz-breadcrumb hover:bg-idpxyz-hover hover:text-idpxyz-text'
                }`}
              >
                {chip.label}
                {chip.count != null && <span className="opacity-70"> {chip.count}</span>}
              </button>
            ))}
          </div>
        )}
        {extraFilters}
        {toolbarRight && <span className="ml-auto type-body text-idpxyz-breadcrumb">{toolbarRight}</span>}
      </div>
      </>
      )}

      {/* 批量栏：工具条之下、列表之上，有勾选才出，不留空条。不随页面态收起——勾选在重取中仍成立。 */}
      {selection && selectedCount > 0 && (
        <div
          role="toolbar"
          aria-label="批量动作"
          className="flex shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-idpxyz-border bg-idpxyz-activeItem px-6 py-1.5"
        >
          <span className="type-body font-medium text-idpxyz-textBright">已选 {selectedCount} 项</span>
          <span aria-hidden="true" className="mx-1 h-3 w-px bg-idpxyz-border" />
          {bulkActions}
          {csvSelection && exportColumns.length > 0 && (
            <Button variant="ghost" size="sm" disabled={!ready || csvSelection.rows.length !== selectedCount}
              onClick={() => downloadTextFile(csvSelection.fileName,
                rowsToCsv(csvSelection.rows, exportColumns, (row, column) => column.text(row)), 'text/csv;charset=utf-8')}>
              导出所选（CSV）
            </Button>
          )}
          <Button variant="ghost" size="sm" className="ml-auto shrink-0" onClick={() => selection.onChange(clearSelection())}>
            取消选择
          </Button>
        </div>
      )}

      <div ref={split.containerRef} className="flex min-h-0 flex-1 overflow-hidden">
        <div
          data-pane="list"
          className="flex min-h-0 min-w-0 flex-col bg-idpxyz-panelBg"
          style={detailOpen ? (crowded ? { display: 'none' } : { flex: `0 0 ${listRatio}%`, minWidth: 0 }) : { flex: '1 1 100%' }}
        >
          {!listed ? board : (
          <div
            ref={listRef}
            className="min-h-0 flex-1 overflow-auto"
            onScroll={(event) => {
              if (!ready) return;
              layoutSnapshot.current.scrollTop = event.currentTarget.scrollTop;
              layoutSnapshot.current.scrollLeft = event.currentTarget.scrollLeft;
            }}
          >
            {ready ? (
              table
            ) : viewState.kind === 'loading' && skeletonOf(viewState.shape) === 'table' ? (
              // 加载骨架摆成表的样子：顶对齐、列数随真表、首格与真表 pl-6 对齐（骨架格自带 px-3）。居中放会让几行
              // 骨架浮在页面中下部，上面一大片空，读起来像页面坏了。
              <div className="px-3">
                <StateSlot state={{ ...viewState, cols: viewState.cols ?? visibleColumns.length + (selection ? 1 : 0) }} override={stateOverride} />
              </div>
            ) : (
              <div className="flex h-full items-center justify-center">
                <StateSlot state={viewState} override={stateOverride} />
              </div>
            )}
          </div>
          )}
          {ready && pagination ? (
            <div className="shrink-0 border-t border-idpxyz-border px-4 py-1.5">
              <CursorPaginationBar pagination={pagination} />
            </div>
          ) : null}
          {listFooter}
        </div>
        {detailOpen && selectedKey !== null && (
          <>
            {crowded ? null : (
              <div
                className="resize-handle-h"
                role="separator"
                aria-orientation="vertical"
                aria-label="拖动调整列表与详情的宽度"
                onMouseDown={split.handleMouseDown}
              />
            )}
            <div data-pane="detail" className="h-full min-h-0 overflow-hidden" style={{ flex: '1 1 0%', minWidth: crowded ? 0 : workbenchDetailMinWidth }}>
              {renderDetail(selectedKey)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
