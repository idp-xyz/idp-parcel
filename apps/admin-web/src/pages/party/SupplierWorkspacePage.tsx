import './supplier-workspace.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Ban,
  CalendarCheck,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleHelp,
  Copy,
  CopyPlus,
  FilePlus2,
  FileText,
  Handshake,
  ListFilter,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  SquareArrowOutUpRight,
  UserPlus,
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
import { StateSlot } from '../../templates/state-slot';
import { useTabReturn } from '../../templates/tab-return-context';
import { useAddressKeyword } from '../../templates/use-address-keyword';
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
import { partyRelationshipApprovalPrefill, type PartyRelationshipDraft } from './party-relationship-form';
import { PartyRelationshipRegistrationForm } from './PartyRelationshipRegistrationForm';
import { SupplyMenu, Key, type SupplyMenuEntry, type SupplyMenuState } from './SupplyMenu';
import { sideExists, SupplierWorkspaceSide } from './SupplierWorkspaceSide';
import { SupplierTree, TreeLevels } from './SupplierTree';
import {
  SUPPLIER_AGREEMENTS_ENTITY_PARAM,
  SUPPLIER_AGREEMENTS_NOT_BEFORE_PARAM,
  supplierAgreementDraftHash,
  withSupplierAgreementRenewals,
  withSupplierAgreementsReturn,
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
  supplyTaskList,
  unitName,
  type SupplyAction,
  type SupplyAgreement,
  type SupplyNetwork,
  type SupplyTask,
} from './supplier-network';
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
  type TreeSelection,
} from './supplier-tree';
import { hasUnsavedDraft, publicationGroup } from './unsaved-guard';
import { useSupplierNetwork } from './use-supplier-network';
import { useSupplyDrag } from './use-supply-drag';
import { hashWithQueryValue } from '../../templates/address-query';

const info = moduleInfoById['supplier-workspace'];
const sideMinWidth = 400;
/** 左栏窄过这个数，右栏就盖在上面，不再并排。 */
const sideBySideMin = 900;
const maxCompanyTabs = 5;

type Compose =
  | { kind: 'cooperate'; supplierId?: string; companyId?: string; from: number }
  | { kind: 'confirm'; relationship: PartyRelationshipRecord };

/** 焦点此刻在哪：打字、弹层里各收各的键；其余才归本页。 */
function keysTaken(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"],[role="combobox"],[role="tablist"]')) return true;
  if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox';
}

