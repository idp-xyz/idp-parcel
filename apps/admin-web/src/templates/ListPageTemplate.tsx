import { useEnterpriseTable } from './table/useEnterpriseTable';
import { EnterpriseRows } from './table/EnterpriseRows';
import { useTabScroll, useTabViewState } from './workspace-view-state';
import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  PageHeader,
  PageHeaderContent,
  PageHeaderTitle,
  PageHeaderDescription,
  PageHeaderActions,
  FilterBar,
  FilterSearch,
  FilterGroup,
} from '@idpxyz/ui-patterns';
import {
  Breadcrumb,
  Button,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  Pagination,
  Tooltip,
} from '@idpxyz/ui-primitives';
import { useDensity } from '@idpxyz/ui-theme-runtime';
import { useAddressSavedViews } from './saved-address-view';
import { navigationSections, pageTitleById } from '../navigation';
import { resolveBreadcrumb, type TemplateBreadcrumb } from './breadcrumb';
import {
  densityRowPadding,
  filterBarSlots,
  rowInteraction,
  rowKeyOpens,
  type FilterBarSlot,
} from './list-page-structure';
import {
  clearSelection,
  retainSelectedRows,
  rowsToCsv,
  selectedOnPage,
  selectedRows,
  toggleAllOnPage,
  toggleSelected,
  type CsvCellText,
} from './list-selection';
import { downloadTextFile } from './download-text-file';
import { skeletonOf } from './loading-shape';
import { PageSelectAllCheckbox, checkboxClass, stopRowEvent } from './selection-checkbox';
import { NoResults } from '../components/states';
import { StateSlot, type TemplateViewState, type StateSlotProps } from './state-slot';
import { useInspector } from './inspector-context';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import type { InspectorContent } from './inspector';
import { cursorPageSummary, cursorPagerControls } from './cursor-pagination';

/** 列定义。render 拿整行而非取值路径，让调用方组合多字段（如单号+徽章）不求模板开洞。 */
export interface ListColumn<Row> {
  /** 列的稳定标识，用作 key；与数据字段名无绑定关系。 */
  id: string;
  header: ReactNode;
  align?: 'left' | 'center' | 'right';
  /** 附加到表头与单元格的 Tailwind 类（如宽度约束）。 */
  className?: string;
  render: (row: Row) => ReactNode;
}

export interface ListSearchProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}

/** 页码形（缺省）：vendor Pagination，可跳页、可选每页条数。 */
export interface ListPaginationProps {
  mode?: 'page';
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
}

/**
 * 游标形（ADR-0144 决定八）：服务端只给向后的游标，没有跳页。页大小由操作者在固定几档里选；
 * 没给 `pageSize` 的调用方仍用渠道契约。走过的游标由调用方持有（cursor-pagination.ts 的 CursorTrail），
 * 模板只摆翻页条；各格照答复的 `page` 填。
 */
export interface ListCursorPaginationProps {
  mode: 'cursor';
  /** 当前第几页（1 起），即 cursorPageNumber(trail)。 */
  page: number;
  /** 答复回显的页大小。 */
  size: number;
  /** 答复的精确总数；null 即读口不给，不显总数与总页数。 */
  total: number | null;
  /** 答复的下一页游标；null 即末页，下一页钮不能按。 */
  next: string | null;
  onPrevious: () => void;
  /** 收到的就是本页答复的 next，调用方压进自己的轨迹（nextCursorPage）。 */
  onNext: (next: string) => void;
  /** 给了就能改每页多少条。不给时翻页条与原来逐字节相同。 */
  pageSize?: { value: number; options: readonly number[]; onChange: (next: number) => void };
  /** 总数数的是哪一种行（「条毛利」）；不给即「条」。页上另摆着不进分页的行时给。 */
  totalNoun?: string;
}

