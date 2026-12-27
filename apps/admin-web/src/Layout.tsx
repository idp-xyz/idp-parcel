import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ElementType } from 'react';
import { createPortal } from 'react-dom';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { EditorGroup, Sidebar, useResize } from '@idpxyz/ui-workspace';
import { useDensity } from '@idpxyz/ui-theme-runtime';
import { Button, Tooltip } from '@idpxyz/ui-primitives';
import { parcelNavigationSections, warehouseNavigationSections, sidebarIconMap, pageTitleById, parentPageById } from './navigation';
import {
  isWarehouseModule,
  isWarehouseWithdrawn,
  loadWorkspaceMode,
  resolveWorkspaceMode,
  saveWorkspaceMode,
  workspaceHomeModule,
  type WorkspaceMode,
} from './shell/workspace-mode';
import {
  InspectorPanel,
  InspectorProvider,
  TabReturnProvider,
  type InspectorContent,
  type InspectorController,
  type TabReturnController,
} from './templates';
import { pageById, prefetchPages } from './page-registry';
import { ViewMemory, returnAddress, viewStorage } from './templates/view-memory';
import { guardReturnAddress, PersonalStorageContext, usePersonalStorage, useViewScope } from './shell/view-scope';
import { WorkspaceViewStateProvider } from './templates/workspace-view-state';
import { PageChunkBoundary, PageLoading } from './shell/PageChunkBoundary';
import { Workbench } from './pages/Workbench';
import { UnwiredModule } from './pages/UnwiredModule';
import { NavigationDrawer, useDrawerKeys } from './shell/NavigationDrawer';
import { TopBar, WorkspaceModeSwitch } from './shell/TopBar';
import { useNarrowShell } from './shell/use-narrow-shell';
import { subscribeObjectTabNames } from './shell/object-tab-names';
import { closeTabsQuestion, unsavedTabsClosedBy } from './shell/close-tabs';
import { CommandPaletteHost } from './shell/CommandPaletteHost';
import { useWarehouseOffered } from './shell/use-warehouse-switch';
import { WorkspaceStatusBar } from './shell/WorkspaceStatusBar';
import { isOpenCommandPaletteShortcut } from './shell/command-actions';
import { useSessionPrincipal } from './shell/session';
import { useBoundTenant } from './pages/use-operator-binding';
import { migrateApprovalHash } from './pages/operator-access/approval-address';
import { migrateChannelHash } from './pages/party/channel-workspace-address';
import { migrateCasesHash } from './pages/customs/cases-address';
import { migrateExceptionsHash } from './pages/exceptions/exceptions-address';
import { migratePortsPathsHash } from './pages/customs/customs-setup-address';
import { migrateServiceAreasHash } from './pages/network/network-address';
import { migrateSupplierAgreementsHash } from './pages/party/supplier-agreements-address';
import { migrateTransportHash } from './pages/operations/transport-address';
import { migrateTrackingHash } from './pages/tracking/tracking-address';
import { migrateLabelHash } from './pages/shipment-request/label-address';
import { migrateShipmentHash } from './pages/shipment-request/shipment-address';
import { useNavigationStanding } from './pages/use-navigation-standing';
import { refusedPage, sectionsOpenTo } from './navigation-access';
import { StateSlot } from './templates/state-slot';
import { refreshWorkQueuesOfPage, useWorkQueueBadges } from './pages/my-work/work-queue-store';
import { RefdataNamesContext, useRefdataCatalogue } from './pages/use-refdata-names';
import { answerFreshForMs } from './query/freshness';
import { noteArrival } from './templates/address-arrival';
import { tabHasUnsavedInput } from './templates/unsaved-input';
import { CurrentTabContext } from './templates/current-tab';
import { logout } from './auth/oidc';
import {
  listRecentObjects,
  recentObjectFromHash,
  recentObjectHash,
  recentObjectTitle,
  recordRecentObject,
} from './pages/my-work/recent-objects';
import {
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  WORKBENCH_MODULE_ID,
  activateTab,
  addressForTab,
  closeAll,
  closeAndReturn,
  closeOthers,
  closeTab,
  closeToRight,
  dropMovedTabs,
  forgetMovedClosedTabs,
  hashOfUrl,
  loadWorkspaceState,
  nameObjectTab,
  workspaceTabFace,
  moduleIdOfTab,
  openTab,
  rememberTabAddress,
  reopenClosed,
  reorderTabs,
  returnNeedsFreshMount,
  saveWorkspaceState,
  setInspectorVisible,
  setInspectorWidth,
  setSidebarWidth,
  tabForHash,
  togglePinned,
  workspaceLocationLabel,
  workspaceShortcutOf,
  type TabAddressBook,
  type WorkspaceState,
} from './shell/workspace-state';

