import './supplier-workspace.css';
import './party-workspace.css';
import './company-compare.css';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeftToLine, ArrowRightToLine, ChevronDown, ChevronRight, Copy, Eye, FileText, MapPin, Pencil, Plus, SquareArrowOutUpRight, UserPlus } from 'lucide-react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { StateSlot, WorkbenchPageTemplate, toggleWorkbenchSort, type WorkbenchSort } from '../../templates';
import { downloadTextFile } from '../../templates/download-text-file';
import { retainSelectedRows, selectedRows } from '../../templates/list-selection';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers } from '../../query/answers';
import { usePersonalStorage } from '../../shell/view-scope';
import { labelFor } from '../../vocabulary/status';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { completeRegisterRows } from '../complete-register';
import { formatInstant } from '../moment';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { entryHint } from '../operator-grants';
import { countryLabel, currencyLabel } from '../refdata-names';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useRefdataNames } from '../use-refdata-names';
import { listGroupLegalEntities, resolveLegalEntityProfile, type GroupLegalEntityRecord, type RegistrationNumberTypeRecord } from './api';
import {
  arranged,
  boardOf,
  cellId,
  cellText,
  companyIdOf,
  destinationsOf,
  errandOf,
  gridRows,
  groupCellId,
  groupNames,
  groupOrder,
  groupsWithText,
  groupText,
  headId,
  invoiceBrief,
  invoiceText,
  issuesOf,
  liftHints,
  movedTo,
  spotOf,
  subjectOf,
  tabOfGroup,
  wholeText,
  type Cell,
  type CompanyPanelTab,
  type Errand,
  type GroupId,
  type Issue,
  type Lift,
  type Place,
  type Reading,
  type Verdict,
  type Versions,
  type Words,
} from './company-compare';
import { companySummary, companyTaskNames, matchesCompanyTask, type CompanySummary, type CompanyTask } from './company-directory';
import { CompanyCompare, type MenuTarget } from './CompanyCompare';
import { companyDirectoryColumns, CompanyMaintenanceDialog } from './CompanyDirectoryColumns';
import { CompanyDirectoryHead, CompanyTasks, DirectoryHelp, directoryViews, FilterChips, noDirectoryFilter, type CountOf, type DirectoryFilter, type DirectoryTask, type DirectoryView } from './CompanyDirectoryHead';
import { objectHash, profileEditHash } from './group-legal-entities-address';
import { legalEntityExportCsv, legalEntityExportFileName } from './legal-entity-export';
import type { RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { defaultLegalEntitySort, legalEntityListConditions, legalEntityNeedsAttention, legalEntityNoMatchNote, legalEntitySortColumns, registrationCountryOptions, type LegalEntityStatusFilter } from './legal-entity-list';
import type { ProfileEditRequest } from './legal-entity-profile-sections';
import { neighborsOf, prefetchLegalEntityReads } from './legal-entity-reads';
import { LegalEntityDetailPanel } from './LegalEntityDetailPanel';
import { LegalEntityCorrectionDialog } from './LegalEntityHeaderParts';
import { localDateOf } from './license-validity';
import { sortableOr } from './list-order';
import { gridStep } from './party-network';
import { DragCard, keysTaken, useCopy } from './party-workspace-parts';
import { partyAnswersDomain } from './party-writes';
import { useRegisterList } from './register-list';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from './SupplyMenu';
import { hasUnsavedDraft, registrationGroup } from './unsaved-guard';
import { useCompanyDrag } from './use-company-drag';
import { useCompanyDirectoryProfiles } from './use-company-profiles';
import { useCompanySigning, useCompanyVersions } from './use-company-signing';

// 列表取回后预读右栏的前几行：一行三个很小的读，二十行是六十个请求，再多就只读选中行的邻行。
const prefetchedRowLimit = 20;
const info = moduleInfoById['group-legal-entities'];
const noVersions: Reading<Versions> = { kind: 'pending' };
/** 菜单里最多列几条拖放能做的：公司一多，菜单会长过屏幕。 */
const carriedLimit = 8;

const orderKey = 'group-legal-entities:compare-order';
/** 各人自己排的列次序，记在本机。 */
function useCompanyOrder(): [string[], (next: string[]) => void] {
  const storage = usePersonalStorage();
  const [order, setOrder] = useState<string[]>(() => {
    try {
      const stored: unknown = JSON.parse(storage.getItem(orderKey) ?? '[]');
      return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  });
  return [
    order,
    (next) => {
      setOrder(next);
      storage.setItem(orderKey, JSON.stringify(next));
    },
  ];
}

/**
 * 公司主体的一页：对照（一家一列）与列表（一家一行）两种看法，同一批公司、同一个右栏。游标只在这里挂——对象页与登记视图不渲它，
 * 也就不白取一页。
 */
export function CompanyDirectoryView({
  mayWrite,
  types,
  typeNameOf,
  onOpenRegister,
}: {
  mayWrite: boolean;
  types: readonly RegistrationNumberTypeRecord[];
  typeNameOf: RegistrationNumberTypeNameOf;
  onOpenRegister: () => void;
}) {
  // 检索词在地址里（`?q=`）：别处的引用链接带着它过来，筛到那一条；刷新与换标签回来也还在。
  const [search, setSearch] = useAddressKeyword();
  const [view, setView] = useTabViewState<DirectoryView>('legal-entities.view', 'compare');
  const compare = view === 'compare';
  const [status, setStatus] = useTabViewState<LegalEntityStatusFilter>('legal-entities.status', 'ALL');
  const [country, setCountry] = useTabViewState('legal-entities.registration-country', 'ALL');
  const [task, setTask] = useTabViewState<CompanyTask>('legal-entities.task', 'all');
  const filter: DirectoryFilter = { status, country, task };
  const [storedSort, setSort] = useTabViewState<WorkbenchSort>('legal-entities.sort', defaultLegalEntitySort);
  // 标签里记着的可能是读口不排的列（名称列从前可排），按缺省序读。
  const sort = sortableOr(storedSort, legalEntitySortColumns, defaultLegalEntitySort);
  const [folded, setFolded] = useTabViewState<GroupId[]>('legal-entities.folded', []);
  const [current, setCurrent] = useTabViewState<string | null>('legal-entities.cell', null);
  const [found, setFound] = useState<{ cell: string } | null>(null);
  const [order, setOrder] = useCompanyOrder();
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [correcting, setCorrecting] = useState<GroupLegalEntityRecord | null>(null);
  const [tasksOf, showTasksOf] = useState<string | null>(null);
  const copy = useCopy();
  const { addToast } = useToast();

  // ── 右栏 ──
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('legal-entities.selected', null);
  // 同一家公司的同一分区也可能跳往另一张证照。确认放弃后需用新请求重新初始化编辑器。
  const [editSession, setEditSession] = useState(0);
  const [asked, setAsked] = useState<{ id: string; edit?: ProfileEditRequest; tab?: { tab: CompanyPanelTab } } | null>(null);
  // 详情栏里的公司资料就地编辑不是模态：换行、关栏会把编辑中的卡连草稿一起卸掉，有没提交的输入时先问一句。登记簿按组查
  // （unsaved-guard.ts）：资料表单挂着且没提交就在簿上。
  const [pendingLeave, setPendingLeave] = useState<{ proceed: () => void } | null>(null);
  const guardChange = (change: () => void) => {
    if (selectedKey !== null && hasUnsavedDraft(registrationGroup('legal-entity-profile'))) {
      setPendingLeave({
        proceed: () => {
          setSelectedKey(null);
          change();
        },
      });
    } else change();
  };
  const selectRow = (key: string | null, want: { edit?: ProfileEditRequest; tab?: CompanyPanelTab } = {}) => {
    // 同一家只是换一签看，正改着的卡还在，不用问。
    if (key !== null && key === selectedKey && !want.edit) {
      if (want.tab) setAsked({ id: key, tab: { tab: want.tab } });
      return;
    }
    guardChange(() => {
      if (want.edit) setEditSession((previous) => previous + 1);
      setAsked(key === null ? null : { id: key, edit: want.edit, tab: want.tab && { tab: want.tab } });
      setSelectedKey(key);
    });
  };

  // ── 读来的 ──
  const conditions = legalEntityListConditions(useSettledKeyword(search), status, country, sort);
  const { answer, previous, pagination, retry } = useCatalogueCursor('party', conditions, listGroupLegalEntities, 'listGroupLegalEntities');
  // 换条件、刷新、存了东西重读时先垫着上一份：整块清成骨架再长回来，右栏也会跟着关掉再打开。
  const body = answer?.kind === 'outcome' ? answer.body : answer === null ? (previous?.body ?? null) : null;
  const waiting = answer === null && body !== null;
  const pager = useRef(pagination);
  if (pagination) pager.current = pagination;
  const pageEntities = body?.entities ?? null;
  const entities = pageEntities ?? [];
  const today = localDateOf(new Date());
  const profiles = useCompanyDirectoryProfiles(entities);
  const known = useRef(new Map<string, CompanySummary>());
  const summaries = new Map(
    entities.map((row, i): [string, CompanySummary] => {
      const { cell, content } = profiles[i];
      const summary = companySummary(cell, content, today);
      // 更正注册号、停用会换掉读资料的键，重读那一会儿照旧显上一份，不整列闪成省略号。
      if (cell.kind === 'pending') return [row.legalEntityId, known.current.get(row.legalEntityId) ?? summary];
      known.current.set(row.legalEntityId, summary);
      return [row.legalEntityId, summary];
    }),
  );
  const lookup = (row: GroupLegalEntityRecord) => summaries.get(row.legalEntityId)!;
  const checking = entities.some((row) => lookup(row).cell.kind === 'pending');
  const unread = entities.filter((row) => lookup(row).cell.kind === 'unavailable').length;
  const readAgain = () => invalidateAnswers([partyAnswersDomain, 'legal-entity']);
  // 只有不带条件的目录一页装得下时，数出来的才是整册的数。
  const unfiltered = useRegisterList(listGroupLegalEntities);
  const everyEntity = completeRegisterRows(unfiltered.answer?.kind === 'outcome' ? unfiltered.answer.body : null, (b) => b.entities);
  const pageComplete = completeRegisterRows(body, (b) => b.entities) !== null;
  const names = new Map((everyEntity ?? entities).filter((row) => row.partyNameKnown).map((row) => [row.legalEntityId, row.partyName]));
  const matched = entities.filter((row) => matchesCompanyTask(task, row, lookup(row)));
  const subjects = arranged(
    matched.map((row) => subjectOf(row, lookup(row), mayWrite)),
    order,
  );
  const visible = compare ? subjects.map((s) => s.row) : matched;
  const empty = everyEntity?.length === 0 && !search && status === 'ALL' && country === 'ALL' && task === 'all';

  // 右栏的三种读预先读好（legal-entity-reads.ts）：这一页取回后先把前若干行读进取数层的缓存，选中一行后再把它的上下邻行读好——
  // 点哪一行、方向键走到哪一行，右栏都直接显，不再先清空成「正在读取」再撑开。
  useEffect(() => {
    if (pageEntities === null) return;
    const timer = window.setTimeout(() => {
      for (const entity of pageEntities.slice(0, prefetchedRowLimit)) prefetchLegalEntityReads(entity);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pageEntities]);
  useEffect(() => {
    if (selectedKey === null || pageEntities === null) return;
    for (const entity of neighborsOf(visible, (row) => row.legalEntityId, selectedKey)) prefetchLegalEntityReads(entity);
  }, [selectedKey, pageEntities, task]);

  // ── 对照 ──
  // 各家的资料都答到才画：行是照各家登过的币种、证照并出来的，一家一家地到会一行一行地插。
  const drawn = compare && !checking && subjects.length > 0;
  const signing = useCompanySigning(drawn);
  const versions = useCompanyVersions(
    entities,
    entities.map((row) => {
      const { cell } = lookup(row);
      return cell.kind === 'status' ? cell.effectiveRevision : undefined;
    }),
    drawn,
  );
  const operators = useOperatorNames();
  useRefdataNames();
  const words: Words = {
    country: (code) => countryLabel(code),
    currency: (code) => currencyLabel(code),
    typeName: typeNameOf,
    company: (id) => names.get(id) ?? id,
    operator: (id) => operatorLabel(id, operators),
    today,
  };
  const rowOf = new Map(entities.map((row) => [row.legalEntityId, row]));
  const sections = drawn ? boardOf(subjects, words, (id) => signing.of(rowOf.get(id)!), (id) => versions.get(id) ?? noVersions) : [];
  const subject = (id: string) => subjects.find((s) => s.id === id);
  const cellOf = (id: string): Cell | undefined => sections.flatMap((s) => s.lines.flatMap((l) => l.cells)).find((c) => c.id === id);
  const grid = drawn ? gridRows(sections, folded, subjects) : [];
  const scroll = useTabScroll('legal-entities.compare', drawn);
  const stageRef = useRef<HTMLDivElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const go = (cell: string) => {
    setCurrent(cell);
    setFound({ cell });
    focusStage();
  };

  const fold = (group: GroupId) => {
    const open = folded.includes(group);
    setFolded(open ? folded.filter((g) => g !== group) : [...folded, group]);
    // 光标在收掉的那几行里时退到组头上，不留在看不见的地方。
    if (!open && current && cellOf(current)?.line.group === group) setCurrent(groupCellId(group, companyIdOf(current)));
  };
  const foldAll = (close: boolean) => {
    setFolded(close ? groupOrder : []);
    const group = close && current ? cellOf(current)?.line.group : undefined;
    if (group) setCurrent(groupCellId(group, companyIdOf(current!)));
  };

  /** 要补的几处，照眼前从上到下的次序；从光标所在的那一处往下找下一处。 */
  const spots = (companies: readonly { id: string }[], only?: Issue['task']) =>
    companies.flatMap((s) => {
      const own = issuesOf(subject(s.id)!, today).filter((i) => !only || i.task === only);
      const at = own.map((i) => spotOf(i, s.id, folded));
      return grid.flat().filter((cell) => at.includes(cell));
    });
  const goNext = (cells: readonly string[]) => {
    if (cells.length) go(cells[(cells.indexOf(current ?? '') + 1) % cells.length]);
  };

  const editWhole = (id: string) =>
    guardChange(() => {
      window.location.hash = profileEditHash(objectHash(id), true);
    });
  const pick = (id: string, tab: CompanyPanelTab, cell: string) => {
    setCurrent(cell);
    selectRow(id, { tab });
  };
  const run = (id: string, errand: Errand | null, tab: CompanyPanelTab, cell: string) => {
    setCurrent(cell);
    if (!errand) selectRow(id, { tab });
    else if (errand.kind === 'section') selectRow(id, { edit: errand.request });
    else if (errand.kind === 'whole') editWhole(id);
    else setCorrecting(subject(id)?.row ?? null);
  };
  const openCell = (c: Cell) => {
    const errand = errandOf(c);
    if (!c.blocks.length && errand) run(c.companyId, errand, c.line.tab, c.id);
    else pick(c.companyId, c.state === 'later' ? 'profile' : c.line.tab, c.id);
  };

  // ── 复制 ──
  const invoiceOf = (id: string) => {
    const s = subject(id);
    return s?.summary.profile ? invoiceText(s.row, s.summary.profile, words) : null;
  };
  const invoiceBriefOf = (id: string) => {
    const found = invoiceOf(id);
    return found && invoiceBrief(found.account, words);
  };
  const copyGroup = (group: GroupId, id: string) => {
    const name = `${subject(id)!.short}的${groupNames[group]}`;
    const section = sections.find((s) => s.id === group)!;
    if (group === 'invoice') {
      const found = invoiceOf(id);
      return found ? copy(name, found.text, invoiceBrief(found.account, words)) : addToast({ type: 'warning', title: '还不能复制开票资料', message: '先补上开票抬头' });
    }
    const text = groupsWithText.includes(group) ? groupText(section, id) : '';
    if (text) copy(name, text, '');
  };
  const copyCell = (c: Cell) => {
    const text = cellText(c);
    if (text) copy(`${subject(c.companyId)!.short}的${c.line.label}`, text, text.includes('\n') ? '' : text);
  };

  // ── 拖放 ──
  const everyId = [...order, ...arranged((everyEntity ?? entities).filter((row) => !order.includes(row.legalEntityId)).map((row) => ({ id: row.legalEntityId, row })), []).map((x) => x.id)];
  const move = (id: string, target: string) => {
    setOrder(movedTo(everyId, subjects.map((s) => s.id), id, target));
    setCurrent(headId(id));
  };
  const settle = (lift: Lift, place: Place, verdict: Verdict) => {
    if (verdict.tone === 'no') return addToast({ type: 'warning', title: '放不到这里', message: verdict.text });
    if (lift.kind === 'company') return move(lift.id, place.companyId);
    const line = place.line?.startsWith(lift.kind + '.') ? place.line : undefined;
    setCurrent(line ? cellId(line, place.companyId) : groupCellId(lift.kind, place.companyId));
    selectRow(place.companyId, { edit: verdict.request });
  };
  const drag = useCompanyDrag({ subjects, scrollRef: scroll.ref, onDrop: settle });

  // ── 菜单 ──
  const openMenu = ({ companyId, cell, group, block }: MenuTarget, x: number, y: number, at: string) => {
    setCurrent(at);
    const s = subject(companyId)!;
    // 一格里有好几位、好几个账户时，复制和修改的是点中的那一个；按键管的是整格，所以不标键。
    const own = cell && cell.blocks.length > 1 && block?.called ? block : undefined;
    const errand = cell && (own ? own.errand : errandOf(cell));
    const text = block?.text || (cell && cellText(cell));
    const place = subjects.indexOf(s);
    const carried = block?.lift ? destinationsOf(subjects, block.lift).slice(0, carriedLimit) : [];
    const lines: SupplyMenuEntry[] = cell
      ? [
          ...(text ? [{ icon: Copy, label: cell.line.group === 'contact' && block?.called ? `复制${block.called}的联系方式` : `复制${own?.called ?? cell.line.label}`, hint: own ? undefined : 'C', run: () => copy(`${s.short}的${cell.line.label}`, text, text.includes('\n') ? '' : text) }] : []),
          ...(errand ? [{ icon: cell.blocks.length ? Pencil : Plus, label: (cell.blocks.length ? '修改' : '填写') + (own?.called ?? cell.line.label), hint: own ? undefined : 'E', run: () => run(companyId, errand, cell.line.tab, cell.id) }] : []),
          ...carried.map(({ place: to, verdict }) => ({ icon: block!.lift!.kind === 'contact' ? UserPlus : MapPin, label: verdict.text, run: () => settle(block!.lift!, to, verdict) })),
          'separator',
        ]
      : group
        ? [
            ...(groupsWithText.includes(group) ? [{ icon: Copy, label: '复制' + groupNames[group], hint: 'C', run: () => copyGroup(group, companyId) }] : []),
            { icon: folded.includes(group) ? ChevronDown : ChevronRight, label: (folded.includes(group) ? '展开' : '收起') + groupNames[group], hint: 'Enter', run: () => fold(group) },
            'separator',
          ]
        : [];
    const tab = cell?.line.tab ?? (group ? tabOfGroup[group] : 'overview');
    const invoice = invoiceOf(companyId);
    setMenu({
      x,
      y,
      label: `${s.short}可以做的事`,
      entries: [
        ...lines,
        ...(group === 'invoice' ? [] : [{ icon: FileText, label: '复制开票资料', hint: cell || group ? undefined : 'C', issue: invoice ? undefined : '先补上开票抬头', run: () => copyGroup('invoice', companyId) }]),
        { icon: Copy, label: '复制全部资料', run: () => copy(`${s.short}的全部资料`, wholeText(sections, companyId), '') },
        'separator',
        { icon: Eye, label: '看详情', run: () => pick(companyId, tab, at) },
        ...(s.may ? [{ icon: Pencil, label: '更新公司资料', run: () => editWhole(companyId) }] : []),
        ...(subjects.length > 1
          ? [
              { icon: ArrowLeftToLine, label: '往左移', issue: place ? undefined : '已经在最左边', run: () => move(companyId, subjects[place - 1].id) },
              { icon: ArrowRightToLine, label: '往右移', issue: place < subjects.length - 1 ? undefined : '已经在最右边', run: () => move(companyId, subjects[place + 1].id) },
            ]
          : []),
        'separator',
        { icon: Copy, label: '复制公司编码', run: () => copy('公司编码', companyId) },
        { icon: SquareArrowOutUpRight, label: '在新标签打开完整详情', run: () => { window.location.hash = objectHash(companyId); } },
      ],
    });
  };

  // ── 键盘 ──
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (menu || helping || correcting || pendingLeave || tasksOf || keysTaken(event.target)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const does = (action: () => void) => {
      event.preventDefault();
      action();
    };
    if (event.key === '?') return does(() => setHelping(true));
    if (empty) return;
    const wanted = event.shiftKey ? undefined : directoryViews[Number(event.key) - 1];
    if (wanted) return does(() => setView(wanted.id));
    const letter = event.repeat || event.shiftKey ? '' : event.key.toLowerCase();
    if (letter === 'n' && mayWrite) return does(() => guardChange(onOpenRegister));
    // 焦点在右栏、页头的控件上时，下面这些键归它们。
    if (!drawn || (target && target !== document.body && !stageRef.current?.contains(target))) return;
    if (event.shiftKey && event.key === 'ArrowRight') return does(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return does(() => foldAll(true));
    if (event.key === 'Enter' && target?.closest('button,a')) return;
    const at = current !== null && grid.some((row) => row.includes(current)) ? current : null;
    if (at && (event.key === 'Enter' || letter === 'c' || letter === 'e')) {
      const id = companyIdOf(at);
      const cell = cellOf(at);
      const group = sections.find((s) => groupCellId(s.id, id) === at)?.id;
      return does(() => {
        if (event.key === 'Enter') return cell ? openCell(cell) : group ? fold(group) : pick(id, 'overview', at);
        if (letter === 'c') return cell ? copyCell(cell) : copyGroup(group ?? 'invoice', id);
        const errand = cell ? errandOf(cell) : group ? sections.find((s) => s.id === group)!.heads.find((h) => h.id === at)!.issues[0]?.errand : subject(id)!.may ? { kind: 'whole' as const } : null;
        if (errand) run(id, errand, cell?.line.tab ?? 'overview', at);
      });
    }
    const page = Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 34) - 3);
    const to = gridStep(grid, at, event.key, page);
    if (!to) return;
    does(() => {
      setCurrent(to);
      focusStage();
      // 右栏开着时跟着换到光标那一家；正改着资料时不动它。
      if (selectedKey !== null && companyIdOf(to) !== selectedKey && !hasUnsavedDraft(registrationGroup('legal-entity-profile'))) selectRow(companyIdOf(to));
    });
  };
  const handler = useRef(onKey);
  handler.current = onKey;
  useEffect(() => {
    if (!activeTab) return;
    const listener = (event: KeyboardEvent) => handler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [activeTab]);

  // ── 筛选与待办 ──
  const applyFilter = (next: DirectoryFilter) =>
    guardChange(() => {
      setStatus(next.status);
      setCountry(next.country);
      setTask(next.task);
    });
  const countOf: CountOf = (next) => {
    // 状态与注册地按整册数；要补什么得有各家的资料，手上只有眼前这一页的。
    if (next.task === 'all') return search ? null : (everyEntity?.filter((row) => (next.status === 'ALL' || row.status === next.status) && (next.country === 'ALL' || row.registrationCountry === next.country)).length ?? null);
    if (checking || !pageComplete || next.status !== status || next.country !== country) return null;
    return entities.filter((row) => matchesCompanyTask(next.task, row, lookup(row))).length;
  };
  // 对照里点一枚是在眼前这几列里跳，列表里点一枚是按它筛：各数各够得着的那几家。
  const counted = compare ? matched : entities;
  const tasks = (Object.keys(companyTaskNames) as CompanyTask[]).flatMap((t): DirectoryTask[] => {
    if (t === 'all' || t === 'maintenance') return [];
    const count = counted.filter((row) => matchesCompanyTask(t, row, lookup(row))).length;
    return count ? [{ task: t, count }] : [];
  });
  const clearFilters = () =>
    guardChange(() => {
      setSearch('');
      setStatus('ALL');
      setCountry('ALL');
      setTask('all');
    });

  // ── 勾选导出 ──
  // 选中集只记键；翻页后被翻走的行靠这份记忆找回来（list-selection.ts 的 retainSelectedRows）。
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const checkedRows = useRef<Map<string, GroupLegalEntityRecord>>(new Map());
  checkedRows.current = retainSelectedRows(checkedRows.current, checked, entities, (row) => row.legalEntityId);
  const [exporting, setExporting] = useState(false);
  // 导出带上每家公司此刻的当前资料：逐家现问一遍（不走缓存——导出去的表会离开这个页面，要的是此刻册上的）。
  const exportChecked = async () => {
    const rows = selectedRows(checkedRows.current, checked);
    if (rows.length === 0) return;
    setExporting(true);
    try {
      const at = new Date().toISOString();
      const resolutions = await Promise.all(rows.map((row) => resolveLegalEntityProfile(row.legalEntityId, at)));
      const day = localDateOf(new Date());
      const named = new Map([...(everyEntity ?? []), ...entities, ...rows].map((row) => [row.legalEntityId, row]));
      const csv = legalEntityExportCsv(
        rows.map((entity, index) => ({ entity, resolution: resolutions[index] })),
        {
          instant: (value) => formatInstant(value),
          status: (code) => labelFor(code),
          country: (code) => countryLabel(code),
          currency: (code) => currencyLabel(code),
          identityType: (at, typeCode) => typeNameOf(at, typeCode, 'IDENTITY') ?? typeCode,
          profileType: (at, typeCode) => typeNameOf(at, typeCode, 'PROFILE') ?? typeCode,
          entityName: (id) => named.get(id)?.partyName,
        },
        day,
      );
      downloadTextFile(legalEntityExportFileName(day), csv, 'text/csv;charset=utf-8');
    } finally {
      setExporting(false);
    }
  };

  const viewState = waiting
    ? { kind: 'ready' as const }
    : catalogueViewState(answer, entities.length, retry, {
        module: info,
        endpoint: 'GET /commercial-group-legal-entities',
        emptyTitle: '还没有登记任何公司主体',
        emptyDescription: `先登记公司主体，再补充注册地址和开票抬头，核对「可开票」状态。${entryHint(mayWrite, '')}`,
        emptyAction: mayWrite ? { label: '登记第一家公司', onClick: onOpenRegister } : undefined,
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      });
  const refused = viewState.kind === 'notGranted';
  const page = pagination ?? (waiting ? pager.current : undefined);
  const still = () => {};
  const maintained = tasksOf === null ? undefined : visible.find((row) => row.legalEntityId === tasksOf);
  const scope = pageComplete ? '' : '本页 ';

  return (
    <>
      <WorkbenchPageTemplate<GroupLegalEntityRecord>
        title={info.title}
        viewStateKey="legal-entities"
        savedModuleId={empty ? undefined : 'group-legal-entities'}
        head={(parts) => (
          <>
            <CompanyDirectoryHead
              parts={parts}
              title={info.title}
              summary="管理我方签约、开票和结算主体"
              view={view}
              bare={empty || refused}
              search={search}
              filter={filter}
              countries={registrationCountryOptions(types, everyEntity ?? entities, country)}
              countOf={countOf}
              onView={setView}
              onSearch={(value) => guardChange(() => setSearch(value))}
              onStage={(first) => {
                parts.searchRef.current?.blur();
                if (first && grid.length) setCurrent(grid[0][0]);
                focusStage();
              }}
              onFilter={applyFilter}
              onHelp={() => setHelping(true)}
              onRegister={mayWrite && !refused ? () => guardChange(onOpenRegister) : undefined}
            />
            {viewState.kind === 'ready' ? (
              <CompanyTasks
                tasks={tasks}
                view={view}
                active={task}
                scope={scope}
                checking={checking && task !== 'all'}
                unread={unread}
                onTask={(t) => (compare ? goNext(spots(subjects, t)) : applyFilter({ ...filter, task: task === t ? 'all' : t }))}
                onRetry={readAgain}
              />
            ) : null}
            {empty || refused ? null : <FilterChips value={filter} note={!pageComplete && task !== 'all' && !checking ? `本页符合 ${matched.length} / ${entities.length} 家` : undefined} onApply={applyFilter} />}
            {waiting ? (
              <div className="relative">
                <div aria-hidden className="bp-progress" />
              </div>
            ) : null}
          </>
        )}
        board={
          !compare ? undefined : drawn ? (
            <CompanyCompare
              {...{ subjects, sections, folded, current, found, drag, scroll, stageRef, invoiceBriefOf }}
              selected={selectedKey}
              onFold={fold}
              onFoldAll={() => foldAll(!sections.every((s) => folded.includes(s.id)))}
              onPick={pick}
              onOpen={openCell}
              onRun={run}
              onCopy={copy}
              onCopyCell={copyCell}
              onCopyGroup={copyGroup}
              onNextIssue={(id) => goNext(spots([{ id }]))}
              onMenu={openMenu}
              onRetry={() => {
                readAgain();
                signing.retry();
              }}
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-hidden px-3">
              <StateSlot state={{ kind: 'loading', shape: 'table' }} />
            </div>
          )
        }
        onRefresh={() =>
          guardChange(() => {
            retry();
            unfiltered.retry();
            readAgain();
            if (compare) signing.retry();
          })
        }
        refreshing={answer === null}
        search={{ value: search, onChange: (value) => guardChange(() => setSearch(value)) }}
        pagination={
          page && {
            ...page,
            onPrevious: waiting ? still : () => guardChange(page.onPrevious),
            onNext: waiting ? still : (cursor) => guardChange(() => page.onNext(cursor)),
            pageSize: page.pageSize && { ...page.pageSize, onChange: (size) => guardChange(() => page.pageSize!.onChange(size)) },
          }
        }
        columns={companyDirectoryColumns({ typeNameOf, lookup, mayWrite, showTasks: showTasksOf, parentName: (id) => names.get(id) ?? id })}
        rows={visible}
        rowKey={(row) => row.legalEntityId}
        selectedKey={selectedKey}
        onSelect={(key) => selectRow(key)}
        selection={compare ? undefined : { selected: checked, onChange: setChecked }}
        bulkActions={
          <Button variant="ghost" size="sm" className="shrink-0" disabled={exporting} onClick={() => void exportChecked()}>
            {exporting ? '正在导出…' : '导出所选（CSV，含公司资料）'}
          </Button>
        }
        rowAttention={legalEntityNeedsAttention}
        sort={sort}
        onSort={(key) => guardChange(() => setSort(toggleWorkbenchSort(sort, key)))}
        noMatchText={
          task === 'all'
            ? legalEntityNoMatchNote
            : checking
              ? '正在核对公司资料…'
              : unread
                ? '部分公司的资料没读到，请重试'
                : pageComplete
                  ? `没有「${companyTaskNames[task]}」的公司`
                  : `本页没有「${companyTaskNames[task]}」的公司，可翻页查看`
        }
        onClearFilters={clearFilters}
        renderDetail={(key) => {
          const row = visible.find((entity) => entity.legalEntityId === key);
          return row ? (
            <LegalEntityDetailPanel
              key={editSession}
              row={row}
              requestedTab={asked?.id === key ? asked.tab : undefined}
              requestedEdit={asked?.id === key ? asked.edit : undefined}
              onEditReceived={() => setAsked(null)}
              onClose={() => selectRow(null)}
              onOpenObjectPage={() => {
                window.location.hash = objectHash(row.legalEntityId);
              }}
              onChanged={retry}
              typeNameOf={typeNameOf}
            />
          ) : null;
        }}
        // 筛出为空不是空态：带着下推条件或翻过页的零行报 ready，表格区另显 noMatchText。
        viewState={viewState}
      />
      {maintained ? (
        <CompanyMaintenanceDialog
          row={maintained}
          summary={lookup(maintained)}
          typeNameOf={typeNameOf}
          mayWrite={mayWrite}
          close={() => showTasksOf(null)}
          edit={(request) => {
            showTasksOf(null);
            selectRow(maintained.legalEntityId, { edit: request });
          }}
        />
      ) : null}
      {correcting ? <LegalEntityCorrectionDialog row={correcting} onClose={() => setCorrecting(null)} onChanged={retry} /> : null}
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      <DragCard drag={drag} hint={drag.view ? liftHints[drag.view.source.kind] : ''} />
      <DirectoryHelp open={helping} view={view} mayWrite={mayWrite} onClose={() => setHelping(false)} />
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={pendingLeave !== null}
        tone="warning"
        title="放弃修改？"
        message="继续操作将放弃尚未保存的公司资料修改。"
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        onConfirm={() => {
          pendingLeave?.proceed();
          setPendingLeave(null);
        }}
        onCancel={() => setPendingLeave(null)}
      />
    </>
  );
}