/** 游标翻页条上的「每页」选择。没给控制时什么都不渲染。 */
export function CursorPageSizeSelect({ control }: { control: ListCursorPaginationProps['pageSize'] }) {
  if (!control) return null;
  return (
    <label className="inline-flex items-center gap-1.5">
      <span className="whitespace-nowrap">每页</span>
      <select
        className="h-7 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body text-idpxyz-text focus:border-idpxyz-accent focus:outline-none"
        aria-label="每页条数"
        value={String(control.value)}
        onChange={(event) => control.onChange(Number(event.target.value))}
      >
        {control.options.map((size) => (
          <option key={size} value={size}>
            {size}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface ListSortOption {
  value: string;
  /** 选项文案由调用方给全（含方向，如「提交时间 ↓」）：排序键是业务决定，模板不替它命名。 */
  label: string;
}

export interface ListSortProps {
  options: ListSortOption[];
  value: string;
  onChange: (value: string) => void;
}

export interface ListSavedView {
  id: string;
  label: string;
}

/**
 * 保存视图位。保存的是「当前筛选态」这件 UI 自身的事实，存哪、存多久归调用方（票 admin-web-ux-alignment/02 落地后
 * 各页按需接）；模板只给切换与保存两个动作的位置。
 */
export interface ListSavedViewsProps {
  /** 当前选中的视图 id；不在任何已存视图上时为 null。 */
  current: string | null;
  list: ListSavedView[];
  onSave: () => void;
  onSelect: (id: string) => void;
}

/**
 * 选择模型（蓝图 10.5「多选行 → 露出 Bulk Action Bar」）。选中集按 rowKey 记、由调用方持有——它是页面的 UI 瞬态，模板不替页面存；
 * 翻页保留、筛选变更**不**自动清（用户可能在跨筛选攒一批再一起导出）；活到这张列表页被重挂为止（list-selection.ts 文件头），不进 saved-views：保存视图存的是
 * 「筛选态」，选中集是对某一批具体对象的临时圈定，两者保质期差几个量级。传了才出复选列（表头 + 每行）；不传时 DOM 里没有任何
 * 复选框，行为与今天同。
 */
export interface ListSelectionProps {
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}

export interface ListCsvExportProps<Row> {
  /** 下载文件名，含扩展名。 */
  fileName: string;
  /**
   * 取字函数由调用方给：列的 render 出的是 ReactNode，CSV 不能从节点里抠字。对某列回 undefined 表示这一格没有文本；
   * 一列在全部待导出行上都没有文本（如动作列）就整列跳过。
   */
  cellText: CsvCellText<Row, ListColumn<Row>>;
}

/**
 * 批量动作栏放什么。栏本身随 selection 长出——`selected.size > 0` 时在 Filter Bar 之下、表之上；为 0 时不渲染，不留空条——
 * 「已选 N 项」与「取消选择」是栏的固定件，这里只定中间的动作。默认动作只有本机能诚实完成的「导出所选（CSV）」，有 csv 才出；
 * 要命令端点的批量动作（暂挂 / 分配 / 打标签之类）由调用方按端点有无经 extra 传入，模板不预设一个禁用的假动作
 * （spec 红线：批量动作栏默认只有本机能完成的动作）。
 */
export interface ListBulkActionsProps<Row> {
  csv?: ListCsvExportProps<Row>;
  extra?: ReactNode;
}

export interface ListPageTemplateProps<Row> {
  title: string;
  description?: string;
  /**
   * 面包屑 `区 › 页`。不传则按 moduleId 反查导航分区；两者都没有就不渲染这一条——
   * 面包屑说的是「这页在业务体系里的位置」，模板不为没有位置的页编一个。
   */
  breadcrumb?: TemplateBreadcrumb;
  /** 导航条目 id（与 navigation.ts 同一套），只用于反查面包屑。 */
  moduleId?: string;
  /** 页头右侧动作区（如「导出」按钮）。 */
  headerActions?: ReactNode;
  /** 不传则不渲染搜索框——过滤条整体仍在，便于只有下拉筛选的页面。 */
  search?: ListSearchProps;
  /** 过滤控件（下拉、chip 等）由调用方提供：筛选维度是业务决定，模板不预设。 */
  filters?: ReactNode;
  /**
   * 排序 / 保存视图 / 更多筛选。不传就不摆：不能点的按钮读起来像坏了。
   */
  sort?: ListSortProps;
  savedViews?: ListSavedViewsProps;
  /** 低频筛选控件，收在「更多筛选」按钮之后的第二行里，不平铺进主过滤条。 */
  moreFilters?: ReactNode;
  /** 过滤条右端的统计摘要（如「共 N 条」）。 */
  filterSummary?: ReactNode;
  columns: ListColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** 多选。不传则无复选列、无动作栏，与今天同。 */
  selection?: ListSelectionProps;
  /** 批量动作栏的动作；没传 selection 时它无处可长，不渲染。 */
  bulkActions?: ListBulkActionsProps<Row>;
  /** 单击一行：预览 / 选中。有 onRowOpen 时它仍然是单击的语义，不被双击顶掉。 */
  onRowClick?: (row: Row) => void;
  /**
   * 单击一行时交给右侧检查器的内容（票 admin-web-workspace-form/02 第 3 条，蓝图母版 B「List → Preview → Inspector」）。
   * 有它时单击 = `onRowClick?.(row)` **且**把 `inspector(row)` 交给壳层的检查器（经 useInspector），被单击的行标记为选中；
   * 行进 Tab 序、聚焦即交给检查器；rows 换了按键重推或清空。没有它时行为零变化。字段只取行里已有的，不发第二个请求。
   * 双击仍走 onRowOpen。
   */
  inspector?: (row: Row) => InspectorContent;
  /**
   * 双击一行（或行聚焦后按 Enter）：开对象。由调用方写 hash 二段路由；壳层已是多标签工作区（票 admin-web-workspace-form/01），
   * 对象地址会开成自己的标签。同时有单击动作时，Enter 优先打开对象。
   */
  onRowOpen?: (row: Row) => void;
  /**
   * ready 态下 rows 为空时表格区的提示（如「当前筛选条件下没有匹配」）。它与 viewState 的空态是两个事实：
   * 空态说的是数据源为空，这一行说的是调用方在已取回数据上筛没了——调用方仍报 ready，模板不从 rows.length
   * 推断任何一态。未指定提示且没有搜索词时保留空表头。
   */
  emptyRowsNote?: ReactNode;
  onClearFilters?: () => void;
  /** 不传则不渲染分页条（如队列页一次拉全量）。按 `mode` 分页码形与游标形；不写 `mode` 即页码形，与今天同。 */
  pagination?: ListPaginationProps | ListCursorPaginationProps;
  /**
   * 页面态由调用方注入，模板不从 rows.length 推断空态——
   * 「闸门未放行」与「暂无数据」在本产品是两个必须区分的事实。
   */
  viewState: TemplateViewState;
  stateOverride?: StateSlotProps['override'];
}

// 过滤条上原生 select 的样子，与 FilterSearch 同高同字号；不从 pages/ 借类名——模板层不反向依赖页面层。
const filterControlClass =
  'h-6 shrink-0 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-caption text-idpxyz-text ' +
  'outline-none focus-visible:ring-1 focus-visible:ring-idpxyz-accent/35';

// 可聚焦行的焦点态：outline 而不是 ring——ring 是 box-shadow，浏览器对 <tr> 不一定画；outline 内缩一格免得被容器
// overflow 裁掉。只在 focus-visible 时出，鼠标点行不闪框。
const rowFocusClass =
  'focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-idpxyz-accent ' +
  'focus-visible:bg-idpxyz-hover';

// 禁用位：按钮 + 悬停说明，不是灰色占位方块（票 admin-web-ux-alignment/03 裁决 1）。
// 用 aria-disabled 而不是 disabled：Button 原语的 disabled 带 pointer-events-none，悬停说明就出不来，
// 键盘也聚焦不到它——说明本身是给人看的，位不能自己把说明藏起来。
function DisabledSlot({ label, reason }: { label: string; reason: string }) {
  return (
    <Tooltip content={reason}>
      <Button
        variant="outline"
        size="sm"
        aria-disabled="true"
        className="shrink-0 cursor-not-allowed opacity-50 hover:bg-transparent hover:text-idpxyz-textMuted"
        onClick={(event) => event.preventDefault()}
      >
        {label}
      </Button>
    </Tooltip>
  );
}

// 页码形、并且调用方给了页大小档位：与游标条同一句中文，不走 vendor Pagination 的英文文案。
function NumberedPageBar({ pagination }: { pagination: ListPaginationProps }) {
  const pages = pagination.pageSize > 0 ? Math.max(1, Math.ceil(pagination.total / pagination.pageSize)) : 1;
  return (
    <nav aria-label="翻页" className="flex items-center justify-between gap-4 type-caption text-idpxyz-textMuted">
      <span className="tabular-nums">{`第 ${pagination.page} / ${pages} 页 · 共 ${pagination.total} 条`}</span>
      <div className="flex items-center gap-1">
        <CursorPageSizeSelect
          control={
            pagination.onPageSizeChange && pagination.pageSizeOptions
              ? { value: pagination.pageSize, options: pagination.pageSizeOptions, onChange: pagination.onPageSizeChange }
              : undefined
          }
        />
        <Button variant="ghost" size="sm" disabled={pagination.page <= 1} onClick={() => pagination.onPageChange(pagination.page - 1)}>
          <ChevronLeft className="h-3 w-3" aria-hidden="true" />
          上一页
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={pagination.page >= pages}
          onClick={() => pagination.onPageChange(pagination.page + 1)}
        >
          下一页
          <ChevronRight className="h-3 w-3" aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}

// 游标形的翻页条，工作台模板的列表栏底也摆这一条。不用 vendor Pagination：它由 total 推能不能翻下一页，答不了「next 为 null 即末页」与「total 为 null 不显总数」，
// 文案也是英文。上一页 / 下一页用 disabled 而不是 DisabledSlot 那种 aria-disabled + 说明：到头了不是「功能没接」，没什么要解释的。
export function CursorPaginationBar({ pagination }: { pagination: ListCursorPaginationProps }) {
  const { page, size, total, next, onPrevious, onNext } = pagination;
  const { canPrevious, canNext } = cursorPagerControls(page, next);
  // 这一条也摆在工作台的列表栏底，详情打开后那一栏可以很窄：字句与各钮都不折行，摆不下时两个钮整组落到第二行，
  // 不让「上一页」竖着排成一字一行。
  return (
    <nav
      aria-label="翻页"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 type-caption text-idpxyz-textMuted"
      data-cursor-pagination
    >
      <span className="whitespace-nowrap tabular-nums">{cursorPageSummary(page, size, total, pagination.totalNoun)}</span>
      <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
        <CursorPageSizeSelect control={pagination.pageSize} />
        <Button variant="ghost" size="sm" disabled={!canPrevious} onClick={onPrevious}>
          <ChevronLeft className="h-3 w-3" aria-hidden="true" />
          上一页
        </Button>
        <Button variant="ghost" size="sm" disabled={!canNext} onClick={() => next !== null && onNext(next)}>
          下一页
          <ChevronRight className="h-3 w-3" aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}

// 列表页模板：Breadcrumb + PageHeader + FilterBar + Table + Pagination，形态对齐 Monitor 页黄金标准
// （idp-ui@53df1666「IDP Monitor Page Golden Standard」）。列表页共用这一个模板——照采购订单工作台做的单据页例外，
// 走 WorkbenchPageTemplate（票 admin-web-group-legal-entities/15）。形态与行为分两条规矩：
// 形态（四个结构位、surface 容器、按密度的行距）按黄金标准 Rule 2 无条件长出，不传任何新 prop 的页也长；
// 行为（排序 / 保存视图 / 更多筛选的动作、双击与 Enter 开对象、行进 Tab 序）只在调用方接了对应 prop 时才有——
// 不接的位是禁用按钮 + 悬停说明，无交互的行不进 Tab 序。
// 多选（复选列 + 批量动作栏）是行为不是形态：接了 selection 才长，不接的页 DOM 里没有一个复选框——它改变行的点击语义
// （多了一格不算行交互的地方），不能像结构位那样无条件长出。
// 非 ready 态只替换表格区，页头与过滤条保留——加载中用户仍能改筛选条件。
export function ListPageTemplate<Row>({
  title,
  description,
  breadcrumb,
  moduleId,
  headerActions,
  search,
  filters,
  sort,
  savedViews,
  moreFilters,
  filterSummary,
  columns,
  rows,
  rowKey,
  selection,
  bulkActions,
  onRowClick,
  inspector,
  onRowOpen,
  emptyRowsNote,
  onClearFilters,
  pagination,
  viewState,
  stateOverride,
}: ListPageTemplateProps<Row>) {
  // 调用方自己接了保存视图（模板演示页）就用那一份；其余列表页存地址上的筛选。
  const addressSaved = useAddressSavedViews(moduleId, savedViews === undefined);
  const savedViewsLive = savedViews ?? addressSaved.props;
  const alignClass = (align?: 'left' | 'center' | 'right') =>
    align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left';

  // 检查器里正显示的那一行（键）。只在接了 inspector 时有意义；它是模板自己的呈现状态，不回流给调用方——调用方要的
  // 是「单击了哪一行」（onRowClick），选中高亮只是告诉人右栏说的是哪一行。标签保活：切走时它留着，切回来再把那一行交回
  // 检查器（壳层换标签时清空检查器）。
  const inspectorController = useInspector();
  const listKey = `list.${title}`;
  const scroll = useTabScroll(listKey, viewState.kind === 'ready' && rows.length > 0);
  const [inspectedKey, setInspectedKey] = useTabViewState<string | null>(`${listKey}.selected`, null);
  const offersInspector = inspector !== undefined;
  // 检查器是活动标签的：藏着的列表页不声明、不往里交内容，否则壳层会为一张看不见的页留着右栏，或拿它的行盖掉眼前这页的。
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  useEffect(
    () => (offersInspector && activeTab ? inspectorController.offer() : undefined),
    [offersInspector, activeTab, inspectorController],
  );
  // 最近交给检查器的那份内容的 JSON（函数不进 JSON）。rows 变了按键重推时拿它比：页面常在每次渲染里重建行对象（把读模型
  // 映成展示行），比对象身份会每次都交——交了壳层重渲本页、本页又重建行，转不出来；比内容只在字真变了时才交。
  const shownContentJson = useRef<string | null>(null);
  const inspectRow = (row: Row, key: string) => {
    if (!inspector) return;
    const content = inspector(row);
    shownContentJson.current = JSON.stringify(content);
    setInspectedKey(key);
    inspectorController.show(content);
  };
  const handleRowClick = (row: Row, key: string) => {
    onRowClick?.(row);
    inspectRow(row, key);
  };
  // 切回本标签时壳层已把检查器清空（Layout 在布局副作用里清，先于这里），忘掉上次交过什么，下面那一条就会把选中行重交一遍。
  useEffect(() => {
    if (activeTab) shownContentJson.current = null;
  }, [activeTab]);
  // 右栏不留单击那一刻的旧快照：rows 换了（重取、检索改了）就按键找回那一行重推，找不到就清空。只在本标签活动时交。
  // inspector 与 rowKey 不作依赖：它们常是每次渲染新建的函数，用本次渲染的那一份就对。
  useEffect(() => {
    if (!activeTab || !inspector || inspectedKey === null) return;
    if (viewState.kind === 'loading') {
      if (shownContentJson.current !== null) inspectorController.clear();
      shownContentJson.current = null;
      return;
    }
    const row = viewState.kind === 'ready' ? rows.find(candidate => rowKey(candidate) === inspectedKey) : undefined;
    if (row === undefined) {
      shownContentJson.current = null;
      setInspectedKey(null);
      inspectorController.clear();
      return;
    }
    const content = inspector(row);
    const json = JSON.stringify(content);
    if (json === shownContentJson.current) return;
    shownContentJson.current = json;
    inspectorController.show(content);
  }, [rows, inspectedKey, activeTab, viewState.kind]);

  const crumb =
    breadcrumb ?? (moduleId ? resolveBreadcrumb(moduleId, navigationSections, pageTitleById) : null);

  // 密度（手册「栅格与密度」两档；黄金标准 11.5 Monitor 页默认推荐 Compact）。等票 admin-web-ux-alignment/01 在壳层挂
  // DensityProvider 之前 Layout 里没有 Provider——实测 @idpxyz/ui-theme-runtime 0.1.23 的 useDensity 在无 Provider 时
  // 不抛错，直接回 createContext 的默认值 compact，所以这里不需要 try / catch 兜底；01 挂上 Provider 后初值同为 compact，
  // 全站默认档前后一致，切换才是用户的选择。
  const { density } = useDensity();
  const cellPadding = densityRowPadding(density);

  // 行的交互属性由 rowInteraction 决定；这里只管把它们贴到 <tr> 上。
  // 接了 inspector 的行也是可单击的——单击把它交给检查器。
  const interaction = rowInteraction({
    click: onRowClick !== undefined || inspector !== undefined,
    open: onRowOpen !== undefined,
    inspect: inspector !== undefined,
  });
  const rowClass =
    [interaction.clickable ? 'cursor-pointer' : '', interaction.tabIndex !== undefined ? rowFocusClass : '']
      .filter((part) => part !== '')
      .join(' ') || undefined;

  // 选中行的记忆（键 → 行），供「导出所选」拿到已翻走的行。放 ref 不放 state：它只在导出那一刻被读，不驱动渲染；
  // 在 effect 里修剪而不在渲染中写 ref，导出是渲染之后的用户事件，读到的一定是修剪过的。
  const selectedRowMemory = useRef(new Map<string, Row>());
  const selectedKeys = selection?.selected;
  useEffect(() => {
    if (selectedKeys === undefined) return;
    selectedRowMemory.current = retainSelectedRows(selectedRowMemory.current, selectedKeys, rows, rowKey);
  }, [selectedKeys, rows, rowKey]);

  const grid = useEnterpriseTable({
    name: listKey, rows, rowKey, columns, selection, scrollRef: scroll.ref, surface: 'sidebar',
  });
  const pageKeys = selection ? grid.rows.map(row => row.id) : [];
  const pageSelection = selection ? selectedOnPage(selection.selected, pageKeys) : 'none';
  const selectedCount = selection?.selected.size ?? 0;

  const exportSelectedCsv = () => {
    if (!selection || !bulkActions?.csv) return;
    const { fileName, cellText } = bulkActions.csv;
    const text = rowsToCsv(selectedRows(selectedRowMemory.current, selection.selected), grid.columns, cellText);
    downloadTextFile(fileName, text, 'text/csv;charset=utf-8');
  };

  // 「更多筛选」展开与否是模板自己的呈现状态，不回流给调用方：调用方只关心筛选值。
  const [moreFiltersOpen, setMoreFiltersOpen] = useTabViewState(`${listKey}.more`, false);
  const slots = filterBarSlots({
    sort: sort !== undefined,
    savedViews: savedViewsLive !== undefined,
    moreFilters: moreFilters !== undefined,
  });

  // 只渲染接了动作的位。没接的不占位。
  const renderSlot = (slot: FilterBarSlot) => {
    if (!slot.enabled) {
      return <DisabledSlot key={slot.id} label={slot.label} reason={slot.disabledReason ?? ''} />;
    }
    if (slot.id === 'sort' && sort) {
      return (
        <select
          key={slot.id}
          aria-label={slot.label}
          className={filterControlClass}
          value={sort.value}
          onChange={(event) => sort.onChange(event.target.value)}
        >
          {sort.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    if (slot.id === 'saved-view' && savedViewsLive) {
      return (
        <span key={slot.id} className="flex shrink-0 items-center gap-1">
          <select
            aria-label={slot.label}
            className={filterControlClass}
            value={savedViewsLive.current ?? ''}
            onChange={(event) => {
              if (event.target.value !== '') savedViewsLive.onSelect(event.target.value);
            }}
          >
            <option value="">{slot.label}</option>
            {savedViewsLive.list.map((view) => (
              <option key={view.id} value={view.id}>
                {view.label}
              </option>
            ))}
          </select>
          <Button variant="outline" size="sm" className="shrink-0" onClick={savedViewsLive.onSave}>
            保存当前视图
          </Button>
        </span>
      );
    }
    if (slot.id === 'more-filters' && moreFilters !== undefined) {
      return (
        <Button
          key={slot.id}
          variant={moreFiltersOpen ? 'default' : 'outline'}
          size="sm"
          className="shrink-0"
          aria-expanded={moreFiltersOpen}
          onClick={() => setMoreFiltersOpen((open) => !open)}
        >
          {slot.label}
        </Button>
      );
    }
    return null;
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      {addressSaved.dialog}
      {/* 22px 面包屑条，照 loms-web OrderList 的尺寸；分区不是页，所以只是文字、不给链接。 */}
      {crumb && (
        <div className="flex h-[22px] shrink-0 select-none items-center border-b border-idpxyz-border px-4">
          <Breadcrumb items={[{ label: crumb.section }, { label: crumb.page }]} />
        </div>
      )}
      <PageHeader>
        <PageHeaderContent>
          <PageHeaderTitle>{title}</PageHeaderTitle>
          {description && <PageHeaderDescription>{description}</PageHeaderDescription>}
        </PageHeaderContent>
        {viewState.kind !== 'notGranted' && (
          <PageHeaderActions>{grid.settings}{headerActions}</PageHeaderActions>
        )}
      </PageHeader>

      {/* 黄金标准 9.2 顺序：搜索 → 主筛选 → 排序 → 视图 → 保存视图 → 更多筛选 → 右端计数。位不够宽时横向滚，不换行。 */}
      <FilterBar className="overflow-x-auto">
        {search && (
          <div className="max-w-[280px] min-w-[160px] flex-1">
            <FilterSearch
              value={search.value}
              placeholder={search.placeholder}
              onChange={(e) => search.onChange(e.target.value)}
              onClear={search.value ? () => search.onChange('') : undefined}
            />
          </div>
        )}
        {filters && <FilterGroup>{filters}</FilterGroup>}
        <FilterGroup>{slots.map(renderSlot)}</FilterGroup>
        {filterSummary && (
          <span className="ml-auto shrink-0 type-caption text-idpxyz-textMuted">{filterSummary}</span>
        )}
      </FilterBar>
      {moreFilters !== undefined && moreFiltersOpen && (
        <div className="flex shrink-0 items-center gap-2 border-b border-idpxyz-border px-4 py-1.5">
          {moreFilters}
        </div>
      )}

      {/* 批量动作栏（蓝图 10.7）：Filter Bar 之下、表之上，有选中才出，不留空条；栏高随密度两档走同一个 py- 类。
          不随 viewState 收起——选中集在取数中仍成立，导出所选读的是记忆里的行、不依赖当前表格区。 */}
      {selection && selectedCount > 0 && (
        <div
          role="toolbar"
          aria-label="批量动作"
          className={`flex shrink-0 items-center gap-2 border-b border-idpxyz-border bg-idpxyz-activeItem px-4 ${cellPadding}`}
        >
          <span className="type-caption font-medium text-idpxyz-accent">已选 {selectedCount} 项</span>
          <span aria-hidden="true" className="mx-1 h-3 w-px bg-idpxyz-border" />
          {bulkActions?.csv && (
            <Button variant="ghost" size="sm" className="shrink-0" onClick={exportSelectedCsv}>
              导出所选（CSV）
            </Button>
          )}
          {bulkActions?.extra}
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto shrink-0"
            onClick={() => selection.onChange(clearSelection())}
          >
            取消选择
          </Button>
        </div>
      )}

      {viewState.kind === 'ready' ? (
        <>
          {/* 主表放进 surface 层容器（外圈留白 + 边框 + 圆角 + sidebar 一档底色）。容器吃满剩余高度与宽度：行少时表面照样铺到
              页底，页面上不留一块没有归属的空地；滚动发生在容器内，表头吸顶对着容器的滚动口。翻页条留在容器外的页底，
              它的位置不随行数变。 */}
          {rows.length === 0 && (emptyRowsNote != null || search?.value) ? (
            <div className="min-h-0 flex-1 overflow-auto">
              <NoResults message={emptyRowsNote ?? '没有匹配的记录'} search={search} onClear={onClearFilters} />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col p-2">
              <div {...scroll} className="min-h-0 flex-1 overflow-auto rounded-md border border-idpxyz-border bg-idpxyz-sidebar">
                <Table stickyHeader style={grid.tableStyle} aria-rowcount={rows.length + 1}>
                  {grid.colgroup}
                  <TableHeader>
                    <TableRow>
                      {selection && (
                        <TableHead style={grid.cell(null, true)} className="w-8 bg-idpxyz-sidebar text-center">
                          <PageSelectAllCheckbox
                            state={pageSelection}
                            disabled={rows.length === 0}
                            onToggle={() => selection.onChange(toggleAllOnPage(selection.selected, pageKeys))}
                          />
                        </TableHead>
                      )}
                      {grid.columns.map((col) => (
                        // 吸顶表头原语自带 editor 底色，进了 sidebar 容器就成了一条异色带，这里盖成容器同色；靠 cn 同族让位，不改原语。
                        <TableHead
                          key={col.id}
                          style={grid.cell(col.id, true)}
                          className={`bg-idpxyz-sidebar ${alignClass(col.align)} ${col.className ?? ''}`}
                        >
                          {col.header}{grid.handle(col.id)}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <EnterpriseRows rows={grid.rows} columns={grid.columns.length + (selection ? 1 : 0)} scrollRef={scroll.ref}
                      toggle={selection && (key => selection.onChange(toggleSelected(selection.selected, key)))}>
                      {(row, model, rowProps) => {
                        const key = model.id;
                        // 检查器正显示的行带一层底色与 data-inspected：多选的勾说的是「圈进批量动作」，这一层说的是
                        // 「右栏在说它」，两件事各有各的记号，不共用复选框。
                        const inspected = inspector !== undefined && inspectedKey === key;
                        return (
                          <TableRow
                            key={key}
                            {...rowProps}
                            // 原语 TableRow 自带悬停底色，这里压回：行只在选中（右栏在说它）时上底色与左竖线，鼠标经过不变——
                            // 与工作台列表同一条（用户 2026-11-03 裁定「完全去掉悬停」）。底色用主题实色令牌：本仓颜色令牌是
                            // var() 写的，Tailwind 生不出 `/10` 这类透明度变体，原先的 `bg-idpxyz-accent/10` 一直没有生效。
                            className={[
                              rowClass ?? '',
                              inspected
                                ? 'bg-idpxyz-activeItem shadow-[inset_2px_0_0_0_var(--idpxyz-accent)] hover:bg-idpxyz-activeItem'
                                : 'hover:bg-transparent',
                            ]
                              .filter((part) => part !== '')
                              .join(' ')}
                            data-inspected={inspected ? 'true' : undefined}
                            tabIndex={interaction.tabIndex}
                            onClick={onRowClick || inspector ? () => handleRowClick(row, key) : undefined}
                            // 键盘聚焦即交给检查器：键盘用户没有单击，Tab 到哪一行右栏就说哪一行；不占 Enter（那是开对象）。
                            // 只认落在行本身、且由键盘带来的聚焦（:focus-visible）：行里的复选框、按钮聚焦时冒泡上来的不算；指针按下也会
                            // 把焦点给行（点在复选格的留白上，或某些浏览器点复选框本身时），那一路归 onClick——被 stopRowEvent 截下的
                            // 单击不该从这里漏进检查器，选择不等于预览。
                            onFocus={
                              inspector
                                ? (event) => {
                                    if (event.target !== event.currentTarget) return;
                                    if (!event.currentTarget.matches(':focus-visible')) return;
                                    inspectRow(row, key);
                                  }
                                : undefined
                            }
                            onDoubleClick={onRowOpen ? () => onRowOpen(row) : undefined}
                            onKeyDown={
                              onRowOpen || onRowClick
                                ? (event) => {
                                    // 只认落在行本身的 Enter：单元格里的按钮 / 链接自己吃 Enter，冒泡上来的不算开行，否则按一次
                                    // 触发两件事。
                                    if (event.target !== event.currentTarget || !rowKeyOpens(event.key)) return;
                                    if (onRowOpen) onRowOpen(row);
                                    else handleRowClick(row, key);
                                  }
                                : undefined
                            }
                          >
                            {selection && (
                              <TableCell
                                style={grid.cell(null, false, inspected)}
                                className={`${cellPadding} w-8 text-center`}
                                onClick={stopRowEvent}
                                onDoubleClick={stopRowEvent}
                              >
                                <input
                                  type="checkbox"
                                  className={checkboxClass}
                                  aria-label={`选择 ${key}`}
                                  checked={model.getIsSelected()}
                                  onChange={() => selection.onChange(toggleSelected(selection.selected, key))}
                                />
                              </TableCell>
                            )}
                            {grid.columns.map((col) => (
                              <TableCell
                                key={col.id}
                                style={grid.cell(col.id, false, inspected)}
                                className={`${cellPadding} ${alignClass(col.align)} ${col.className ?? ''}`}
                              >
                                {col.render(row)}
                              </TableCell>
                            ))}
                          </TableRow>
                        );
                      }}
                    </EnterpriseRows>
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
          {pagination && (
            <div className="border-t border-idpxyz-border px-4 py-1.5 shrink-0">
              {pagination.mode === 'cursor' ? (
                <CursorPaginationBar pagination={pagination} />
              ) : pagination.pageSizeOptions ? (
                <NumberedPageBar pagination={pagination} />
              ) : (
                <Pagination
                  variant="table"
                  page={pagination.page}
                  pageSize={pagination.pageSize}
                  total={pagination.total}
                  onPageChange={pagination.onPageChange}
                  onPageSizeChange={pagination.onPageSizeChange}
                  pageSizeOptions={pagination.pageSizeOptions}
                />
              )}
            </div>
          )}
        </>
      ) : viewState.kind === 'loading' && skeletonOf(viewState.shape) === 'table' ? (
        // 表形骨架摆进与真表同一个 surface 容器、顶对齐、列数随真表：居中放会让几行骨架浮在页面中下部，上面一大片空。
        <div className="flex min-h-0 flex-1 flex-col p-2">
          <div className="min-h-0 overflow-hidden rounded-md border border-idpxyz-border bg-idpxyz-sidebar">
            <StateSlot
              state={{ ...viewState, cols: viewState.cols ?? columns.length + (selection ? 1 : 0) }}
              override={stateOverride}
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center overflow-auto">
          <StateSlot state={viewState} override={stateOverride} />
        </div>
      )}
    </div>
  );
}