export function SupplierWorkspacePage() {
  const data = useSupplierNetwork();
  const { network, now } = data;
  const mayWrite = useMayWriteRegistry();
  const { addToast } = useToast();
  const copy = useCopyToClipboard();
  const tabReturn = useTabReturn();
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;

  // ── 视图 ──
  const [phrase, setPhraseText] = useAddressKeyword('private');
  const [companyId, setCompany] = useTabViewState('supplier-workspace.company', '');
  const [taskText, setTaskText] = useTabViewState('supplier-workspace.task', '');
  const [ended, setEnded] = useTabViewState('supplier-workspace.ended', false);
  const [levels, setLevels] = useTabViewState('supplier-workspace.levels', '');
  const [selectedText, setSelectedText] = useTabViewState<string | null>('SupplierWorkspace.selectedKey', null);
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('supplier-workspace.closed', () => new Set(), false);
  const [opened, setOpened] = useTabViewState<ReadonlySet<string>>('supplier-workspace.opened', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('supplier-workspace.current', null, false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const task: SupplyTask | '' = isSupplyTask(taskText) ? taskText : '';
  const dimensions = useMemo(() => treeDimensionsOf(levels), [levels]);
  const company = network && !companyById(network, companyId) ? '' : companyId;
  const filter = useMemo((): TreeFilter => ({ companyId: company, task, phrase, ended }), [company, task, phrase, ended]);
  const rows = useMemo(() => (network ? treeRowsOf(network, filter, dimensions, closed, opened) : []), [network, filter, dimensions, closed, opened]);
  const visible = useMemo(() => (network ? visibleAgreements(network, filter) : []), [network, filter]);
  const scale = useMemo(() => lifeScaleOf(visible, now), [visible, now]);
  const tasks = useMemo(() => (network ? supplyTaskList(network, company) : []), [network, company]);
  const endedCount = network?.agreements.filter((a) => a.ended && (!company || a.companyId === company)).length ?? 0;
  const pendingIds = useMemo(() => new Set(data.drafts.map((d) => d.objectId)), [data.drafts]);
  const issueOf = useCallback((a: SupplyAgreement) => (a.draft ? '还在审批' : !a.record.contentRegistered ? '这份协议没有登记条款，续不了' : renewalIssue(a.record, data.agreements, pendingIds, now)), [data.agreements, pendingIds, now]);

  // 收起过的分组会把找到的行藏起来：开始筛的那一下全部展开，之后人自己再收。
  const setPhrase = (next: string) => {
    if (!phrase && next) setClosed(new Set());
    setPhraseText(next);
  };
  const setTask = (next: SupplyTask | '') => {
    if (next) setClosed(new Set());
    setTaskText(next);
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
  };

  // ── 右栏 ──
  const [compose, setCompose] = useState<Compose | null>(null);
  const [composeDirty, setComposeDirty] = useState(false);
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
  const select = (next: TreeSelection | null) => leaveCompose(() => setSelectedText(selectionText(next)));

  /** 去供应商协议页办，办完回这里；那边原来没开着标签的，办完连标签一起关掉。 */
  const openForm = (hash: string, onLeave?: () => void) => {
    const go = () => {
      onLeave?.();
      window.location.hash = withSupplierAgreementsReturn(hash, { tab: 'supplier-workspace', temporary: !tabReturn.isOpen('supplier-agreements') });
    };
    if (hasUnsavedDraft(publicationGroup('SUPPLIER_AGREEMENT')))
      setLeaving({ title: '另开一份协议？', message: '「供应商协议」里还有一份没提交的内容。草稿留在本浏览器标签页，下次从原来的入口打开可以接着填。', confirm: '另开一份', go });
    else go();
  };
  const openObject = (hash: string) => {
    window.location.hash = withSupplierAgreementsReturn(hash, { tab: 'supplier-workspace', temporary: false });
  };
  const start = (action: 'copy' | 'renew' | 'amend', a: SupplyAgreement) => (action === 'renew' ? renew([a]) : openForm(agreementStartHash(action, a.record)));

  // 每次打开都当一张新表单：同一对双方取消了再拖一次，不该带着上一回的输入。
  const composed = useRef(0);
  const cooperate = (parties: { supplierId?: string; companyId?: string }) => {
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
      setCompose({ kind: 'cooperate', supplierId, companyId, from: composed.current });
    });
  };
  const withNotBefore = (hash: string, supplierId?: string, companyId?: string) =>
    hashWithQueryValue(hash, SUPPLIER_AGREEMENTS_NOT_BEFORE_PARAM, network && supplierId && companyId ? recentCooperationStart(network, supplierId, companyId, now) : '');
  const draft = (parties: { supplierId?: string; companyId?: string }) => {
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
    openForm(withNotBefore(supplierAgreementDraftHash({ supplierId, companyId: chosen }), supplierId, chosen));
  };
  const act = (action: SupplyAction) => {
    if (!network) return;
    if (action.kind === 'cooperate') cooperate(action);
    else if (action.kind === 'draft') draft(action);
    else if (action.kind === 'confirm') {
      const { relationship } = cooperationBetween(network, action.supplierId, action.companyId);
      if (relationship) leaveCompose(() => setCompose({ kind: 'confirm', relationship }));
    } else {
      const a = network.agreements.find((x) => x.key === action.key);
      if (a) openForm(withNotBefore(hashWithQueryValue(agreementStartHash('copy', a.record), SUPPLIER_AGREEMENTS_ENTITY_PARAM, action.companyId), a.supplierId, action.companyId));
    }
  };
  const renew = (list: readonly SupplyAgreement[]) => {
    const due = list.filter((a) => !issueOf(a)).sort((a, b) => Date.parse(a.endsAt ?? '') - Date.parse(b.endsAt ?? ''));
    if (!due.length) {
      addToast({ type: 'info', title: '不能续签', message: list.length ? issueOf(list[0]) : '先选中一份协议' });
      return;
    }
    openForm(
      withSupplierAgreementRenewals(agreementStartHash('renew', due[0].record), due.map((a) => a.record)),
      () => setChecked(new Set()),
    );
  };
  const onCooperationSaved = (sent: PartyRelationshipDraft | null) => {
    addToast({ type: 'success', title: '合作关系已登记' });
    const supplierId = compose?.kind === 'confirm' ? compose.relationship.holderId : (compose?.supplierId ?? sent?.holder);
    setCompose(null);
    setComposeDirty(false);
    if (supplierId) setSelectedText('supplier:' + supplierId);
    data.refresh();
  };

  // ── 树 ──
  const listScroll = useTabScroll('supplier-workspace.tree', network !== null);
  const treeRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const drag = useSupplyDrag({ network, scrollRef: listScroll.ref, onAction: act, onRefuse: (text) => addToast({ type: 'info', title: '放不到这里', message: text }) });
  const toggle = (row: TreeRow) => {
    const flip = (previous: ReadonlySet<string>) => {
      const next = new Set(previous);
      if (!next.delete(row.key)) next.add(row.key);
      return next;
    };
    setCurrent(row.key);
    if (row.kind === 'group') setClosed(flip);
    else setOpened(flip);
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
    setCurrent(outermostKey(rows, current));
    setReveal((n) => n + 1);
  };
  const pick = (row: TreeRow) => {
    setCurrent(row.key);
    const next = rowSelection(row);
    if (next) select(next);
  };
  const check = (key: string) =>
    setChecked((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const chosen = network?.agreements.filter((a) => checked.has(a.key)) ?? [];
  const renewable = chosen.filter((a) => !issueOf(a)).length;

  // ── 菜单 ──
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const openMenu = (row: TreeRow, x: number, y: number) => {
    if (!network) return;
    setCurrent(row.key);
    const entries = menuEntries(row, network);
    if (entries.length) setMenu({ x, y, label: '可以做的事', entries });
  };
  const menuEntries = (row: TreeRow, net: SupplyNetwork): SupplyMenuEntry[] => {
    const goto = (hash: string) => () => {
      window.location.hash = hash;
    };
    if (row.kind === 'agreement') {
      const a = row.agreement;
      const { objectId } = a.record;
      const rest: SupplyMenuEntry[] = [
        { icon: Copy, label: '复制协议编号', run: () => copy('协议编号', objectId) },
        {
          icon: SquareArrowOutUpRight,
          label: a.draft ? '查看审批稿' : '打开完整协议',
          run: () => openObject(agreementDetailHash(a.record, 'summary', a.draft ? 'supplier-agreements' : undefined)),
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
    if (row.kind === 'plan') {
      const planId = row.plan.split('@')[0];
      return [
        { icon: Copy, label: '复制价格表编号', run: () => copy('价格表编号', planId) },
        { icon: SquareArrowOutUpRight, label: '打开价格表', run: goto(quotedPriceCardHash(planId, true)) },
      ];
    }
    if (row.kind !== 'group' || !row.id) return [];
    if (row.dimension === 'supplier') {
      const open = net.companies.filter((c) => mayCooperate(net, row.id, c));
      const waiting = row.companyId && cooperationBetween(net, row.id, row.companyId).state === 'CANDIDATE';
      return [
        ...(mayWrite
          ? [
              ...(waiting ? [{ icon: Handshake, label: '确认合作关系', run: () => act({ kind: 'confirm', supplierId: row.id, companyId: row.companyId }) }] : []),
              { icon: FilePlus2, label: '起草协议', hint: 'N', issue: draftIssue(net, { supplierId: row.id }) || undefined, run: () => draft({ supplierId: row.id, companyId: row.companyId || undefined }) },
              ...(open.length ? open.slice(0, 5).map((c, i) => ({ icon: Handshake, label: `与 ${c.short} 建立合作`, hint: i ? undefined : 'C', run: () => cooperate({ supplierId: row.id, companyId: c.entityId }) })) : []),
              'separator' as const,
            ]
          : []),
        { icon: Copy, label: '复制单位编号', run: () => copy('单位编号', row.id) },
        { icon: SquareArrowOutUpRight, label: '打开单位资料', run: goto(businessPartyObjectHash(row.id)) },
      ];
    }
    if (row.dimension !== 'company') return [];
    return [
      ...(mayWrite
        ? [
            { icon: FilePlus2, label: '起草协议', hint: 'N', issue: draftIssue(net, { companyId: row.id }) || undefined, run: () => draft({ companyId: row.id }) },
            { icon: Handshake, label: '建立合作关系', hint: 'C', issue: cooperateIssue(net, { companyId: row.id }) || undefined, run: () => cooperate({ companyId: row.id }) },
            'separator' as const,
          ]
        : []),
      { icon: Copy, label: '复制主体编号', run: () => copy('主体编号', row.id) },
      { icon: SquareArrowOutUpRight, label: '打开主体资料', run: goto(legalEntityHash(row.id)) },
    ];
  };
  const newEntries: SupplyMenuEntry[] = [
    { icon: FilePlus2, label: '起草供应商协议', hint: 'N', run: () => draft({}) },
    { icon: Handshake, label: '建立合作关系', hint: 'C', run: () => cooperate({}) },
    {
      icon: UserPlus,
      label: '新增供应商',
      run: () => {
        window.location.hash = registerViewHash('#/business-parties', 'business-party');
      },
    },
  ];

  // ── 键盘 ──
  // 单字母键对的是光标所在的那一行；没有光标时按右栏里打开的那一样。
  const subject = () => {
    const row = rows.find((r) => r.key === current);
    return row ? { selection: rowSelection(row), companyId: row.companyId } : { selection, companyId: '' };
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || leaving) return;
    if (keysTaken(event.target)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const onControl = !!target?.closest('button,a,input');
    const inTree = !!target && (target === document.body || !!treeRef.current?.contains(target));
    const done = (run: () => void) => {
      event.preventDefault();
      run();
    };
    if (event.key === '/') return done(() => searchRef.current?.focus());
    if (event.key === '?') return done(() => setHelping(true));
    if (event.key === 'Escape') {
      if (compose) return done(() => leaveCompose(() => treeRef.current?.focus({ preventScroll: true })));
      if (selection)
        return done(() => {
          setSelectedText(null);
          treeRef.current?.focus({ preventScroll: true });
        });
      if (checked.size) return done(() => setChecked(new Set()));
      return;
    }
    const letter = event.key.toLowerCase();
    if (mayWrite && !event.repeat && ['r', 'n', 'c'].includes(letter)) {
      const s = subject();
      const parties = s.selection?.kind === 'supplier' ? { supplierId: s.selection.id, companyId: s.companyId || undefined } : s.selection?.kind === 'company' ? { companyId: s.selection.id } : {};
      if (letter === 'n') return done(() => draft(parties));
      if (letter === 'c') return done(() => cooperate('supplierId' in parties ? { supplierId: parties.supplierId } : parties));
      return done(() => renew(chosen.length ? chosen : (network?.agreements.filter((a) => s.selection?.kind === 'agreement' && a.key === s.selection.id) ?? [])));
    }
    if (!inTree || (onControl && (event.key === ' ' || event.key === 'Enter'))) return;
    if (event.shiftKey && event.key === 'ArrowRight') return done(unfoldAll);
    if (event.shiftKey && event.key === 'ArrowLeft') return done(foldAll);
    const row = rows.find((r) => r.key === current);
    if (event.key === 'Enter') {
      if (!row) return;
      return done(() => (rowSelection(row) ? pick(row) : row.kind === 'vacancy' || row.kind === 'bare' ? openRowTask(row) : toggle(row)));
    }
    if (event.key === ' ') {
      if (row?.kind === 'agreement' && mayWrite && !row.agreement.draft) done(() => check(row.agreement.key));
      else if (row) event.preventDefault();
      return;
    }
    const page = Math.max(1, Math.floor((listScroll.ref.current?.clientHeight ?? 440) / 44) - 2);
    const step = treeStep(rows, current, event.key, page);
    if (!step) return;
    done(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      treeRef.current?.focus({ preventScroll: true });
      // 右栏开着时跟着光标换，一路往下看不必每行再按一次回车；正填着表单时不动它。
      const next = rows.find((r) => r.key === step.focus);
      const shown = next && rowSelection(next);
      if (selection && !compose && shown) setSelectedText(selectionText(shown));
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
  const tabs = network && network.companies.length > 1 && network.companies.length <= maxCompanyTabs ? network.companies : [];
  const ghost = drag.view;
  const verdict = ghost?.over ? drag.verdicts.get(ghost.over) : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-6 py-3">
        <h1 className="type-title font-semibold text-idpxyz-textBright">{info.title}</h1>
        {tabs.length ? (
          <div role="group" aria-label="签约主体" className="flex flex-wrap gap-0.5 rounded-md border border-idpxyz-border p-0.5 type-body">
            <button type="button" className="sw-company" aria-pressed={!company} onClick={() => setCompany('')}>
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
                data-drop={ghost ? (drag.verdicts.get(c.entityId) ? drag.verdicts.get(c.entityId)!.tone + (ghost.over === c.entityId ? ' over' : '') : undefined) : undefined}
                onClick={() => setCompany(c.entityId)}
              >
                {c.short}
              </button>
            ))}
          </div>
        ) : network && network.companies.length > maxCompanyTabs ? (
          <select aria-label="签约主体" className="h-8 max-w-56 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body" value={company} onChange={(e) => setCompany(e.target.value)}>
            <option value="">全部主体</option>
            {network.companies.map((c) => (
              <option key={c.entityId} value={c.entityId}>
                {c.short}
              </option>
            ))}
          </select>
        ) : null}
        <label className="flex h-8 min-w-[12rem] max-w-sm flex-1 items-center gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body focus-within:border-idpxyz-accent">
          <Search aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
          <input
            ref={searchRef}
            value={phrase}
            aria-label="筛选供应商和协议"
            placeholder="供应商、协议、编号或价格表"
            className="min-w-0 flex-1 bg-transparent text-idpxyz-text outline-none"
            onChange={(e) => setPhrase(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                if (phrase) setPhrase('');
                else treeRef.current?.focus();
              } else if (e.key === 'ArrowDown' && rows.length) {
                e.preventDefault();
                setCurrent(rows[0].key);
                treeRef.current?.focus();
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
              <TreeLevels dimensions={dimensions} onChange={changeLevels}>
                <span className="ml-auto flex items-center gap-1">
                  {endedCount ? (
                    <label className="mr-2 inline-flex items-center gap-1.5 text-idpxyz-breadcrumb">
                      <input type="checkbox" className="h-3.5 w-3.5" checked={ended} onChange={(e) => setEnded(e.target.checked)} />
                      显示已结束的 {endedCount} 份
                    </label>
                  ) : null}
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
              {rows.length ? (
                <SupplierTree
                  {...{ network, rows, dimensions, scale, now, current, reveal, checked, mayWrite, drag, treeRef }}
                  selected={compose ? null : selectionText(selection)}
                  scroll={listScroll}
                  renewalIssueOf={issueOf}
                  onPick={pick}
                  onToggle={toggle}
                  onCheck={check}
                  onMenu={openMenu}
                  onRenew={(a) => renew([a])}
                  onAction={act}
                  onCooperate={(id) => cooperate({ companyId: id })}
                />
              ) : (
                <NoResults
                  message={phrase || task || company ? '没有符合条件的供应商或协议' : network.companies.some((c) => !c.closed) ? '还没有供应商。先建立合作关系，再起草协议' : '还没有在用的公司主体。先登记自己的公司，再为它找供应商'}
                  search={phrase ? { value: phrase, onChange: setPhrase } : undefined}
                  onClear={phrase || task || company ? clearFilters : undefined}
                />
              )}
              {chosen.length ? (
                <div role="toolbar" aria-label="已选协议" className="absolute bottom-4 left-1/2 z-10 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-idpxyz-accent bg-idpxyz-bg py-1.5 pl-4 pr-2 type-body shadow-xl">
                  <span className="whitespace-nowrap font-medium text-idpxyz-textBright">已选 {chosen.length} 份</span>
                  <Button size="sm" variant="default" className={primaryActionClass} disabled={!renewable} title={renewable ? '按到期先后逐份续签' : issueOf(chosen[0])} onClick={() => renew(chosen)}>
                    {renewable === chosen.length || !renewable ? '一起续签' : `续签其中 ${renewable} 份`}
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
              <div className="type-body text-idpxyz-breadcrumb">{verdict?.text ?? (ghost.over ? '原来就在这一家' : '放到另一家签约主体上')}</div>
            </div>,
            document.body,
          )
        : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键和拖动">
          <Help mayWrite={mayWrite} />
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
  const intro = supplierShort && companyShort ? `${supplierShort} 与 ${companyShort}` : companyShort ? `给 ${companyShort} 找一家供应商，先选往来单位` : supplierShort ? `给 ${supplierShort} 选合作的签约主体` : '登记后就可以为这家供应商起草协议';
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

function Help({ mayWrite }: { mayWrite: boolean }) {
  const table = (title: string, lines: [string, string][]) => (
    <section>
      <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">{title}</h3>
      <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
        {lines.map(([what, key]) => (
          <div key={what} className="flex items-center justify-between gap-3 border-b border-idpxyz-border py-1.5 type-body">
            <dt className="text-idpxyz-text">{what}</dt>
            <dd>
              <Key>{key}</Key>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
  return (
    <div className="space-y-5">
      <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
        <FileText aria-hidden className="h-4 w-4 text-idpxyz-accent" />
        快捷键和拖动
      </h2>
      {table('在层级里', [
        ['上下移动', '↑ ↓'],
        ['展开、收起', '→ ←'],
        ['打开详情', 'Enter'],
        ['全部展开', 'Shift + →'],
        ['全部收起', 'Shift + ←'],
        ['筛选', '/'],
        ['关闭右栏，取消拖动', 'Esc'],
        ...(mayWrite ? ([['勾选协议', '空格']] as [string, string][]) : []),
      ])}
      {mayWrite
        ? table('对光标所在的一行', [
            ['续签协议', 'R'],
            ['起草协议', 'N'],
            ['建立合作', 'C'],
            ['更多操作', '右键'],
          ])
        : null}
      {mayWrite ? (
        <section>
          <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">拖动</h3>
          <ul className="space-y-1.5 type-body text-idpxyz-text">
            <li>供应商放到另一家签约主体：还没合作的建立合作，已经合作的起草协议</li>
            <li>协议放到另一家签约主体：照它的条款起草一份</li>
            <li>签约主体放到另一家签约主体：建立内部合作</li>
            <li>层级标签左右拖：换分组次序</li>
          </ul>
          <p className="mt-2 type-body text-idpxyz-breadcrumb">松手只打开填好双方的表单，提交前不会改动任何资料。</p>
        </section>
      ) : null}
    </div>
  );
}