// 多标签工作区外壳（票 admin-web-workspace-form/01 与 02 壳层段，参照 idp-ui@6751fb2 apps/myshop-web/src/App.tsx）：顶栏 + 左侧导航 +
// EditorGroup 多标签主区 + 右侧检查器栏 + 底部状态栏。多标签是因为蓝图母版 B / C 都假定人同时开着一张队列和几个对象在比对，
// 单页区每回一次列表就丢一次对象。
// 底栏不留位——没有事件 / 日志 / 备注读口，一个永远空的底栏不是「禁用态 + 说明」能交代的（spec「不做」）。
// 不装 ActivityBar：本仓只有一种侧栏内容，myshop-web 的那一格点了也只是折叠侧栏，是 IDE 形不是能力。
//
// 检查器栏（蓝图母版 B「List → Preview → Inspector」）：列表页单击一行经 templates/inspector-context 的 useInspector 把内容交到这里，
// 右栏常驻显示，翻行时跟着换；切换活动标签即清空——检查器说的是当前列表选中的那一行，换页就不成立了。栏可拖宽（区间是
// workspace-state 的 INSPECTOR_WIDTH_MIN / INSPECTOR_WIDTH_MAX）、可折叠，两者都进工作区状态持久化；折起来时只剩一个展开按钮，
// 不占宽。栏顶是收起按钮而不是 ×：常驻位折起来内容还在，× 的通行语义是丢弃。myshop-web 的 RightSidebar 按对象种类在壳层分派渲染器，
// 这里反过来让**页面**给内容、壳层只渲染契约（templates/inspector.ts）——对象长什么样归拥有它的页，壳层不认识任何业务对象。
//
// 顶栏是 shell/TopBar 自己的件（手册「顶栏规范」的全局位），这里只喂它当前页名、会话主体名、本会话绑定的集团与登出动作；
// 登出仍是 auth/oidc.ts 那一个，外壳不另起一套会话处置。
// 页面映射在 page-registry：没登记的 id 落 UnwiredModule 诚实占位——导航条目先于页面出现时，缺的是页面不是路由。
//
// **导航位置的唯一权威是地址栏 hash**（#/<模块id>[/<对象id>][/<页内子路径>][?<查询串>]）：刷新回到原页、浏览器前进后退可用、
// 模块页与对象页都可收藏转发。标签集是 hash 的镜像不是第二个权威：标签 id 就是 hash 的前两段（shell/workspace-state.ts 的
// tabIdFromHash），hashchange → openTab（新地址开新标签 / 已开则激活）。点标签只写 hash，状态经 hashchange 回流；关、重开、批量关
// 得先在标签集上算（关掉活动标签该落哪个邻居只有标签集知道），于是先落状态、活动标签变了再写 hash（applyWorkspace），回流时
// openTab 已开则激活、幂等。后一路对活动标签答了两次，两次答成同一张靠的是 id 规范——hashForTab(id) 认回来仍是 id；
// 从存储读回的标签由 loadWorkspaceState 按这一条筛过。
// 回程（点标签、关标签落邻居、页面经 TabReturnProvider 回到某标签）写的是那张标签上次停的完整地址（addressForTab），不是只有
// 前两段的首址：检索词这类只活在地址里的页内状态才留得住。它由 hashchange 的 oldURL 记下、按 tabForHash 归档，认回来仍是那张
// 标签，上面「答成同一张」的前提不变。
// 三条互斥各自为何：不双写——若点标签既 setState 又写 hash，两条路对同一件事各答一次，失配时没人知道哪个对；
// 不在标签里存页内状态——第二段之后与查询串归页面（详情钻取、保存视图的 `?view=`、检索词的 `?q=`），标签至多记「上次停在
// 哪个地址」。可转发的状态仍从地址读；筛选、选中与分栏等临时呈现状态由 WorkspaceViewStateProvider 按标签保留；
// 关标签写 hash——关掉活动标签后「现在在哪」这一问仍由 hash 答，标签集只是算出该落到哪个邻居，再把答案写回地址。
// 工作台不是标签而是 EditorGroup 的 emptyStateContent：activeTabId 为 null 即显示工作台，理由见 workspace-state.ts 文件头。
// 非活动标签保活（preserveInactiveTabContent 开，取舍见 ADR-0360 决定四）：回到标签不重建、不重读。标签打开过才挂页面——
// 刷新后从本机存储恢复的那一排标签若一齐挂上，会一齐取数，且挂载时读到的是活动标签的地址。保活之后由外壳与模板守住的：
// 藏着的页只认自己标签名下的地址（templates/use-own-address-change.ts）；检查器只归活动标签（ListPageTemplate）；
// 离开满新鲜期再回来按新开页重挂、即重读，有没提交的输入的除外（returnNeedsFreshMount，期长 answerFreshForMs）。
//
// 外壳代管的唯一一件「页内」事是记最近对象：落到带第二段的对象地址就记一条本机历史（pages/my-work/recent-objects.ts）——
// 记的是地址不是状态，且只有外壳站在每次 hash 变化的必经之路上。
//
// 键盘监听只挂一个：Ctrl/⌘+K 开命令面板、Ctrl/⌘+W 关活动标签、Ctrl/⌘+Shift+T 重开，三条在同一个 keydown 里分派——两个监听各认
// 各的会在「谁先 preventDefault」上互相猜。命令面板（shell/CommandPaletteHost）因此只是受控件：open 态在这里、TopBar 搜索位与快捷键
// 两个入口指向同一份态。面板读最近对象用的是 recent-objects.ts 那一份读函数与地址写法，由外壳注入，host 不认识存储。

