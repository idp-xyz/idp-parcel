import './supplier-workspace.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Ban,
  CalendarCheck,
  CalendarRange,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleHelp,
  Copy,
  CopyPlus,
  FilePlus2,
  Handshake,
  ListFilter,
  ListTree,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  SquareArrowOutUpRight,
  Table2,
  UserPlus,
  Workflow,
  X,
} from 'lucide-react';
import { Button, ConfirmDialog, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useSplitResize, useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import { ADDRESS_KEYWORD_PARAM, hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { downloadTextFile } from '../../templates/download-text-file';
import { selectedOnPage, toggleAllOnPage, toggleSelected } from '../../templates/list-selection';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { listRatioCap } from '../../templates/workbench';
import { useTabScroll, useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { currentDisplayTimeZone } from '../moment';
import { quotedPriceCardHash } from '../pricing/price-card-address';
import { useMayWriteRegistry } from '../use-operator-grants';
import { agreementDetailHash, agreementStartHash } from './agreement-detail-view';
import { agreementState } from './agreement-management';
import { renewalIssue } from './agreement-options';
import type { PartyRelationshipRecord } from './api';
import { businessPartyObjectHash, registerViewHash } from './business-parties-address';
import { useCopyToClipboard } from './detail-primitives';
import { objectHash as legalEntityHash } from './group-legal-entities-address';
import { localDateOf } from './license-validity';
import { partyRelationshipApprovalPrefill, type PartyRelationshipDraft } from './party-relationship-form';
import { PartyRelationshipRegistrationForm } from './PartyRelationshipRegistrationForm';
import { SupplyMenu, Key, type SupplyMenuEntry, type SupplyMenuState } from './SupplyMenu';
import { sideExists, SupplierWorkspaceSide } from './SupplierWorkspaceSide';
import { SupplierCoverage } from './SupplierCoverage';
import { GraphKey, SupplierGraph } from './SupplierGraph';
import { SupplierTimeline, TimelineKey } from './SupplierTimeline';
import { SupplierTree, TreeLevels } from './SupplierTree';
import { SupplierWorkspaceHelp, type SupplyView } from './SupplierWorkspaceHelp';
import {
  SUPPLIER_AGREEMENTS_ENTITY_PARAM,
  SUPPLIER_AGREEMENTS_NOT_BEFORE_PARAM,
  supplierAgreementDraftHash,
  withSupplierAgreementRenewals,
  withSupplierAgreementUntil,
} from './supplier-agreements-address';
import {
  companyById,
  cooperateIssue,
  cooperationBetween,
  draftIssue,
  mayCooperate,
  mayDraft,
  recentCooperationStart,
  isSupplyTask,
  serviceName,
  supplyTaskList,
  unitName,
  type SupplyAction,
  type SupplyAgreement,
  type SupplyNetwork,
  type SupplyTask,
} from './supplier-network';
import { endedLineCount, timeRowAt, timeRowSpot, timeRowsOf, timeScaleOf, timeStep } from './supplier-timeline';
import { graphStep, graphSubject, supplyGraphOf, type GraphNode } from './supplier-graph';
import { supplyExportCsv, supplyExportFileName } from './supplier-export';
import { cellsOf, coverageMisses, coverageOf, coverageStep, firstFound, poolStep, segmentId, segmentPlace, supplierPool } from './supplier-coverage';
import {
  anyRowOpen,
  foldableKeys,
  lifeScaleOf,
  outermostKey,
  rowSelection,
  selectionOf,
  selectionText,
  treeDimensionsOf,
  treeRowsOf,
  treeStep,
  visibleAgreements,
  type TreeDimension,
  type TreeFilter,
  type TreeRow,
  type SupplySelection,
} from './supplier-tree';
import { hasUnsavedDraft, publicationGroup } from './unsaved-guard';
import { useSupplierNetwork } from './use-supplier-network';
import { useSupplyDrag } from './use-supply-drag';

const info = moduleInfoById['supplier-workspace'];
const sideMinWidth = 400;
/** 左栏窄过这个数，右栏就盖在上面，不再并排。 */
const sideBySideMin = 900;
const maxCompanyTabs = 5;

/** service 是冲着哪个环节去的，办完回到那一格。 */
type Compose =
  | { kind: 'cooperate'; supplierId?: string; companyId?: string; service?: string; from: number }
  | { kind: 'confirm'; relationship: PartyRelationshipRecord; service?: string };
interface Parties {
  supplierId?: string;
  companyId?: string;
  service?: string;
}

const views: { id: SupplyView; label: string; icon: typeof ListTree; title: string }[] = [
  { id: 'tree', label: '层级', icon: ListTree, title: '谁和谁签了什么，一层层看（1）' },
  { id: 'coverage', label: '服务覆盖', icon: Table2, title: '揽收、仓储、干线、派送各由谁承接，哪些还没签约（2）' },
  { id: 'time', label: '有效期', icon: CalendarRange, title: '每份协议到哪天为止，哪些快到期了（3）' },
  { id: 'graph', label: '关系图', icon: Workflow, title: '签约主体、供应商、协议和价格表怎么连着，断在哪一环（4）' },
];

/** 焦点此刻在哪：打字、弹层里各收各的键；其余才归本页。 */
function keysTaken(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const box = target.closest('[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"],[role="combobox"],[role="tablist"]');
  if (box && !box.classList.contains('sw-pool-list')) return true;
  if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox';
}

export function SupplierWorkspacePage() {
  const data = useSupplierNetwork();
  const { network, now } = data;
  const mayWrite = useMayWriteRegistry();
  const { addToast } = useToast();
  const copy = useCopyToClipboard();
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;

  // ── 视图 ──
  const [phrase, setPhraseText] = useAddressKeyword('private');
  const [viewText, setViewText] = useTabViewState('supplier-workspace.view', 'tree');
  const view: SupplyView = views.find((v) => v.id === viewText)?.id ?? 'tree';
  const [companyId, setCompany] = useTabViewState('supplier-workspace.company', '');
  const [taskText, setTaskText] = useTabViewState('supplier-workspace.task', '');
  const [ended, setEnded] = useTabViewState('supplier-workspace.ended', false);
  const [levels, setLevels] = useTabViewState('supplier-workspace.levels', '');
  const [selectedText, setSelectedText] = useTabViewState<string | null>('SupplierWorkspace.selectedKey', null);
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('supplier-workspace.closed', () => new Set(), false);
  const [opened, setOpened] = useTabViewState<ReadonlySet<string>>('supplier-workspace.opened', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('supplier-workspace.current', null, false);
  const [cell, setCell] = useTabViewState<string | null>('supplier-workspace.cell', null, false);
  const [unit, setUnit] = useTabViewState<string | null>('supplier-workspace.unit', null, false);
  const [spot, setSpot] = useTabViewState<string | null>('supplier-workspace.spot', null, false);
  const [dot, setDot] = useTabViewState<string | null>('supplier-workspace.dot', null, false);
  /** 别处带过来、已经接住的那个编号。 */
  const [carried, setCarried] = useTabViewState('supplier-workspace.carried', '');
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const task: SupplyTask | '' = isSupplyTask(taskText) ? taskText : '';
  const dimensions = useMemo(() => treeDimensionsOf(levels), [levels]);
  const company = network && !companyById(network, companyId) ? '' : companyId;
  const filter = useMemo((): TreeFilter => ({ companyId: company, task, phrase, ended }), [company, task, phrase, ended]);
  const rows = useMemo(() => (network && view === 'tree' ? treeRowsOf(network, filter, dimensions, closed, opened) : []), [network, view, filter, dimensions, closed, opened]);
  const visible = useMemo(() => (network ? visibleAgreements(network, filter) : []), [network, filter]);
  const scale = useMemo(() => lifeScaleOf(visible, now), [visible, now]);
  const coverage = useMemo(() => (network && view === 'coverage' ? coverageOf(network, filter) : null), [network, view, filter]);
  const pool = useMemo(() => (network && view === 'coverage' ? supplierPool(network, filter) : []), [network, view, filter]);
  const timeScale = useMemo(() => (network && view === 'time' ? timeScaleOf(network, now) : null), [network, view, now]);
  const lines = useMemo(() => (network && timeScale ? timeRowsOf(network, filter, timeScale) : []), [network, filter, timeScale]);
  const graph = useMemo(() => (network && view === 'graph' ? supplyGraphOf(network, filter) : null), [network, view, filter]);
  const cells = coverage ? cellsOf(coverage) : [];
  const nothing = coverage ? coverageMisses(coverage, pool) : timeScale ? !lines.length : graph ? !graph.nodes.size : !rows.length;
  const tasks = useMemo(() => (network ? supplyTaskList(network, company) : []), [network, company]);
  // 层级与关系图里一版占一行，有效期一行是一份协议，各按勾上之后会多出来的行数说。
  const endedCount = !network ? 0 : view === 'time' ? endedLineCount(network, company) : network.agreements.filter((a) => a.ended && (!company || a.companyId === company)).length;
  const pendingIds = useMemo(() => new Set(data.drafts.map((d) => d.objectId)), [data.drafts]);
  const issueOf = useCallback((a: SupplyAgreement) => (a.draft ? '还在审批' : !a.record.contentRegistered ? '这份协议没有登记条款，续不了' : renewalIssue(a.record, data.agreements, pendingIds, now)), [data.agreements, pendingIds, now]);

  // 收起过的分组会把找到的行藏起来：开始筛的那一下全部展开，之后人自己再收。
  const setPhrase = (next: string) => {
    if (!phrase && next) setClosed(new Set());
    setPhraseText(next);
    setCarried('');
  };
  /** 人自己动了筛选或分组，地址里带来的编号就去掉：留着它，下回从别处再带同一个来，认不出是新的一次。 */
  const dropCarried = () => {
    if (!carried) return;
    setCarried('');
    window.history.replaceState(window.history.state, '', hashWithQueryValue(window.location.hash, ADDRESS_KEYWORD_PARAM, ''));
  };
  const setTask = (next: SupplyTask | '') => {
    if (next) setClosed(new Set());
    setTaskText(next);
    dropCarried();
  };
  const pickCompany = (next: string) => {
    setCompany(next);
    dropCarried();
  };
  const changeLevels = (next: TreeDimension[]) => {
    setLevels(next.join(','));
    setClosed(new Set());
    setOpened(new Set());
    setCurrent(null);
  };
  const clearFilters = () => {
    setPhraseText('');
    setTaskText('');
    setCompany('');
    setCarried('');
  };

  // ── 右栏 ──
  const [compose, setCompose] = useState<Compose | null>(null);
  const [composeDirty, setComposeDirty] = useState(false);
  /** 刚为哪一格办好了谁的合作。 */
  const [brought, setBrought] = useState<{ segment: string; supplierId: string } | null>(null);
  const [leaving, setLeaving] = useState<{ title: string; message: string; confirm: string; go: () => void } | null>(null);
  const selection = useMemo(() => {
    const s = selectionOf(selectedText);
    return s && network && sideExists(network, s) ? s : null;
  }, [selectedText, network]);
  const sideOpen = compose !== null || selection !== null;
  /** 右栏里那张合作表单写了一半时，先问一句再换掉它。 */
  const leaveCompose = (go: () => void) => {
    const done = () => {
      setCompose(null);
      setComposeDirty(false);
      go();
    };
    if (compose && composeDirty) setLeaving({ title: '放弃这段合作？', message: '填好的内容还没提交，离开后不保留。', confirm: '放弃', go: done });
    else done();
  };
  const select = (next: SupplySelection | null) => leaveCompose(() => setSelectedText(selectionText(next)));

  /**
   * 从别的页带着编号过来：上一回留下的主体、待办与收起的分组会把要找的那几行挡住，都撤掉。同一个编号只撤一次——
   * 切走再切回来地址里还是它，那时留着的筛选是人后来自己加的。
   */
  const [arriving, setArriving] = useState('');
  const ownHash = useOwnHash();
  const arrive = () => {
    const word = hashQueryValue(ownHash(), ADDRESS_KEYWORD_PARAM);
    if (!word || word === carried) return;
    setCarried(word);
    setArriving(word);
    setCompany('');
    setTaskText('');
    setClosed(new Set());
    if (!compose) setSelectedText(null);
  };
  useOwnAddressChange(arrive);
  useLayoutEffect(arrive, []);
  // 带来的编号只有已结束的协议对得上时，替人把那几份显示出来，不然看到的是「没有符合条件的」。
  useEffect(() => {
    if (!network || !arriving) return;
    const found = (withEnded: boolean) => visibleAgreements(network, { companyId: '', task: '', phrase: arriving, ended: withEnded }).length > 0;
    if (!found(false) && found(true)) setEnded(true);
    setArriving('');
  }, [network, arriving]);

  /** 打开签约、续签或变更的表单，办完回这里。 */
  const openForm = (hash: string, onLeave?: () => void) => {
    const go = () => {
      onLeave?.();
      window.location.hash = hash;
    };
    if (hasUnsavedDraft(publicationGroup('SUPPLIER_AGREEMENT')))
      setLeaving({ title: '另开一份协议？', message: '「供应商协议」里还有一份没提交的内容。草稿留在本浏览器标签页，下次从原来的入口打开可以接着填。', confirm: '另开一份', go });
    else go();
  };
  const openObject = (hash: string) => {
    window.location.hash = hash;
  };
  const start = (action: 'copy' | 'renew' | 'amend', a: SupplyAgreement) => (action === 'renew' ? renew([a]) : openForm(agreementStartHash(action, a.record)));

  // 每次打开都当一张新表单：同一对双方取消了再拖一次，不该带着上一回的输入。
  const composed = useRef(0);
  const cooperate = (parties: Parties) => {
    if (!network) return;
    const { supplierId } = parties;
    const issue = cooperateIssue(network, parties);
    if (issue) {
      addToast({ type: 'info', title: '不能建立合作', message: issue });
      return;
    }
    const viewing = companyById(network, company);
    // 只说了供应商时，先替人填上还没合作的那一家，正筛着的主体优先；都合作过就空着让人选。
    const open = network.companies.filter((c) => !c.closed && (!supplierId || mayCooperate(network, supplierId, c)));
    const companyId = parties.companyId ?? (open.find((c) => c.entityId === viewing?.entityId) ?? (supplierId ? open[0] : undefined))?.entityId;
    leaveCompose(() => {
      composed.current += 1;
      setCompose({ kind: 'cooperate', supplierId, companyId, service: parties.service, from: composed.current });
    });
  };
  const withNotBefore = (hash: string, supplierId?: string, companyId?: string) =>
    hashWithQueryValue(hash, SUPPLIER_AGREEMENTS_NOT_BEFORE_PARAM, network && supplierId && companyId ? recentCooperationStart(network, supplierId, companyId, now) : '');
  const draft = (parties: Parties) => {
    if (!network) return;
    const { supplierId } = parties;
    const issue = draftIssue(network, parties);
    if (issue) {
      addToast({ type: 'info', title: '不能起草协议', message: issue });
      return;
    }
    const wanted = parties.companyId ?? company;
    // 没有在用合作的那一家在协议表单里选不出这家供应商，不拿它预填。
    const partners = network.companies.filter((c) => (supplierId ? mayDraft(network, supplierId, c) : !c.closed));
    const chosen = partners.find((c) => c.entityId === wanted)?.entityId ?? (supplierId && partners.length === 1 ? partners[0].entityId : undefined);
    openForm(withNotBefore(supplierAgreementDraftHash({ supplierId, companyId: chosen, service: parties.service }), supplierId, chosen));
  };
  const act = (action: SupplyAction) => {
    if (!network) return;
    if (action.kind === 'cooperate') cooperate(action);
    else if (action.kind === 'draft') draft(action);
    else if (action.kind === 'confirm') {
      const { relationship } = cooperationBetween(network, action.supplierId, action.companyId);
      if (relationship) leaveCompose(() => setCompose({ kind: 'confirm', relationship, service: action.service }));
    } else {
      const a = network.agreements.find((x) => x.key === action.key);
      if (a) openForm(withNotBefore(hashWithQueryValue(agreementStartHash('copy', a.record), SUPPLIER_AGREEMENTS_ENTITY_PARAM, action.companyId), a.supplierId, action.companyId));
    }
  };
  /** until 是在有效期里拖定的那天，只管一份。 */
  const renew = (list: readonly SupplyAgreement[], until?: string) => {
    const due = list.filter((a) => !issueOf(a)).sort((a, b) => Date.parse(a.endsAt ?? '') - Date.parse(b.endsAt ?? ''));
    if (!due.length) {
      addToast({ type: 'info', title: '不能续签', message: list.length ? issueOf(list[0]) : '先选中一份协议' });
      return;
    }
    const hash = withSupplierAgreementRenewals(agreementStartHash('renew', due[0].record), due.map((a) => a.record));
    openForm(until ? withSupplierAgreementUntil(hash, { day: until, asked: Date.now() }) : hash, () => setChecked(new Set()));
  };
  const onCooperationSaved = (sent: PartyRelationshipDraft | null) => {
    addToast({ type: 'success', title: '合作关系已登记' });
    const supplierId = compose?.kind === 'confirm' ? compose.relationship.holderId : (sent?.holder ?? compose?.supplierId);
    const partner = compose?.kind === 'confirm' ? compose.relationship.counterpartyId : sent?.counterparty;
    const companyId = network?.companies.find((c) => c.partyId === partner)?.entityId;
    setCompose(null);
    setComposeDirty(false);
    if (compose?.service && companyId) {
      const segment = segmentId(companyId, compose.service);
      setCell(segment);
      setSelectedText('segment:' + segment);
      setBrought(supplierId ? { segment, supplierId } : null);
    } else if (supplierId) setSelectedText('supplier:' + supplierId);
    data.refresh();
  };

  // ── 左栏 ──
  const treeScroll = useTabScroll('supplier-workspace.tree', network !== null && view === 'tree');
  const coverageScroll = useTabScroll('supplier-workspace.coverage', network !== null && view === 'coverage');
  const timeScroll = useTabScroll('supplier-workspace.time', network !== null && view === 'time');
  const graphScroll = useTabScroll('supplier-workspace.graph', network !== null && view === 'graph');
  const listScroll = { tree: treeScroll, coverage: coverageScroll, time: timeScroll, graph: graphScroll }[view];
  /** 接方向键的那一块：树、格子、时间轴，或关系图。 */
  const stageRef = useRef<HTMLDivElement>(null);
  const poolRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const drag = useSupplyDrag({ network, scrollRef: listScroll.ref, onAction: act, onRefuse: (text) => addToast({ type: 'info', title: '放不到这里', message: text }) });
  const toggle = (row: TreeRow) => {
    const flip = (previous: ReadonlySet<string>) => {
      const next = new Set(previous);
      if (!next.delete(row.key)) next.add(row.key);
      return next;
    };
    setCurrent(row.key);
    if (row.kind === 'group') {
      setClosed(flip);
      dropCarried();
    } else setOpened(flip);
  };
  const unfolded = anyRowOpen(rows);
  // 一次展开或收起很多行，光标那一行会被挤到别处，换一个数让树把它滚回眼前。
  const [reveal, setReveal] = useState(0);
  const unfoldAll = () => {
    if (!network) return;
    setClosed(new Set());
    setOpened(new Set(foldableKeys(network, dimensions).agreements));
    setReveal((n) => n + 1);
  };
  const foldAll = () => {
    if (!network) return;
    setClosed(new Set(foldableKeys(network, dimensions).groups));
    setOpened(new Set());
    dropCarried();
    setCurrent(outermostKey(rows, current));
    setReveal((n) => n + 1);
  };
  const pick = (row: TreeRow) => {
    setCurrent(row.key);
    const next = rowSelection(row);
    if (next) select(next);
  };
  const pickInTime = (next: SupplySelection) => {
    setSpot(selectionText(next));
    select(next);
  };
  /** 关系图里点一处：待办的直接去办，缺价格表的打开那份协议看，其余打开详情。 */
  const pickInGraph = (node: GraphNode) => {
    setDot(node.id);
    if (node.kind !== 'todo' || node.todo === 'pricing') {
      const { selection: next } = graphSubject(node);
      if (next) select(next);
    } else if (!mayWrite) return;
    else if (node.todo === 'cooperate') cooperate({ companyId: node.companyId });
    else {
      const { supplierId, companyId, state } = node.vacancy.cooperation;
      act({ kind: state === 'CANDIDATE' ? 'confirm' : 'draft', supplierId, companyId });
    }
  };
  /** 点的是主体或名单里的供应商时，格子上的光标撤掉：接着按 N、C 说的是右栏里打开的那一样，不是先前那一格。 */
  const pickInCoverage = (next: SupplySelection, at?: string) => {
    setCell(at ?? null);
    if (next.kind === 'supplier') setUnit(next.id);
    select(next);
  };
  const check = (key: string) => setChecked((previous) => toggleSelected(previous, key));
  const listedKeys = visible.map((a) => a.key);
  const chosen = network?.agreements.filter((a) => checked.has(a.key)) ?? [];
  const renewable = chosen.filter((a) => !issueOf(a)).length;
  const exportChosen = () => {
    if (!network) return;
    downloadTextFile(supplyExportFileName(localDateOf(new Date())), supplyExportCsv(chosen, { network, cards: data.cards, now, renewalIssueOf: issueOf }), 'text/csv;charset=utf-8');
  };

  // ── 菜单 ──
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  /** companyId 是从哪家主体名下点的，供应商的几件事先按它填。 */
  const openMenu = (target: SupplySelection | null, companyId: string, x: number, y: number) => {
    if (!network || !target) return;
    const entries = menuEntries(target, companyId, network);
    if (entries.length) setMenu({ x, y, label: '可以做的事', entries });
  };
  const newSupplier = () => {
    window.location.hash = registerViewHash('#/business-parties', 'business-party');
  };
  const menuEntries = ({ kind, id }: SupplySelection, companyId: string, net: SupplyNetwork): SupplyMenuEntry[] => {
    const goto = (hash: string) => () => {
      window.location.hash = hash;
    };
    if (kind === 'agreement') {
      const a = net.agreements.find((x) => x.key === id);
      if (!a) return [];
      const { objectId } = a.record;
      const rest: SupplyMenuEntry[] = [
        { icon: Copy, label: '复制协议编号', run: () => copy('协议编号', objectId) },
        {
          icon: SquareArrowOutUpRight,
          label: a.draft ? '查看审批稿' : '打开完整协议',
          run: () => openObject(agreementDetailHash(a.record, 'summary', a.draft ? 'supplier-workspace' : undefined)),
        },
      ];
      // 没登记过条款的老协议没有东西可续、可抄（同协议详情）。
      if (!mayWrite || a.draft || !a.record.contentRegistered) return rest;
      const others = net.companies.filter((c) => c.entityId !== a.companyId && mayDraft(net, a.supplierId, c));
      const newest = !data.agreements.some((o) => o.objectId === objectId && o.version !== a.record.version && Date.parse(o.publishedAt) > Date.parse(a.record.publishedAt));
      return [
        { icon: CalendarCheck, label: '续签', hint: 'R', issue: issueOf(a) || undefined, run: () => renew([a]) },
        ...(newest && !pendingIds.has(objectId) && agreementState(a.record, now) === '已生效' ? [{ icon: PenLine, label: '变更条款并发新版', run: () => start('amend', a) }] : []),
        { icon: CopyPlus, label: '复制为新协议', run: () => start('copy', a) },
        ...others.slice(0, 5).map((c) => ({ icon: CopyPlus, label: `照这份为 ${c.short} 起草`, run: () => act({ kind: 'copy', key: a.key, companyId: c.entityId }) })),
        'separator' as const,
        ...rest,
      ];
    }
    if (kind === 'plan') {
      const planId = id.split('@')[0];
      return [
        { icon: Copy, label: '复制价格表编号', run: () => copy('价格表编号', planId) },
        { icon: SquareArrowOutUpRight, label: '打开价格表', run: goto(quotedPriceCardHash(planId, true)) },
      ];
    }
    if (kind === 'segment') {
      const { companyId: buyer, service } = segmentPlace(id);
      if (!mayWrite || !companyById(net, buyer)) return [];
      const place = { companyId: buyer, service: service || undefined };
      return [
        { icon: FilePlus2, label: service ? `起草${serviceName(service)}协议` : '起草协议', hint: 'N', issue: draftIssue(net, place) || undefined, run: () => draft(place) },
        { icon: Handshake, label: '建立合作关系', hint: 'C', issue: cooperateIssue(net, place) || undefined, run: () => cooperate(place) },
      ];
    }
    if (kind === 'supplier') {
      const open = net.companies.filter((c) => mayCooperate(net, id, c));
      const waiting = companyId && cooperationBetween(net, id, companyId).state === 'CANDIDATE';
      return [
        ...(mayWrite
          ? [
              ...(waiting ? [{ icon: Handshake, label: '确认合作关系', run: () => act({ kind: 'confirm', supplierId: id, companyId }) }] : []),
              { icon: FilePlus2, label: '起草协议', hint: 'N', issue: draftIssue(net, { supplierId: id }) || undefined, run: () => draft({ supplierId: id, companyId: companyId || undefined }) },
              ...open.slice(0, 5).map((c, i) => ({ icon: Handshake, label: `与 ${c.short} 建立合作`, hint: i ? undefined : 'C', run: () => cooperate({ supplierId: id, companyId: c.entityId }) })),
              'separator' as const,
            ]
          : []),
        { icon: Copy, label: '复制单位编号', run: () => copy('单位编号', id) },
        { icon: SquareArrowOutUpRight, label: '打开单位资料', run: goto(businessPartyObjectHash(id)) },
      ];
    }
    return [
      ...(mayWrite
        ? [
            { icon: FilePlus2, label: '起草协议', hint: 'N', issue: draftIssue(net, { companyId: id }) || undefined, run: () => draft({ companyId: id }) },
            { icon: Handshake, label: '建立合作关系', hint: 'C', issue: cooperateIssue(net, { companyId: id }) || undefined, run: () => cooperate({ companyId: id }) },
            'separator' as const,
          ]
        : []),
      { icon: Copy, label: '复制主体编号', run: () => copy('主体编号', id) },
      { icon: SquareArrowOutUpRight, label: '打开主体资料', run: goto(legalEntityHash(id)) },
    ];
  };
  const newEntries: SupplyMenuEntry[] = [
    { icon: FilePlus2, label: '起草供应商协议', hint: 'N', run: () => draft({}) },
    { icon: Handshake, label: '建立合作关系', hint: 'C', run: () => cooperate({}) },
    { icon: UserPlus, label: '新增供应商', run: newSupplier },
  ];

  // ── 键盘 ──
  /** 名单里的光标；被筛掉了的不算，不然键会办到一家看不见的供应商头上。 */
  const held = pool.some((u) => u.supplierId === unit) ? unit : null;
  // 单字母键对的是光标所在的那一行或那一格；没有光标时按右栏里打开的那一样。
  const subject = (): { selection: SupplySelection | null; companyId: string } => {
    if (view === 'coverage') {
      if (held && poolRef.current?.contains(document.activeElement)) return { selection: { kind: 'supplier', id: held }, companyId: company };
      return cells.some((c) => c.id === cell) ? { selection: { kind: 'segment', id: cell! }, companyId: '' } : { selection, companyId: '' };
    }
    if (view === 'time') return timeRowAt(lines, spot) < 0 ? { selection, companyId: '' } : { selection: selectionOf(spot), companyId: '' };
    if (graph) {
      const node = dot === null ? undefined : graph.nodes.get(dot);
      return node ? graphSubject(node) : { selection, companyId: '' };
    }
    const row = rows.find((r) => r.key === current);
    return row ? { selection: rowSelection(row), companyId: row.companyId } : { selection, companyId: '' };
  };
  /** R 续签谁：勾选的几份；没勾就是光标那一份。格子里不止一份时要先点开其中一份，不替人猜。 */
  const renewalTargets = (): SupplyAgreement[] => {
    if (view === 'tree' && chosen.length) return chosen;
    const at = subject().selection;
    if (at?.kind !== 'segment') return network?.agreements.filter((a) => at?.kind === 'agreement' && a.key === at.id) ?? [];
    const here = cells.find((c) => c.id === at.id)?.agreements ?? [];
    return here.length === 1 ? here : here.filter((a) => selection?.kind === 'agreement' && a.key === selection.id);
  };
  const changeView = (next: SupplyView) => {
    setMenu(null);
    setViewText(next);
    if (!network || !selection || next === view) return;
    // 右栏里打开着的那一样带过去当光标，不然方向键和 R、N、C 办的还是那个视图里上次停的地方。
    const text = selectionText(selection);
    setCell(selection.kind === 'segment' ? selection.id : null);
    setSpot(text);
    setDot(text);
    if (next !== 'tree') return;
    const same = treeRowsOf(network, filter, dimensions, closed, opened).filter((r) => selectionText(rowSelection(r)) === text);
    if (!same.some((r) => r.key === current)) setCurrent(same[0]?.key ?? null);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || leaving) return;
    if (keysTaken(event.target)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const onControl = !!target?.closest('button,a,input');
    const onStage = !!target && (target === document.body || !!stageRef.current?.contains(target));
    const inPool = !!target && !!poolRef.current?.contains(target);
    const done = (run: () => void) => {
      event.preventDefault();
      run();
    };
    if (event.key === '/') return done(() => searchRef.current?.focus());
    if (event.key === '?') return done(() => setHelping(true));
    const wanted = views[Number(event.key) - 1];
    if (wanted) return done(() => changeView(wanted.id));
    if (event.key === 'Escape') {
      if (compose) return done(() => leaveCompose(() => stageRef.current?.focus({ preventScroll: true })));
      if (selection)
        return done(() => {
          setSelectedText(null);
          stageRef.current?.focus({ preventScroll: true });
        });
      if (view === 'tree' && checked.size) return done(() => setChecked(new Set()));
      return;
    }
    const letter = event.key.toLowerCase();
    if (mayWrite && !event.repeat && ['r', 'n', 'c'].includes(letter)) {
      if (letter === 'r') return done(() => renew(renewalTargets()));
      const { selection: at, companyId } = subject();
      const place = at?.kind === 'segment' ? segmentPlace(at.id) : null;
      const parties: Parties = place
        ? { companyId: place.companyId, service: place.service || undefined }
        : at?.kind === 'supplier'
          ? { supplierId: at.id, companyId: companyId || undefined }
          : at?.kind === 'company'
            ? { companyId: at.id }
            : {};
      if (letter === 'n') return done(() => draft(parties));
      return done(() => cooperate(parties.supplierId ? { supplierId: parties.supplierId } : parties));
    }
    if ((!onStage && !inPool) || (onControl && (event.key === ' ' || event.key === 'Enter'))) return;
    const page = Math.max(1, Math.floor((listScroll.ref.current?.clientHeight ?? 440) / 44) - 2);
    /** 右栏开着时跟着光标换，一路看下去不必每次再按回车；正填着表单时不动它。 */
    const follow = (next: SupplySelection | null | undefined) => {
      if (selection && !compose && next) setSelectedText(selectionText(next));
    };
    if (view === 'coverage') {
      if (event.key === 'Enter' || event.key === ' ') {
        if (inPool) return done(() => held && pickInCoverage({ kind: 'supplier', id: held }));
        return done(() => cells.some((c) => c.id === cell && !c.idle) && select({ kind: 'segment', id: cell! }));
      }
      if (inPool) {
        const next = poolStep(pool, held, event.key, page);
        if (next)
          done(() => {
            setUnit(next);
            if (selection && !compose) setCell(null);
            follow({ kind: 'supplier', id: next });
          });
        return;
      }
      const next = coverage && coverageStep(coverage, cell, event.key);
      if (next)
        done(() => {
          setCell(next);
          stageRef.current?.focus({ preventScroll: true });
          if (!cells.some((c) => c.id === next && c.idle)) follow({ kind: 'segment', id: next });
        });
      return;
    }
    if (view === 'time') {
      if (event.key === 'Enter' || event.key === ' ') {
        const at = timeRowAt(lines, spot) < 0 ? null : selectionOf(spot);
        return done(() => at?.id && select(at));
      }
      const next = timeStep(lines, spot, event.key, page);
      if (next)
        done(() => {
          setSpot(next);
          stageRef.current?.focus({ preventScroll: true });
          const at = selectionOf(next);
          if (at?.id) follow(at);
        });
      return;
    }
    if (graph) {
      const node = dot === null ? undefined : graph.nodes.get(dot);
      if (event.key === 'Enter' || event.key === ' ') return done(() => node && pickInGraph(node));
      // 刷新之后光标没留下，右栏还开着时，从打开着的那一处接着走。
      const next = graphStep(graph, node ? dot : selectionText(selection), event.key, page);
      if (next)
        done(() => {
          setDot(next);
          stageRef.current?.focus({ preventScroll: true });
          const at = graph.nodes.get(next)!;
          if (at.kind !== 'todo') follow(graphSubject(at).selection);
        });
      return;
    }
    if (event.shiftKey && event.key === 'ArrowRight') return done(unfoldAll);
    if (event.shiftKey && event.key === 'ArrowLeft') return done(foldAll);
    const row = rows.find((r) => r.key === current);
    if (event.key === 'Enter') {
      if (!row) return;
      return done(() => (rowSelection(row) ? pick(row) : row.kind === 'vacancy' || row.kind === 'bare' ? openRowTask(row) : toggle(row)));
    }
    if (event.key === ' ') {
      if (row?.kind === 'agreement') done(() => check(row.agreement.key));
      else if (row) event.preventDefault();
      return;
    }
    const step = treeStep(rows, current, event.key, page);
    if (!step) return;
    done(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      stageRef.current?.focus({ preventScroll: true });
      const next = rows.find((r) => r.key === step.focus);
      follow(next && rowSelection(next));
    });
  };
  const openRowTask = (row: TreeRow) => {
    if (!mayWrite) return;
    if (row.kind === 'bare') cooperate({ companyId: row.companyId });
    else if (row.kind === 'vacancy') {
      const { supplierId, companyId, state } = row.vacancy.cooperation;
      act({ kind: state === 'CANDIDATE' ? 'confirm' : 'draft', supplierId, companyId });
    }
  };
  const keyHandler = useRef(onKey);
  keyHandler.current = onKey;
  useEffect(() => {
    if (!activeTab) return;
    const listener = (event: KeyboardEvent) => keyHandler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [activeTab]);

  // ── 分栏 ──
  const split = useSplitResize('horizontal');
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const container = split.containerRef.current;
    if (!container) return;
    const measure = () => {
      if (container.clientWidth > 0) setWidth(container.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [split.containerRef]);
  const layout = useTabViewRef('supplier-workspace.split.layout', () => ({ ratio: 66, scrollTop: 0, scrollLeft: 0 }), true);
  const restored = useRef(false);
  useLayoutEffect(() => split.setRatio(layout.current.ratio), [split.setRatio, layout]);
  useLayoutEffect(() => {
    if (!restored.current && split.ratio !== layout.current.ratio) return;
    restored.current = true;
    layout.current.ratio = split.ratio;
  }, [split.ratio, layout]);
  const overlay = width > 0 && width < sideBySideMin;
  const ratio = Math.min(split.ratio, listRatioCap(width, compose ? 480 : sideMinWidth));

  const blockedState = catalogueViewState<unknown>(data.blocked, 0, data.refresh, {
    module: info,
    endpoint: 'GET /commercial-supplier-agreements',
    emptyTitle: '',
    emptyDescription: '',
  });
  const endedToggle = endedCount ? (
    <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-idpxyz-breadcrumb">
      <input
        type="checkbox"
        className="h-3.5 w-3.5"
        checked={ended}
        onChange={(e) => {
          setEnded(e.target.checked);
          dropCarried();
        }}
      />
      显示已结束的 {endedCount} 份
    </label>
  ) : null;
  const tabs = network && network.companies.length > 1 && network.companies.length <= maxCompanyTabs ? network.companies : [];
  const ghost = drag.view;
  const verdict = drag.verdictAt(ghost?.over ?? null);
  /** 还没压到能判的地方时，说往哪放。 */
  const ghostHint =
    view === 'graph'
      ? { agreement: '放到另一家签约主体，照它起草一份', supplier: '放到签约主体，或协议一列', company: '放到供应商，或协议一列' }[ghost?.source.kind ?? 'supplier']
      : view === 'tree'
        ? ghost?.over
          ? '原来就在这一家'
          : '放到另一家签约主体上'
        : ghost?.over
          ? '原来就在这一格'
          : ghost?.source.kind === 'agreement'
            ? '放到同一行的另一家主体'
            : '放进一家主体的格子';
  /** 页头的主体签也是落点，不分环节，只认主体。 */
  const tabDrop = (entityId: string) => {
    const at = drag.verdictAt({ companyId: entityId });
    return at ? at.tone + (ghost?.over?.companyId === entityId && ghost.over.service === undefined && !ghost.over.drafting ? ' over' : '') : undefined;
  };
  /** 右栏里正填着、正确认着的那段合作，关系图上先把线虚着画出来。 */
  const pendingLink = (): { supplierId: string; companyId: string } | null => {
    if (compose?.kind === 'cooperate') return compose.supplierId && compose.companyId ? { supplierId: compose.supplierId, companyId: compose.companyId } : null;
    const buyer = compose && network?.companies.find((c) => c.partyId === compose.relationship.counterpartyId);
    return compose && buyer ? { supplierId: compose.relationship.holderId, companyId: buyer.entityId } : null;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-6 py-3">
        <h1 className="type-title font-semibold text-idpxyz-textBright">{info.title}</h1>
        {tabs.length ? (
          <div role="group" aria-label="签约主体" className="flex flex-wrap gap-0.5 rounded-md border border-idpxyz-border p-0.5 type-body">
            <button type="button" className="sw-company" aria-pressed={!company} onClick={() => pickCompany('')}>
              全部主体
            </button>
            {tabs.map((c) => (
              <button
                key={c.entityId}
                type="button"
                className="sw-company"
                title={c.name}
                aria-pressed={company === c.entityId}
                data-company={c.entityId}
                data-drop={tabDrop(c.entityId)}
                onClick={() => pickCompany(c.entityId)}
              >
                {c.short}
              </button>
            ))}
          </div>
        ) : network && network.companies.length > maxCompanyTabs ? (
          <select aria-label="签约主体" className="h-8 max-w-56 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body" value={company} onChange={(e) => pickCompany(e.target.value)}>
            <option value="">全部主体</option>
            {network.companies.map((c) => (
              <option key={c.entityId} value={c.entityId}>
                {c.short}
              </option>
            ))}
          </select>
        ) : null}
        <div role="group" aria-label="视图" className="flex gap-0.5 rounded-md border border-idpxyz-border p-0.5 type-body">
          {views.map(({ id, label, icon: Icon, title }) => (
            <button key={id} type="button" className="sw-view" aria-pressed={view === id} title={title} onClick={() => changeView(id)}>
              <Icon aria-hidden className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
        <label className="flex h-8 min-w-[10rem] max-w-sm flex-1 items-center gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body focus-within:border-idpxyz-accent">
          <Search aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
          <input
            ref={searchRef}
            value={phrase}
            aria-label="筛选供应商和协议"
            placeholder="供应商、协议、编号或价格表"
            className="min-w-0 flex-1 text-ellipsis bg-transparent text-idpxyz-text outline-none"
            onChange={(e) => setPhrase(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                if (phrase) setPhrase('');
                else stageRef.current?.focus();
              } else if (e.key === 'ArrowDown' && !nothing) {
                e.preventDefault();
                const hit = coverage && firstFound(coverage);
                if (hit) setCell(hit);
                else if (coverage) setUnit(pool[0].supplierId);
                else if (timeScale) setSpot(timeRowSpot(lines[0]));
                else if (graph) setDot(graphStep(graph, null, 'ArrowDown'));
                else setCurrent(rows[0].key);
                (coverage && !hit ? poolRef : stageRef).current?.focus();
              }
            }}
          />
          <Key>/</Key>
        </label>
        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="ghost" size="icon" className="text-idpxyz-breadcrumb" aria-label="快捷键和拖动说明" title="快捷键和拖动说明（?）" onClick={() => setHelping(true)}>
            <CircleHelp aria-hidden className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" className="text-idpxyz-breadcrumb" aria-label="刷新" title="刷新" disabled={data.refreshing} onClick={data.refresh}>
            <RefreshCw aria-hidden className={'h-4 w-4' + (data.refreshing ? ' animate-spin' : '')} />
          </Button>
          {mayWrite ? (
            <Button
              variant="default"
              className={primaryActionClass}
              aria-haspopup="menu"
              disabled={!network}
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setMenu({ x: box.right - 208, y: box.bottom + 4, label: '新建', entries: newEntries });
              }}
            >
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              新建
            </Button>
          ) : null}
        </div>
      </div>

      {network && (tasks.length || data.draftsUnread || data.stale) ? (
        <div role="group" aria-label="要办的事" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-idpxyz-border px-6 py-2 type-body">
          <ListFilter aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb" />
          {tasks.map((t) => (
            <button
              key={t.task}
              type="button"
              aria-pressed={task === t.task}
              className={
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 leading-5 text-idpxyz-text ' +
                (task === t.task ? 'border-idpxyz-accent bg-idpxyz-activeItem font-medium' : 'border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)] hover:border-idpxyz-accent')
              }
              onClick={() => setTask(task === t.task ? '' : t.task)}
            >
              {t.text}
              {task === t.task ? <X aria-hidden className="h-3 w-3" /> : null}
            </button>
          ))}
          {data.stale ? (
            <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
              <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
              没能刷新，显示的是上一次读到的内容
            </span>
          ) : null}
          {data.draftsUnread ? (
            <span className="inline-flex items-center gap-1.5 text-idpxyz-text">
              <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
              没能读到审批中的协议，这里只列已发布的
            </span>
          ) : null}
        </div>
      ) : null}

      <div ref={split.containerRef} className="relative flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-col" style={{ width: sideOpen && !overlay ? ratio + '%' : '100%' }}>
          {network ? (
            <>
              {timeScale ? (
                <TimelineKey rows={lines} scale={timeScale} mayWrite={mayWrite} renewalIssueOf={issueOf}>
                  {endedToggle}
                </TimelineKey>
              ) : graph ? (
                <GraphKey graph={graph} mayWrite={mayWrite}>
                  {endedToggle}
                </GraphKey>
              ) : coverage ? null : (
                <TreeLevels dimensions={dimensions} onChange={changeLevels}>
                  <span className="ml-auto flex items-center gap-3">
                    {endedToggle}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="type-body text-idpxyz-breadcrumb"
                      title={unfolded ? '只留最外面一层（Shift + ←）' : '每一层都展开，直到价格表（Shift + →）'}
                      disabled={!rows.length}
                      onClick={unfolded ? foldAll : unfoldAll}
                    >
                      {unfolded ? <ChevronsDownUp aria-hidden className="h-3.5 w-3.5" /> : <ChevronsUpDown aria-hidden className="h-3.5 w-3.5" />}
                      {unfolded ? '全部收起' : '全部展开'}
                    </Button>
                  </span>
                </TreeLevels>
              )}
              {nothing ? (
                <NoResults
                  message={
                    phrase || task || company
                      ? timeScale
                        ? '没有符合条件的协议'
                        : '没有符合条件的供应商或协议'
                      : timeScale
                        ? network.agreements.length
                          ? '没有在用的协议'
                          : '还没有供应商协议。先建立合作关系，再起草协议'
                        : network.companies.some((c) => !c.closed)
                          ? '还没有供应商。先建立合作关系，再起草协议'
                          : '还没有在用的公司主体。先登记自己的公司，再为它找供应商'
                  }
                  search={phrase ? { value: phrase, onChange: setPhrase } : undefined}
                  onClear={phrase || task || company ? clearFilters : undefined}
                />
              ) : coverage ? (
                <SupplierCoverage
                  {...{ network, coverage, pool, mayWrite, cell, unit, drag, poolRef }}
                  filtered={!!phrase || !!task}
                  gridRef={stageRef}
                  selection={compose ? null : selection}
                  scroll={coverageScroll}
                  onSelect={pickInCoverage}
                  onMenu={(target, x, y, at) => {
                    if (at !== undefined) setCell(at);
                    openMenu(target, target.kind === 'supplier' ? company : '', x, y);
                  }}
                  onNewSupplier={newSupplier}
                />
              ) : timeScale ? (
                <SupplierTimeline
                  {...{ network, now, mayWrite }}
                  rows={lines}
                  scale={timeScale}
                  current={spot}
                  selected={compose ? null : selectionText(selection)}
                  gridRef={stageRef}
                  scroll={timeScroll}
                  renewalIssueOf={issueOf}
                  onSelect={pickInTime}
                  onMenu={(target, companyId, x, y) => {
                    setSpot(selectionText(target));
                    openMenu(target, companyId, x, y);
                  }}
                  onRenew={(a, until) => renew([a], until)}
                />
              ) : graph ? (
                <SupplierGraph
                  {...{ network, graph, mayWrite, drag }}
                  companyId={company}
                  current={dot}
                  selected={compose ? null : selectionText(selection)}
                  pending={pendingLink()}
                  graphRef={stageRef}
                  scroll={graphScroll}
                  onPick={pickInGraph}
                  onMenu={(node, x, y) => {
                    setDot(node.id);
                    const { selection: target, companyId } = graphSubject(node);
                    openMenu(target, companyId, x, y);
                  }}
                />
              ) : (
                <SupplierTree
                  {...{ network, rows, dimensions, scale, now, current, reveal, checked, mayWrite, drag }}
                  listed={{ count: listedKeys.length, state: selectedOnPage(checked, listedKeys) }}
                  treeRef={stageRef}
                  selected={compose ? null : selectionText(selection)}
                  scroll={treeScroll}
                  renewalIssueOf={issueOf}
                  onPick={pick}
                  onToggle={toggle}
                  onCheck={check}
                  onCheckAll={() => setChecked((previous) => toggleAllOnPage(previous, listedKeys))}
                  onMenu={(row, x, y) => {
                    setCurrent(row.key);
                    openMenu(rowSelection(row), row.companyId, x, y);
                  }}
                  onRenew={(a) => renew([a])}
                  onAction={act}
                  onCooperate={(id) => cooperate({ companyId: id })}
                />
              )}
              {chosen.length && view === 'tree' ? (
                <div role="toolbar" aria-label="已选协议" className="absolute inset-x-4 bottom-4 z-10 mx-auto flex w-fit flex-wrap items-center gap-2 rounded-lg border border-idpxyz-accent bg-idpxyz-bg py-1.5 pl-4 pr-2 type-body shadow-xl">
                  <span className="whitespace-nowrap font-medium text-idpxyz-textBright">已选 {chosen.length} 份</span>
                  {mayWrite ? (
                    <Button size="sm" variant="default" className={primaryActionClass} disabled={!renewable} title={renewable ? '按到期先后逐份续签' : issueOf(chosen[0])} onClick={() => renew(chosen)}>
                      {renewable === chosen.length || !renewable ? '一起续签' : `续签其中 ${renewable} 份`}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="outline" className="type-body text-idpxyz-breadcrumb" title="到期、续签、价格表与计费条件，一份协议一行" onClick={exportChosen}>
                    导出
                  </Button>
                  <Button size="sm" variant="outline" className="type-body text-idpxyz-breadcrumb" onClick={() => copy('协议编号', [...new Set(chosen.map((a) => a.record.objectId))].join('、'))}>
                    复制编号
                  </Button>
                  <Button size="icon" variant="ghost" className="text-idpxyz-breadcrumb" aria-label="取消选择" title="取消选择" onClick={() => setChecked(new Set())}>
                    <X aria-hidden className="h-4 w-4" />
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <StateSlot state={data.blocked && blockedState.kind !== 'ready' ? blockedState : { kind: 'loading', shape: 'table' }} />
          )}
        </div>
        {network && sideOpen ? (
          <>
            {overlay ? null : <div className="resize-handle-h" role="separator" aria-orientation="vertical" onMouseDown={split.handleMouseDown} />}
            <aside
              data-pane="detail"
              aria-label={compose ? '合作关系' : '详情'}
              className={'flex min-h-0 min-w-0 flex-col bg-idpxyz-bg ' + (overlay ? 'absolute inset-y-0 right-0 z-20 w-[min(30rem,100%)] border-l border-idpxyz-border shadow-xl' : 'flex-1')}
            >
              {compose ? (
                <ComposeSide
                  key={compose.kind === 'confirm' ? `confirm:${compose.relationship.relationshipId}:${compose.relationship.revision}` : 'new:' + compose.from}
                  {...{ compose, network, data }}
                  onDirty={setComposeDirty}
                  onCancel={() => leaveCompose(() => {})}
                  onSaved={onCooperationSaved}
                />
              ) : (
                <SupplierWorkspaceSide
                  key={selectedText}
                  selection={selection!}
                  {...{ data, network, mayWrite }}
                  onSelect={select}
                  onClose={() => select(null)}
                  onAction={act}
                  onCooperate={cooperate}
                  onDraft={draft}
                  onNewSupplier={newSupplier}
                  brought={brought?.segment === selection?.id ? brought?.supplierId : undefined}
                  onStart={start}
                  onOpenAgreement={openObject}
                />
              )}
            </aside>
          </>
        ) : null}
      </div>

      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      {ghost
        ? createPortal(
            <div ref={drag.ghostRef} className="sw-ghost" data-tone={verdict?.tone} role="status">
              <div className="truncate type-value font-medium text-idpxyz-textBright">{ghost.label}</div>
              <div className="type-body text-idpxyz-breadcrumb">{verdict?.text ?? ghostHint}</div>
            </div>,
            document.body,
          )
        : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键和拖动">
          <SupplierWorkspaceHelp view={view} mayWrite={mayWrite} />
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={leaving !== null}
        tone="warning"
        title={leaving?.title ?? ''}
        message={leaving?.message ?? ''}
        confirmLabel={leaving?.confirm}
        cancelLabel="继续填写"
        onConfirm={() => {
          setLeaving(null);
          leaving?.go();
        }}
        onCancel={() => setLeaving(null)}
      />
    </div>
  );
}

function ComposeSide({
  compose,
  network,
  data,
  onDirty,
  onCancel,
  onSaved,
}: {
  compose: Compose;
  network: SupplyNetwork;
  data: ReturnType<typeof useSupplierNetwork>;
  onDirty: (dirty: boolean) => void;
  onCancel: () => void;
  onSaved: (sent: PartyRelationshipDraft | null) => void;
}) {
  const scroll = useTabScroll('supplier-workspace.side.compose', true);
  const [preset] = useState(() => {
    if (compose.kind !== 'cooperate') return undefined;
    // 这家供应商在别的主体那里是什么角色，多半在这里也是；没有先例就按这一页的主语「供应商」先勾上，
    // 合作公司那一格要有角色才显示，空着会看不出主体已经带进来了。
    const known = compose.supplierId ? [...network.cooperations.values()].find((c) => c.supplierId === compose.supplierId && c.relationship)?.relationship?.role : undefined;
    return {
      unit: compose.supplierId ? network.units.get(compose.supplierId)?.party : undefined,
      company: compose.companyId ? companyById(network, compose.companyId)?.partyId : undefined,
      role: known ?? 'SUPPLIER',
    };
  });
  const confirming = compose.kind === 'confirm' ? compose.relationship : null;
  const supplierShort = compose.kind === 'cooperate' && compose.supplierId ? unitName(network, compose.supplierId) : '';
  const companyShort = compose.kind === 'cooperate' && compose.companyId ? (companyById(network, compose.companyId)?.short ?? '') : '';
  // 没选往来单位之前表单不显示合作公司，这里先把已知的那一方说出来，免得人以为没带上。
  const intro = supplierShort && companyShort ? `${supplierShort} 与 ${companyShort}` + (compose.service ? `，登记后接着起草${serviceName(compose.service)}协议` : '') : companyShort ? `给 ${companyShort} 找一家供应商，先选往来单位` : supplierShort ? `给 ${supplierShort} 选合作的签约主体` : '登记后就可以为这家供应商起草协议';
  const toward = confirming ? network.companies.find((c) => c.partyId === confirming.counterpartyId)?.short : undefined;
  return (
    <>
      <div className="flex shrink-0 items-start gap-2 border-b border-idpxyz-border px-5 py-3">
        <Handshake aria-hidden className="mt-1 h-4 w-4 shrink-0 text-idpxyz-accent" />
        <div className="min-w-0 flex-1">
          <h2 className="type-title font-semibold text-idpxyz-textBright">{confirming ? '确认合作关系' : '建立合作关系'}</h2>
          <p className="type-body text-idpxyz-breadcrumb">
            {confirming ? `${unitName(network, confirming.holderId)} 与 ${toward ?? confirming.counterpartyId}。确认后就可以起草协议` : intro}
          </p>
        </div>
        <Button size="icon" variant="ghost" className="text-idpxyz-breadcrumb" aria-label="关闭" title="关闭（Esc）" onClick={onCancel}>
          <X aria-hidden className="h-4 w-4" />
        </Button>
      </div>
      <div {...scroll} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <PartyRelationshipRegistrationForm
          prefill={confirming ? partyRelationshipApprovalPrefill(confirming, currentDisplayTimeZone()) : undefined}
          preset={preset}
          knownRelationships={data.relations}
          parties={data.partyList}
          onRegistered={onSaved}
          onUnsavedChange={onDirty}
          onCancel={onCancel}
          introHidden
        />
      </div>
    </>
  );
}