/** 说明页只有开关关着的部署才用到：按需取块，不占入口块。模块级常量，各标签与每次渲染共用同一个 lazy，不会重挂也不会重复取块。 */
const WarehouseNotEnabled = lazy(() => import('./shell/WarehouseNotEnabled').then((m) => ({ default: m.WarehouseNotEnabled })));

/** hash 落到标签集上：对象 / 模块地址开或激活对应标签；工作台、空 hash 与词表外的 id 都是「没有活动标签」。 */
function applyHash(state: WorkspaceState, hash: string): WorkspaceState {
  const tab = tabForHash(hash, pageTitleById);
  return tab ? openTab(state, tab) : activateTab(state, null);
}

// 恢复收藏或在已打开的工作区跟随旧链接，都在分配标签之前迁移，避免多出「操作者与授予」「供应商协议」「渠道产品」「服务区域」「口岸与申报路径」「渠道择优」「运输段」「外部轨迹时间确认」「异常处理」标签和历史记录。
const migrateHash = (hash: string) =>
  migrateExceptionsHash(migrateCasesHash(migrateTrackingHash(migrateTransportHash(migrateLabelHash(migrateShipmentHash(migratePortsPathsHash(migrateServiceAreasHash(migrateChannelHash(migrateSupplierAgreementsHash(migrateApprovalHash(hash)))))))))));
const hashMoves = (hash: string) => migrateHash(hash) !== hash;
function currentWorkspaceHash(): string {
  const hash = migrateHash(window.location.hash);
  if (hash !== window.location.hash) window.history.replaceState(window.history.state, '', hash);
  return hash;
}

/** 刷新之前这张标签停的地址，只带允许跨刷新的那几个查询参数。 */
const addressBeforeReload = (memory: ViewMemory, id: string) => returnAddress(id, memory.read(id, 'address', '#/' + id, true).current);

function workspaceFromStorageAndLocation(scope: string | null, memory: ViewMemory): WorkspaceState {
  const hash = guardReturnAddress(scope, currentWorkspaceHash());
  if (hash !== window.location.hash) window.history.replaceState(window.history.state, '', hash);
  const stored = loadWorkspaceState(viewStorage('localStorage', scope), pageTitleById);
  const kept = dropMovedTabs(forgetMovedClosedTabs(stored, hashMoves), hashMoves, (id) => addressBeforeReload(memory, id), hash);
  return applyHash(kept, hash);
}

// 模块 id 必须在导航词表内才记：未知 id 的地址上面已落回工作台，历史里若留下它，就成了一条查无出处的模块。
// 标题只从模块名与对象标识拼，不发请求取名——对象名称属业务数据，列表页打开时自己知道、进详情页再显。
function recordRecentObjectFromHash(storage: ReturnType<typeof viewStorage>): void {
  const hit = recentObjectFromHash(window.location.hash);
  if (!hit) return;
  const moduleTitle = pageTitleById[hit.moduleId];
  if (moduleTitle === undefined) return;
  recordRecentObject(storage, {
    moduleId: hit.moduleId,
    objectId: hit.objectId,
    title: recentObjectTitle(moduleTitle, hit.moduleId, hit.objectId),
    at: new Date().toISOString(),
  });
}

/** 单一编辑器组；不分栏（spec 判断项 2 推荐第一版不做），id 只为 EditorGroup 的拖拽载荷与面板上下文有个名字。 */
const MAIN_EDITOR_GROUP_ID = 'main';

export function Layout() {
  const scope = useViewScope();
  const storage = useMemo(() => viewStorage('localStorage', scope ?? null), [scope]);
  return scope === undefined ? <PageLoading /> : (
    <PersonalStorageContext.Provider value={storage}><Workspace scope={scope} /></PersonalStorageContext.Provider>
  );
}

function Workspace({ scope }: { scope: string | null }) {
  const storage = usePersonalStorage();
  const refdataNames = useRefdataCatalogue();
  const readRecentObjectsForPalette = useCallback(() => listRecentObjects(storage), [storage]);
  const [memory] = useState(() => new ViewMemory(viewStorage('sessionStorage', scope)));
  const [workspace, setWorkspace] = useState(() => workspaceFromStorageAndLocation(scope, memory));
  // 事件回调（快捷键、EditorGroup 的各 on*）里读最新状态用 ref，不靠闭包——它们在同一帧里可能连着来两次。
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  // 各标签上次停在的完整地址：hashchange 时按 oldURL 记下离开的那一格，回程时读。只在回程那一刻被读、不驱动渲染，放 ref。
  const [restoredAddresses] = useState(() => new Map(workspace.tabs.map(({ id }) => [id, addressBeforeReload(memory, id)])));
  const tabAddresses = useRef<TabAddressBook>(restoredAddresses);
  // 保活与新鲜期：哪些标签打开过（打开过才挂页面）、各标签被切走的时刻、每张标签第几次挂载（进 renderTab 的 key，加一即按
  // 新开页重挂）。这几样与换活动标签在同一个事件里改、同一次渲染生效——放到渲染之后再判，回来那一帧会先露出旧内容再换成
  // 重读中的空白，新打开的标签也会先空一帧。
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<string>>(
    () => new Set(workspace.activeTabId !== null ? [workspace.activeTabId] : []),
  );
  const hiddenSince = useRef(new Map<string, number>());
  const [mountGenerations, setMountGenerations] = useState<ReadonlyMap<string, number>>(() => new Map());
  const noteActivation = (leaving: string | null, arriving: string | null) => {
    if (leaving === arriving) return;
    const now = Date.now();
    if (leaving !== null) hiddenSince.current.set(leaving, now);
    if (arriving === null) return;
    setVisitedTabs((visited) => (visited.has(arriving) ? visited : new Set(visited).add(arriving)));
    if (returnNeedsFreshMount(hiddenSince.current.get(arriving), now, answerFreshForMs, tabHasUnsavedInput(arriving))) {
      setMountGenerations((generations) => new Map(generations).set(arriving, (generations.get(arriving) ?? 0) + 1));
    }
    hiddenSince.current.delete(arriving);
  };
  // 关掉的标签忘掉离开时刻：重新打开它是一张新标签，从打开那一刻起算。打开过的集合不在这里剪——关掉的标签再回来必经激活，
  // 激活那一刻已记回；在副作用里按一份旧的标签集去剪，反倒可能剪掉同一事件里刚记下的那张。
  useEffect(() => {
    const open = new Set(workspace.tabs.map((tab) => tab.id));
    for (const id of [...hiddenSince.current.keys()]) if (!open.has(id)) hiddenSince.current.delete(id);
  }, [workspace.tabs]);
  const noteActivationRef = useRef(noteActivation);
  noteActivationRef.current = noteActivation;

  useEffect(() => {
    saveWorkspaceState(storage, workspace);
    const open = new Set(workspace.tabs.map(t => t.id));
    tabAddresses.current = new Map([...tabAddresses.current].filter(([id]) => open.has(id)));
    for (const [id, hash] of tabAddresses.current) {
      memory.track(id, 'address', { current: returnAddress(id, hash), persist: true });
    }
  }, [workspace, storage, memory]);

  // 对象页递来自己的名称，记到它那张标签上（shell/object-tab-names.ts）；标签栏摆的是换过字的那一份。
  useEffect(() => subscribeObjectTabNames((tabId, name) => setWorkspace((state) => nameObjectTab(state, tabId, name))), []);
  const tabFaces = useMemo(() => workspace.tabs.map(workspaceTabFace), [workspace.tabs]);

  useEffect(() => {
    // 首帧也记一次：刷新回到详情页、从收藏直接打开，都是「打开过」；同一对象去重置顶，重复记不会多出一条。
    recordRecentObjectFromHash(storage);
    const onHashChange = (event: HashChangeEvent) => {
      const hash = currentWorkspaceHash();
      noteArrival(hash);
      tabAddresses.current = rememberTabAddress(tabAddresses.current, hashOfUrl(event.oldURL), pageTitleById);
      noteActivationRef.current(workspaceRef.current.activeTabId, tabForHash(hash, pageTitleById)?.id ?? null);
      setWorkspace((state) => applyHash(state, hash));
      recordRecentObjectFromHash(storage);
    };
    // 在保活页面读取地址前完成兼容跳转。
    window.addEventListener('hashchange', onHashChange, true);
    return () => window.removeEventListener('hashchange', onHashChange, true);
  }, []);

  /**
   * 把一个标签操作落到状态上，活动标签若因此变了就把新位置写回 hash（hashchange 回流时 openTab 已开则激活，幂等）。
   * 先改 ref 再 setState：同一帧里紧接着的第二个操作要在第一个的结果上算。
   */
  const applyWorkspace = (operation: (state: WorkspaceState) => WorkspaceState) => {
    const prev = workspaceRef.current;
    const next = forgetMovedClosedTabs(operation(prev), hashMoves);
    if (next === prev) return;
    workspaceRef.current = next;
    setWorkspace(next);
    if (next.activeTabId !== prev.activeTabId) {
      // ref 已先改成新活动标签，随后的 hashchange 看到的是同一张、不再记；所以关标签落到邻居这条路在这里记。
      noteActivation(prev.activeTabId, next.activeTabId);
      window.location.hash = addressForTab(tabAddresses.current, next.activeTabId);
    }
  };

  /** 人点的关标签：会把没提交的输入一起丢掉的，先问一句。 */
  const closeTabs = (operation: (state: WorkspaceState) => WorkspaceState) => {
    const unsaved = unsavedTabsClosedBy(workspaceRef.current, operation, tabHasUnsavedInput);
    if (unsaved.length > 0 && !window.confirm(closeTabsQuestion(unsaved.map((id) => pageTitleById[moduleIdOfTab(id)] ?? id)))) return;
    applyWorkspace(operation);
  };

  const navigate = (hash: string) => {
    window.location.hash = hash;
  };
  const setActive = (id: string) => navigate(`#/${id}`);

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const openCommandPalette = () => setCommandPaletteOpen(true);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isOpenCommandPaletteShortcut(e)) {
        // Ctrl+K 在 Chromium 默认聚焦地址栏，不拦下来面板开了焦点却跑了。
        e.preventDefault();
        setCommandPaletteOpen(true);
        return;
      }
      const shortcut = workspaceShortcutOf(e);
      if (shortcut === null) return;
      const current = workspaceRef.current;
      if (shortcut === 'close-active-tab') {
        // 工作台上没有可关的标签：不拦，让浏览器自己的 Ctrl+W 照常——吞了却什么都不做比不接更糟。
        if (current.activeTabId === null) return;
        e.preventDefault();
        closeTabs((state) => closeTab(state, current.activeTabId!));
      } else {
        if (current.closedTabs.length === 0) return;
        e.preventDefault();
        applyWorkspace(reopenClosed);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const sidebarResize = useResize({
    direction: 'horizontal',
    initialSize: workspace.sidebarWidth,
    minSize: SIDEBAR_WIDTH_MIN,
    maxSize: SIDEBAR_WIDTH_MAX,
  });
  useEffect(() => {
    setWorkspace((state) => (state.sidebarWidth === sidebarResize.size ? state : setSidebarWidth(state, sidebarResize.size)));
  }, [sidebarResize.size]);

  // 窄屏的左栏收在顶栏那枚钮后面。窗口拉宽时一并当收起了，免得再缩窄时自己弹出来。
  const narrow = useNarrowShell();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  // 命令面板换得了页，开面板时也收起，免得换过去以后还盖着。
  useEffect(() => {
    if (!narrow || commandPaletteOpen) setMenuOpen(false);
  }, [narrow, commandPaletteOpen]);
  useDrawerKeys(menuOpen, closeMenu);

  const { density } = useDensity();
  const principal = useSessionPrincipal();
  // 作用域 chip 显本会话绑定的集团（票 group-legal-entities-uiux/11）；答不出时 TopBar 照旧显兜底句。
  const boundTenant = useBoundTenant();

  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId) ?? null;
  const activeModuleId = activeTab ? moduleIdOfTab(activeTab.id) : WORKBENCH_MODULE_ID;

  // 仓配是可选能力：部署开关明确关着才收起仓配入口，答出之前与答不出都照旧摆（shell/use-warehouse-switch.ts）。
  const warehouseOffered = useWarehouseOffered();
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>(() =>
    loadWorkspaceMode(storage, activeModuleId, warehouseOffered),
  );
  useEffect(() => {
    setWorkspaceMode((current) => {
      const next = resolveWorkspaceMode(activeModuleId, current, warehouseOffered);
      if (next !== current) saveWorkspaceMode(storage, next);
      return next;
    });
  }, [activeModuleId, warehouseOffered]);

  const handleWorkspaceModeChange = (nextMode: WorkspaceMode) => {
    setWorkspaceMode(nextMode);
    saveWorkspaceMode(storage, nextMode);
    if (nextMode === 'warehouse' && !isWarehouseModule(activeModuleId)) {
      setActive(workspaceHomeModule.warehouse);
    } else if (nextMode === 'parcel' && isWarehouseModule(activeModuleId)) {
      setActive(workspaceHomeModule.parcel);
    }
  };
  // 打不开的页不摆在左栏（navigation-access）：只在确知某一格授予不在身上时收起，不知道照摆。
  const { navigation: navigationStanding } = useNavigationStanding();
  // 左栏各页旁的件数与工作台是同一轮读回来的（my-work/work-queue-store.ts）；工作台没读过之前不摆。
  const queueBadges = useWorkQueueBadges();
  const activeNavigationSections = useMemo(
    () =>
      sectionsOpenTo(workspaceMode === 'warehouse' ? warehouseNavigationSections : parcelNavigationSections, navigationStanding).map((section) => ({
        ...section,
        items: section.items.map((item) => (queueBadges[item.id] ? { ...item, badge: queueBadges[item.id] } : item)),
      })),
    [workspaceMode, navigationStanding, queueBadges],
  );
  // 离开一支队列的页时只重读那一页的队列：人刚在那页办完几件，左栏那个数得跟着变。
  const leftModule = useRef(activeModuleId);
  useEffect(() => {
    if (leftModule.current !== activeModuleId) refreshWorkQueuesOfPage(leftModule.current);
    leftModule.current = activeModuleId;
  }, [activeModuleId]);

  // 检查器：内容由列表页经 useInspector 交进来；控制口 useMemo 住，Provider 值不随每次渲染换引用。
  const [inspectorContent, setInspectorContent] = useState<InspectorContent | null>(null);
  // 主区里有几个供内容的列表在声明——标签保活后藏着的页也挂着，但只有活动标签声明（ListPageTemplate），实际是零个或一个；
  // 为零时右边不出检查器栏。
  // 计数而不是布尔：换标签时旧页撤回与新页声明的先后不由这里定。
  const [inspectorOffers, setInspectorOffers] = useState(0);
  const inspectorController = useMemo<InspectorController>(
    () => ({
      show: (content) => setInspectorContent(content),
      clear: () => setInspectorContent(null),
      offer: () => {
        setInspectorOffers((n) => n + 1);
        return () => setInspectorOffers((n) => n - 1);
      },
    }),
    [],
  );
  // 布局副作用：要先于页面的普通副作用清——标签保活后切回列表页，ListPageTemplate 会在自己的副作用里把选中行重交检查器，
  // 这里若晚一步清就把它刚交的那份抹掉。
  useLayoutEffect(() => {
    setInspectorContent(null);
  }, [workspace.activeTabId]);
  // 页面「回到某标签」的口：与点标签同一条回程，落回那张标签上次停的地址。
  // 关一张再回去（票 business-party-redesign/14）要先在标签集上算，所以走 applyWorkspace：活动标签换成要回的那一张之后，它把
  // 那张标签上次停的地址写回 hash，与关标签落到邻居是同一条路。applyWorkspace 每次渲染是一份新闭包，这个口只造一次，经 ref
  // 取最新的那一份。
  const applyWorkspaceRef = useRef(applyWorkspace);
  applyWorkspaceRef.current = applyWorkspace;
  const tabReturn = useMemo<TabReturnController>(
    () => ({
      returnTo: (tabId) => {
        window.location.hash = addressForTab(tabAddresses.current, tabId);
      },
      isOpen: (tabId) => workspaceRef.current.tabs.some((tab) => tab.id === tabId),
      closeAndReturnTo: (closeTabId, returnTabId) => {
        const returnTab = tabForHash(`#/${returnTabId}`, pageTitleById);
        // 词表里没有的模块造不出标签：不关也不动，免得把人关在一张没有去处的页外面。
        if (returnTab === null) return;
        applyWorkspaceRef.current((state) => closeAndReturn(state, closeTabId, returnTab));
      },
    }),
    [],
  );
  const inspectorResize = useResize({
    direction: 'horizontal',
    initialSize: workspace.inspectorWidth,
    minSize: INSPECTOR_WIDTH_MIN,
    maxSize: INSPECTOR_WIDTH_MAX,
    // 把手在栏的左边、栏在右边：往左拖是变宽，与侧栏相反。
    reverse: true,
  });
  useEffect(() => {
    setWorkspace((state) =>
      state.inspectorWidth === inspectorResize.size ? state : setInspectorWidth(state, inspectorResize.size),
    );
  }, [inspectorResize.size]);
  // applyWorkspace 每次渲染新建，但它只读 ref 与稳定的 setState，第一份与最新一份等价，所以这里可以不依赖它。
  const toggleInspector = useCallback(() => applyWorkspace((state) => setInspectorVisible(state, !state.inspectorVisible)), []);
  const inspectorToggle = useMemo(
    () => ({ visible: workspace.inspectorVisible, toggle: toggleInspector }),
    [workspace.inspectorVisible, toggleInspector],
  );

  // 标签图标沿侧栏同一张表按模块取；对象标签与它的模块页同图标——标签 id 带对象段，表要按 id 键入，所以逐标签映一遍。
  const tabIconMap = useMemo(() => {
    const map: Record<string, ElementType> = {};
    for (const tab of workspace.tabs) {
      const icon = sidebarIconMap[moduleIdOfTab(tab.id)];
      if (icon) map[tab.id] = icon;
    }
    return map;
  }, [workspace.tabs]);

  // 首屏渲完、浏览器空闲时预取各域页面块，此后切页不再等块（懒加载与预取的取舍见 page-registry）。
  useEffect(() => {
    // 类型里总有 requestIdleCallback，旧版 Safari 实际没有，退回定时。
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => prefetchPages());
    else window.setTimeout(prefetchPages, 1500);
  }, []);

  // 工作台在保活模式下要自己摆：@idpxyz/ui-workspace 的保活分支只要还有标签就把各标签面板全藏起来、不渲 emptyStateContent，
  // 回到工作台（没有活动标签）时主区是一片空白。工作台按设计不是标签（理由见 workspace-state.ts 文件头），所以这时把它
  // 渲进标签面板的容器里——容器按各面板上的 data-tab-panel 找。根治归上游 idp-ui：保活分支在没有活动标签时也该渲空态。
  // 一张标签都没有时容器不在，工作台照旧走 emptyStateContent。
  const editorHostRef = useRef<HTMLDivElement>(null);
  const [workbenchHost, setWorkbenchHost] = useState<HTMLElement | null>(null);
  const workbenchOverTabs = workspace.activeTabId === null && workspace.tabs.length > 0;
  useLayoutEffect(() => {
    const host = workbenchOverTabs
      ? (editorHostRef.current?.querySelector('[data-tab-panel]')?.parentElement ?? null)
      : null;
    setWorkbenchHost((current) => (current === host ? current : host));
  });

  // 按标签 id 键住内容：两张标签同一模块（列表与它的一份详情）时不复用同一个页面实例，页内状态不串。键里再带第几次挂载：
  // 离开满新鲜期回来时加一，按新开页重挂。页面块按域懒加载：加载态与取不回来都只占这一张标签的页面区。
  const resetView = () => {
    const id = workspaceRef.current.activeTabId;
    if (!id || tabHasUnsavedInput(id)) return;
    memory.reset(id);
    inspectorController.clear();
    const addresses = new Map(tabAddresses.current);
    addresses.delete(id);
    tabAddresses.current = addresses;
    window.history.replaceState(window.history.state, '', addressForTab(addresses, id));
    setMountGenerations(prev => new Map(prev).set(id, (prev.get(id) ?? 0) + 1));
  };

  const renderTab = (tabId: string) => {
    if (!visitedTabs.has(tabId)) return null;
    const moduleId = moduleIdOfTab(tabId);
    const Page = isWarehouseWithdrawn(moduleId, warehouseOffered) ? WarehouseNotEnabled : pageById[moduleId];
    return (
      <CurrentTabContext.Provider key={`${tabId}\u0000${mountGenerations.get(tabId) ?? 0}`} value={tabId}>
        {refusedPage(moduleId, navigationStanding) ? (
          <div className="flex flex-1 items-center justify-center overflow-auto">
            <StateSlot state={{ kind: 'notGranted' }} />
          </div>
        ) : Page ? (
          <PageChunkBoundary>
            <Suspense fallback={<PageLoading />}>
              <Page />
            </Suspense>
          </PageChunkBoundary>
        ) : (
          <UnwiredModule moduleId={moduleId} />
        )}
      </CurrentTabContext.Provider>
    );
  };

  const sidebar = (width: number) => (
    <Sidebar
      width={width}
      onFileClick={(id) => {
        closeMenu();
        setActive(id);
      }}
      activeFile={parentPageById[activeModuleId] ?? activeModuleId}
      navigationSections={activeNavigationSections}
      iconMap={sidebarIconMap}
    />
  );

  return (
    <div className="h-screen w-screen flex flex-col bg-idpxyz-bg text-idpxyz-text overflow-hidden">
      <TopBar
        moduleTitle={pageTitleById[activeModuleId] || activeModuleId}
        principal={principal}
        tenantName={boundTenant}
        onSignOut={() => { memory.signOut(); logout(); }}
        onOpenCommandPalette={openCommandPalette}
        workspaceMode={workspaceMode}
        onWorkspaceModeChange={warehouseOffered ? handleWorkspaceModeChange : undefined}
        menu={narrow ? { open: menuOpen, toggle: () => setMenuOpen((open) => !open) } : undefined}
      />
      <CommandPaletteHost
        open={commandPaletteOpen}
        onOpenChange={setCommandPaletteOpen}
        standing={navigationStanding}
        readRecent={readRecentObjectsForPalette}
        recentObjectHash={recentObjectHash}
        inspector={inspectorToggle}
        warehouseOffered={warehouseOffered}
      />

      <div className="flex flex-1 overflow-hidden">
        {narrow ? (
          menuOpen ? (
            <NavigationDrawer onClose={closeMenu}>
              {warehouseOffered ? (
                <div className="shrink-0 px-3 py-2.5">
                  <WorkspaceModeSwitch mode={workspaceMode} onChange={handleWorkspaceModeChange} />
                </div>
              ) : null}
              <div className="flex min-h-0 flex-1">{sidebar(260)}</div>
            </NavigationDrawer>
          ) : null
        ) : (
          <>
            {sidebar(sidebarResize.size)}
            <div className="resize-handle-h" onMouseDown={sidebarResize.handleMouseDown} />
          </>
        )}
        {/* main 地标：读屏用户跳过导航直达页面内容的锚点。data-density 是密度两档在 DOM 上的落点（第一轮 01 第 4 条），
            给只能从 DOM 读档的消费者（样式选择器、探针）用；ListPageTemplate 走的是 useDensity，不读它。
            Provider 只包主区：检查器的内容只能来自主区里的页面。 */}
        <main className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor min-w-0" data-density={density}>
          <InspectorProvider value={inspectorController}>
          <RefdataNamesContext.Provider value={refdataNames}>
          <WorkspaceViewStateProvider memory={memory} tabIds={workspace.tabs.map((tab) => tab.id)}>
          <TabReturnProvider value={tabReturn}>
          <div ref={editorHostRef} className="contents">
          <EditorGroup
            group={{ id: MAIN_EDITOR_GROUP_ID, tabs: tabFaces, activeTab: workspace.activeTabId ?? '' }}
            isActive
            showSplitButtons={false}
            onActivate={() => {}}
            // 点已活动的那张不写 hash：hash 上可能带着页内的 ?view= 或第三段，重写会剥掉它们而页面实例不换，地址与屏上所示就失配了。
            onTabClick={(id) => {
              if (id !== workspaceRef.current.activeTabId) navigate(addressForTab(tabAddresses.current, id));
            }}
            onTabClose={(id) => closeTabs((state) => closeTab(state, id))}
            onTabPin={(id) => applyWorkspace((state) => togglePinned(state, id))}
            onCloseOthers={(id) => closeTabs((state) => closeOthers(state, id))}
            onCloseToRight={(id) => closeTabs((state) => closeToRight(state, id))}
            onCloseAll={() => closeTabs(closeAll)}
            onReopenClosed={() => applyWorkspace(reopenClosed)}
            onTabReorder={(from, to) => applyWorkspace((state) => reorderTabs(state, from, to))}
            // 分栏按钮关着（判断项 2），这两个回调到不了；EditorGroup 把它们声明成必填，给空函数不给假实现。
            onSplitRight={() => {}}
            onSplitDown={() => {}}
            tabIconMap={tabIconMap}
            // 标签不编颜色：点的颜色要从对象状态层来，等检查器把「选中对象的状态簇」立起来再说（票面第 3 条）。
            getTabRiskDot={() => null}
            renderContent={renderTab}
            emptyStateContent={<Workbench onNavigate={setActive} />}
            preserveInactiveTabContent
          />
          </div>
          {workbenchOverTabs && workbenchHost ? createPortal(<Workbench onNavigate={setActive} />, workbenchHost) : null}
          </TabReturnProvider>
          </WorkspaceViewStateProvider>
          </RefdataNamesContext.Provider>
          </InspectorProvider>
        </main>
        {/* 不供检查器内容的页（多数列表页、工作台页、对象页）右边什么都不留：常驻一条只写「本页没有内容」的空栏
            就是右边一块空白（票 admin-web-group-legal-entities/15 用户裁定）。「显示 / 隐藏」偏好照存，到了供内容的页才生效。 */}
        {inspectorOffers === 0 ? null : workspace.inspectorVisible ? (
          <>
            <div className="resize-handle-h" onMouseDown={inspectorResize.handleMouseDown} />
            <aside
              aria-label="检查器"
              className="flex shrink-0 flex-col overflow-hidden border-l border-idpxyz-border"
              style={{ width: inspectorResize.size }}
            >
              <InspectorPanel
                content={inspectorContent}
                headerActions={
                  <Tooltip content="隐藏检查器" side="left">
                    <Button variant="ghost" size="icon" className="h-5 w-5" aria-label="隐藏检查器" onClick={toggleInspector}>
                      <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </Tooltip>
                }
              />
            </aside>
          </>
        ) : (
          // 折叠态只剩一个展开按钮：位还在（蓝图「即使功能未完整也要留位」），但不占宽。
          <div className="flex shrink-0 flex-col items-center border-l border-idpxyz-border bg-idpxyz-sidebar px-0.5 pt-1">
            <Tooltip content="显示检查器" side="left">
              <Button variant="ghost" size="icon" aria-label="显示检查器" onClick={toggleInspector}>
                <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>
        )}
      </div>
      <WorkspaceStatusBar tabId={workspace.activeTabId} reset={resetView} location={workspaceLocationLabel(activeTab, pageTitleById[WORKBENCH_MODULE_ID])} />
    </div>
  );
}
