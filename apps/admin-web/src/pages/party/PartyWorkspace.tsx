import './supplier-workspace.css';
import './party-workspace.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, BookUser, Building2, ChevronsDownUp, ChevronsUpDown, CircleHelp, CircleOff, Copy, Eye, FileText, Handshake, History, ListFilter, ListTree, Pencil, Plus, Search, SquareArrowOutUpRight, Table2, Truck, UserPlus, WalletCards, X } from 'lucide-react';
import { Button, ConfirmDialog, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useSplitResize, useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState } from '../catalogue-view';
import {
  businessPartiesViewOf,
  businessPartyObjectHash,
  businessPartyObjectTabId,
  deliveryAuthorizationPresetOf,
  deliveryRecordsIn,
  isRegisterPageBook,
  listAfterRegistrationHash,
  newDeliveryAccount,
  profileEditHash,
  registerViewHash,
  relationshipAmendTargetOf,
  relationshipsOfPartyIn,
  withoutDeliveryAuthorizationPreset,
  withoutRelationshipAmendTarget,
  withoutRelationshipsOfParty,
  type RegisterPageBook,
} from './business-parties-address';
import { BusinessPartyRegisterPage } from './BusinessPartyRegisterPage';
import { PartyRefreshButton } from './PartyRefreshButton';
import { markEditFromRoster } from './business-party-edit-origin';
import { filterSelectClass } from './detail-primitives';
import { emptyDirectoryFilters, type DirectoryFilters } from './party-directory';
import { partyRelationshipAmendable, type PartyRelationshipDraft } from './party-relationship-form';
import { SupplyMenu, Key, type SupplyMenuEntry, type SupplyMenuState } from './SupplyMenu';
import { hasUnsavedDraft, registrationGroup } from './unsaved-guard';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useTabReturn } from '../../templates';
import { downloadTextFile } from '../../templates/download-text-file';
import { rowsToCsv, selectedOnPage, toggleAllOnPage, toggleSelected } from '../../templates/list-selection';
import { StateSlot } from '../../templates/state-slot';
import { ColumnSettings } from '../../templates/table/ColumnSettings';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { listRatioCap } from '../../templates/workbench';
import { useTabScroll, useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { linkClass, outline, useCopy } from './party-workspace-parts';
import { useTreeColumns } from './party-tree-columns';
import { contactCells, ContactsKey, ContactsView, personAt } from './PartyContacts';
import { useParties } from './use-party-network';
import { FilterButton, FilterChips, type View as Conditions } from './PartyFilters';
import { AccountSheet, RelationSheet, type Compose } from './PartyWorkspaceForms';
import { MatrixView } from './PartyMatrix';
import {
  buysFromUs,
  companyOf,
  confirmable,
  cooperateIssue,
  defaultSort,
  deliveringRole,
  dimensionsOf,
  dimensionsText,
  groupKeys,
  gridStep,
  isTask,
  leadOf,
  liveOf,
  matrixOf,
  missingOf,
  narrowed,
  noFilter,
  lacksAccount,
  openAccountsOf,
  relationsOf,
  roleName,
  rolesOf,
  shownOf,
  stepsOf,
  taskWhy,
  tasksOf,
  treeRows,
  treeStep,
  unendedOf,
  unitOf,
  waits,
  type Dimension,
  type Filter,
  type Link,
  type Parties,
  type Purpose,
  type Relation,
  type Row,
  type Sort,
  type Task,
  type Unit,
} from './party-network';
import { BookContext, OuterContext, type Asked, type Outer } from './party-workspace-context';
import { Side, selectionOf, type Selection } from './PartyWorkspaceSide';
import { goElsewhere, isAway, seeAgreements, seeCompany } from './party-next-steps';
import { csvOf, Levels, Tree } from './PartyTree';
import { usePartyDrag } from './use-party-drag';

type View = 'tree' | 'matrix' | 'contacts';
const info = moduleInfoById['business-parties'];
const tabId = 'business-parties';
const views: { id: View; label: string; icon: typeof ListTree; title: string }[] = [
  { id: 'tree', label: '层级', icon: ListTree, title: '我们哪家公司和谁合作，各是什么角色，还差哪一步（1）' },
  { id: 'matrix', label: '合作矩阵', icon: Table2, title: '一行一家单位，一列一家我方公司，空着的格子点一下就能建立合作（2）' },
  { id: 'contacts', label: '通讯录', icon: BookUser, title: '按商务、运营、财务、法务找人，点一下就复制（3）' },
];
const sideMin = 400;
const formMin = 480;
const sideBySideMin = 900;
const maxCompanyTabs = 5;
const maxTasks = 5;

function keysTaken(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"],[role="combobox"],[role="tablist"]')) return true;
  if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox';
}

const registerPageOf = (hash: string): RegisterPageBook | null => {
  const at = businessPartiesViewOf(hash);
  return at.kind === 'register' && isRegisterPageBook(at.register) ? at.register : null;
};

/**
 * 往来单位的工作台：客户、供应商、承运商代理等和我们有业务往来的单位，一页三个视图。层级按我方公司、角色、单位分层，合作矩阵
 * 一行一家单位、一列一家我方公司，通讯录跨单位找联系人。筛选、右栏与表单三个视图共用；各册整本读在手里（use-party-network.ts），
 * 筛选、分层与「还差哪一步」都在这里算（party-network.ts）。
 *
 * 身份册与关系册在这里合着看、分开写：一家单位担任几个角色、和几家公司合作是几段关系，各有各的状态与有效期，不并成一条。
 */
export function PartyWorkspace() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const ownHash = useOwnHash();
  const { addToast } = useToast();
  const copy = useCopy();
  const back = useTabReturn();
  const data = useParties();
  const { book } = data;
  // 名录答了「没有授予」时也不摆写入口：自查口被挡住的人写授予是「不知道」，光看它收不起来。
  const mayWrite = useMayWriteRegistry() && data.partyList?.kind !== 'notGranted';
  /** 新增单位、停用占整页，盖在上面；这一层藏着不卸，回来还是原样。 */
  const [registerPage, setRegisterPage] = useState(() => registerPageOf(ownHash()));
  const covered = registerPage !== null && mayWrite;
  const pushedRegister = usePushedAddress();

  // ── 看什么 ──
  const [view, setViewOnly] = useTabViewState<View>('party-workspace.view', 'tree');
  const [companyId, setCompanyOnly] = useTabViewState('party-workspace.company', '');
  const [taskText, setTaskOnly] = useTabViewState('party-workspace.task', '');
  const [phrase, setPhraseText] = useAddressKeyword('private');
  const [type, setType] = useTabViewState('party-workspace.type', '');
  const [status, setStatus] = useTabViewState('party-workspace.status', '');
  const [service, setService] = useTabViewState('party-workspace.service', '');
  const [extra, setExtra] = useTabViewState<DirectoryFilters>('business-parties.filter', emptyDirectoryFilters);
  const [sort, setSort] = useTabViewState<Sort>('party-workspace.sort', defaultSort);
  const [ended, setEnded] = useTabViewState('party-workspace.ended', false);
  const [levels, setLevels] = useTabViewState('party-workspace.levels', '');
  const [purpose, setPurpose] = useTabViewState<Purpose | ''>('party-workspace.purpose', '');
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('party-workspace.closed', () => new Set(), false);
  const [checked, setChecked] = useTabViewState<ReadonlySet<string>>('party-workspace.checked', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('party-workspace.row', null, false);
  const [cell, setCell] = useTabViewState<string | null>('party-workspace.cell', null, false);
  const [spot, setSpot] = useTabViewState<string | null>('party-workspace.spot', null, false);
  const [selectedText, setSelectedText] = useTabViewState<string | null>('party-workspace.selected', null);
  const [focus, setFocus] = useTabViewState('party-workspace.focus', '');
  const [ask, setAsk] = useState<Asked | null>(null);
  const [compose, setCompose] = useState<{ what: Compose; key: number } | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [moreTasks, setMoreTasks] = useState(false);
  /** 刚存好的那一家：等列表重读完，把光标挪过去并滚进来。 */
  const [arrived, setArrived] = useState<{ unitId: string; companyId: string; before: unknown } | null>(null);
  const [asking, setAsking] = useState<(() => void) | null>(null);

  const task = isTask(taskText) ? taskText : '';
  const order = useMemo(() => dimensionsOf(levels), [levels]);
  const filter = useMemo<Filter>(() => ({ type, status, service, extra, companyId, task, phrase, ended, sort }), [type, status, service, extra, companyId, task, phrase, ended, sort]);
  const shown = useMemo(() => (book ? shownOf(book, filter) : { units: [], links: [] }), [book, filter]);
  const rows = useMemo(() => (book && view === 'tree' ? treeRows(book, shown, filter, order, closed) : []), [book, view, shown, filter, order, closed]);
  const matrix = useMemo(() => (book && view === 'matrix' ? matrixOf(book, filter) : { columns: [], groups: [] }), [book, view, filter]);
  const matrixIds = useMemo(() => matrix.groups.flatMap((g) => g.rows.map((r) => r.cells.map((c) => c.id))), [matrix]);
  const units = useMemo(() => shown.units.map((s) => s.unit), [shown]);
  const people = useMemo(() => units.filter((u) => !u.ours && !u.nameless), [units]);
  const contactIds = useMemo(() => (view === 'contacts' ? contactCells(people, purpose) : []), [view, people, purpose]);
  const tasks = useMemo(() => (book ? tasksOf(book, companyId) : []), [book, companyId]);
  const endedCount = useMemo(() => (book ? [...book.relations.values()].flat().filter((r) => r.stage === 'ENDED' && (!companyId || r.companyId === companyId)).length + (companyId ? 0 : book.links.filter((l) => l.stage === 'ENDED').length) : 0), [book, companyId]);
  const nobody = !!book && !book.units.some((u) => !u.ours);
  const nothing = view === 'tree' ? !rows.length : view === 'matrix' ? !matrix.groups.length : !people.length;
  const listedIds = useMemo(() => units.filter((u) => !u.nameless).map((u) => u.id), [units]);
  // 筛着的那件事办完了，就别再对着一张空表。
  useEffect(() => {
    if (book && task && !tasks.some((t) => t.task === task)) setTaskOnly('');
  }, [book, task, tasks]);
  useEffect(() => {
    if (book && companyId && !companyOf(book, companyId)) setCompanyOnly('');
  }, [book, companyId]);

  const relation: Relation | undefined = useMemo(() => {
    const picked = selectionOf(selectedText);
    return picked?.kind === 'relation' && book ? [...book.relations.values()].flat().find((r) => r.id === picked.id) : undefined;
  }, [book, selectedText]);
  useEffect(() => {
    if (!arrived || !book || arrived.before === book) return;
    setArrived(null);
    const own = rows.filter((r) => r.kind === 'unit' && r.unit.id === arrived.unitId);
    setCurrent((own.find((r) => r.companyId === arrived.companyId) ?? own[0])?.key ?? null);
    setCell(matrixIds.flat().find((id) => id.startsWith(arrived.unitId + '|') && id.endsWith(arrived.companyId)) ?? null);
    setSpot(contactIds.flat().find((id) => id.startsWith(arrived.unitId + '|')) ?? null);
  }, [arrived, book, rows, matrixIds, contactIds]);

  const conditions: Conditions = { type, status, service, extra, sort };
  const applyConditions = (next: Conditions) => {
    setType(next.type);
    setStatus(next.status);
    setService(next.service);
    setExtra(next.extra);
    setSort(next.sort);
    setClosed(new Set());
  };
  const clear = () => {
    setPhraseText('');
    setTaskOnly('');
    setCompanyOnly('');
    applyConditions({ ...noFilter, sort });
  };
  const setPhrase = (next: string) => {
    if (!phrase && next) setClosed(new Set());
    setPhraseText(next);
  };
  const setTask = (next: Task | '') => {
    if (next) setClosed(new Set());
    setTaskOnly(next);
  };

  // ── 没保存先问 ──
  const dirty = useRef(false);
  const onDirty = useCallback((next: boolean) => {
    dirty.current = next;
  }, []);
  /** 右栏「关联」签里就地开着的客户账户表单，填了一半也算。 */
  const halfway = () => dirty.current || (!compose && !!selectedText?.startsWith('unit:') && hasUnsavedDraft(registrationGroup('customer-account')));
  const leave = (go: () => void) => {
    const done = () => {
      setCompose(null);
      dirty.current = false;
      go();
    };
    if (halfway()) setAsking(() => done);
    else done();
  };
  const serial = useRef(0);
  const settle = (next: Selection | null, at = '', asked: Asked | null = null) => {
    setSelectedText(next && next.kind + ':' + next.id);
    setFocus(at);
    setAsk(asked);
  };
  const show = (next: Selection, at = '', asked: Asked | null = null) => leave(() => settle(next, at, asked));
  const openForm = (what: Compose) => leave(() => setCompose({ what, key: (serial.current += 1) }));
  const done = (title: string, message?: string) => addToast({ type: 'success', title, message });
  const tell = (title: string, message: string) => addToast({ type: 'info', title, message });
  /** 名录里查不到的那家没有详情可看，打开提到它的那一段。 */
  const targetOf = (unit: Unit, at = ''): Selection => {
    const own = unit.nameless ? relationsOf(book!, unit.id) : [];
    const one = own.find((r) => r.companyId === at) ?? own[0] ?? (unit.nameless ? book!.links.find((l) => l.holderId === unit.id || l.otherId === unit.id) : undefined);
    return one ? { kind: 'relation', id: one.id } : { kind: 'unit', id: unit.id };
  };

  // ── 要办的事 ──
  const cooperate = (parties: Parties = {}) => {
    const wanted = { ...parties, companyId: parties.companyId || (parties.unitId ? undefined : companyId || undefined) };
    const issue = book && cooperateIssue(book, { unitId: wanted.unitId, companyId: wanted.companyId });
    if (issue) tell('现在不能建立合作', issue);
    else openForm({ kind: 'cooperate', parties: wanted });
  };
  const openFor = (list: readonly Unit[], at = '') => {
    const due = list.filter((u) => lacksAccount(book!, u));
    const why = !list.length
      ? '先选中一家客户'
      : !book!.accounts
        ? '客户账户暂时读不到，刷新以后再试'
        : list.some((u) => u.status === 'REGISTERED' && buysFromUs(rolesOf(book!, u.id)))
          ? '单位还没到生效时间，等它生效再开'
          : '选中的单位不是客户，或者已经有客户账户了';
    if (!due.length) tell('现在不能开客户账户', why);
    else openForm({ kind: 'account', unitIds: due.map((u) => u.id), companyId: at });
  };
  const deliver = (unitId = '') => {
    const buys = unitId && buysFromUs(rolesOf(book!, unitId));
    const account = unitId ? openAccountsOf(book!, unitId)[0]?.accountId : '';
    openForm(buys || !unitId ? { kind: 'delivery', account: account ?? '' } : { kind: 'delivery', account: '', holderId: unitId });
  };
  const next = (unitId: string, what: Task, at = '') => {
    if (what === 'account') openFor([unitOf(book!, unitId)!], at);
    else if (isAway(what)) leave(() => goElsewhere(book!, unitId, what, at));
    else if (what === 'confirm') {
      const waiting = liveOf(book!, unitId).filter((r) => waits(book!, r));
      const one = waiting.find((r) => r.companyId === at) ?? waiting[0];
      if (one) openForm({ kind: 'approve', record: one.record });
    } else if (what === 'orphan') {
      const rest = unendedOf(book!, unitId);
      const one = rest.find((r) => r.companyId === at) ?? rest[0];
      if (one) show({ kind: 'relation', id: one.id }, at, { end: true });
      else show({ kind: 'unit', id: unitId }, at, { related: { section: 'accounts' } });
    } else cooperate({ unitId, companyId: at || undefined });
  };
  const saved = (unitId: string, at = '', asked: Asked | null = null) => {
    setCompose(null);
    dirty.current = false;
    settle({ kind: 'unit', id: unitId }, at, asked);
    setClosed(new Set());
    setArrived({ unitId, companyId: at, before: book });
  };
  const relationSaved = (what: Compose, sent: PartyRelationshipDraft | null, all: readonly PartyRelationshipDraft[] = []) => {
    const delivery = what.kind === 'delivery' || what.kind === 'authorize' || sent?.role === deliveringRole;
    const title = delivery
      ? sent && !sent.approved
        ? '代送授权已登记，待确认'
        : what.kind === 'authorize'
          ? '代送授权已确认，请返回送货交接单重新确认'
          : '代送授权已保存'
      : { amend: '合作关系已修改', approve: '合作关系已确认' }[what.kind as 'amend'] ?? (all.length > 1 ? `${all.length} 段合作关系已登记` : '合作关系已登记');
    // 新合作的表单一次能送好几段，不带回送了什么；打开时带着的那一家就是要停下来看的。
    const known = what.kind === 'cooperate' ? what.parties : { unitId: '', companyId: '' };
    const [holder, other] = [sent?.holder ?? known.unitId ?? '', sent?.counterparty ?? known.companyId ?? ''];
    const ours = (id: string) => !!companyOf(book!, id);
    const unitId = delivery ? other || holder : ours(holder) && !ours(other) ? other : holder;
    const others = [...new Set(all.length ? all.map((r) => r.counterparty) : [other])].flatMap((id) => unitOf(book!, id)?.short ?? []);
    done(title, [unitOf(book!, holder)?.short, others.join('、')].filter(Boolean).join(' 和 ') || undefined);
    if (unitId) saved(unitId, ours(other) ? other : ours(holder) ? holder : '', delivery ? { tab: 'summary', part: 'delivery' } : null);
    else {
      setCompose(null);
      dirty.current = false;
    }
  };

  // ── 地址：别的页面与旧链接带着参数进来，接住后把参数拿掉 ──
  const [errand, setErrand] = useState<{ of?: string; deliveries?: boolean; amend?: string; delivery?: string; preset?: ReturnType<typeof deliveryAuthorizationPresetOf>; cooperate?: boolean } | null>(null);
  const readAddress = () => {
    let now = ownHash();
    if (!now) return;
    const seen = businessPartiesViewOf(now);
    setRegisterPage(registerPageOf(now));
    if (seen.kind === 'object' || registerPageOf(now)) return;
    const of = relationshipsOfPartyIn(now) ?? undefined;
    const amend = relationshipAmendTargetOf(now) ?? undefined;
    const preset = deliveryAuthorizationPresetOf(now);
    const delivery = newDeliveryAccount(now) ?? undefined;
    const form = seen.kind === 'register';
    if (of === undefined && !form) return;
    setErrand({ of, deliveries: deliveryRecordsIn(now), amend, preset, delivery, cooperate: form && !amend && !preset && delivery === undefined });
    now = registerViewHash(withoutRelationshipsOfParty(withoutRelationshipAmendTarget(withoutDeliveryAuthorizationPreset(now))), null);
    window.history.replaceState(window.history.state, '', now);
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);
  useEffect(() => {
    if (!errand || !book) return;
    setErrand(null);
    if (errand.of !== undefined) {
      clear();
      setEnded(true);
      if (companyOf(book, errand.of)) return show({ kind: 'company', id: errand.of });
      const known = unitOf(book, errand.of);
      if (!known) return tell('没有找到这家单位', errand.of);
      show(targetOf(known), '', errand.deliveries ? { tab: 'summary', part: 'delivery' } : { tab: 'summary' });
      return setArrived({ unitId: errand.of, companyId: '', before: null });
    }
    if (!mayWrite) return;
    if (errand.amend) {
      const row = book.records.relations.find((r) => r.relationshipId === errand.amend);
      if (row && confirmable(book, row)) openForm({ kind: 'approve', record: row });
      else if (row && partyRelationshipAmendable(row)) openForm({ kind: 'amend', record: row });
      else addToast({ type: 'error', title: `没有找到能修改的合作关系 ${errand.amend}，可能已经结束` });
    } else if (errand.preset) openForm({ kind: 'authorize', preset: errand.preset });
    else if (errand.delivery !== undefined) openForm({ kind: 'delivery', account: errand.delivery });
    else cooperate();
  }, [errand, book, mayWrite]);
  const openRegister = () => leave(() => pushedRegister.push(registerViewHash(window.location.hash, 'business-party')));
  const leaveRegister = () => {
    if (pushedRegister.back()) return;
    window.location.replace(registerViewHash(window.location.hash, null));
  };
  /** 登好一家：回到列表、打开它的右栏。用替换不用后退——后退会带回登记之前的检索词，刚登的那一家可能正被它筛掉。 */
  const partyRegistered = (partyId: string | null) => {
    pushedRegister.forget();
    window.location.replace(listAfterRegistrationHash(window.location.hash));
    if (!partyId) return;
    clear();
    setSort(defaultSort);
    settle({ kind: 'unit', id: partyId }, '', { tab: 'summary' });
    setClosed(new Set());
    setArrived({ unitId: partyId, companyId: '', before: book });
  };

  // ── 左边 ──
  const treeScroll = useTabScroll('party-workspace.tree', !!book && view === 'tree');
  const matrixScroll = useTabScroll('party-workspace.matrix', !!book && view === 'matrix');
  const contactsScroll = useTabScroll('party-workspace.contacts', !!book && view === 'contacts');
  const scroll = { tree: treeScroll, matrix: matrixScroll, contacts: contactsScroll }[view];
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const drag = usePartyDrag({ book, scrollRef: scroll.ref, onDrop: (parties) => cooperate(parties), onRefuse: (text) => tell('放不到这里', text) });
  const toggle = (row: Row) => {
    setCurrent(row.key);
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(row.key)) after.add(row.key);
      return after;
    });
  };
  const unfolded = rows.some((r) => r.kind === 'group' && r.open);
  const foldAll = (fold: boolean) => {
    if (!book) return;
    setClosed(fold ? new Set(groupKeys(treeRows(book, shown, filter, order, new Set()))) : new Set());
    if (fold) setCurrent(rows.filter((r) => r.level === 0 && current?.startsWith(r.key)).pop()?.key ?? null);
  };
  const pickRow = (row: Row) => {
    setCurrent(row.key);
    if (row.kind === 'unit') show(targetOf(row.unit, row.companyId), row.companyId);
    else if (row.kind === 'link') show({ kind: 'relation', id: row.link.id });
    else if (row.kind === 'group' && row.dimension === 'company' && row.id) show({ kind: 'company', id: row.id });
    else if (row.kind === 'group') toggle(row);
  };
  const sortBy = (key: string) => {
    setSort(sort.key !== key ? { key, dir: 1 } : sort.dir === 1 ? { key, dir: -1 } : defaultSort);
  };
  const chosen = book ? [...checked].flatMap((id) => unitOf(book, id) ?? []) : [];
  const lacking = book ? chosen.filter((u) => lacksAccount(book, u)) : [];

  // ── 分栏 ──
  const split = useSplitResize('horizontal');
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const box = split.containerRef.current;
    if (!box) return;
    const measure = () => {
      if (box.clientWidth > 0) setWidth(box.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [split.containerRef]);
  const layout = useTabViewRef('party-workspace.split.layout', () => ({ ratio: 58, scrollTop: 0, scrollLeft: 0 }), true);
  const restored = useRef(false);
  useLayoutEffect(() => split.setRatio(layout.current.ratio), [split.setRatio, layout]);
  useLayoutEffect(() => {
    if (!restored.current && split.ratio !== layout.current.ratio) return;
    restored.current = true;
    layout.current.ratio = split.ratio;
  }, [split.ratio, layout]);
  const selection = selectionOf(selectedText);
  const sideOpen = !!book && (!!compose || !!selection);
  const overlay = width > 0 && width < sideBySideMin;
  const ratio = Math.min(split.ratio, listRatioCap(width, compose ? formMin : sideMin));
  const listWidth = sideOpen && !overlay ? (width * ratio) / 100 : width;
  const { columns, exported, settings } = useTreeColumns(listWidth);
  const exportChosen = () => {
    const cells: Record<string, (u: Unit) => string> = { name: (u) => u.name, id: (u) => u.id, roles: (u) => rolesOf(book!, u.id).map(roleName).join('、') };
    const heads = [{ id: 'name', header: '单位' }, { id: 'id', header: '单位编码' }, { id: 'roles', header: '业务角色' }, ...exported.map((c) => ({ id: c.key, header: c.header }))];
    const texts = new Map(exported.map((c) => [c.key, c.csvText]));
    downloadTextFile('往来单位.csv', rowsToCsv(chosen, heads, (u, c) => cells[c.id]?.(u) ?? csvOf[c.id]?.(book!, u, liveOf(book!, u.id)) ?? texts.get(c.id)?.(u.row) ?? ''), 'text/csv;charset=utf-8');
    done(`导出了 ${chosen.length} 家`, '列和「列设置」里选的一样');
  };

  // ── 菜单 ──
  const openMenu = (entries: SupplyMenuEntry[], x: number, y: number) => setMenu({ x, y, label: '可以做的事', entries });
  const openObject = (id: string) => {
    window.location.hash = businessPartyObjectHash(id);
  };
  const unitEntries = (unit: Unit, at = ''): SupplyMenuEntry[] => {
    const b = book!;
    const roles = rolesOf(b, unit.id);
    const role = roles.find((r) => !r.startsWith('~'));
    const own = liveOf(b, unit.id);
    const still = unit.status === 'DEACTIVATED' || unit.nameless;
    const step = missingOf(stepsOf(b, unit)).find((s) => s.task);
    const free = b.companies.filter((c) => c.id !== unit.id && !c.closed && !own.some((r) => r.companyId === c.id)).slice(0, 4);
    const lead = leadOf(unit)?.record;
    const labels: Partial<Record<Task, [string, typeof FileText]>> = { account: ['开客户账户', WalletCards], contract: ['签客户合同', FileText], basis: ['登接单依据', FileText], agreement: ['签供应商协议', FileText], authorised: ['登账号使用授权', FileText], confirm: ['确认合作关系', Handshake] };
    const todo = step?.task && labels[step.task];
    return [
      ...(mayWrite && todo ? [{ icon: todo[1], label: todo[0], hint: step!.task === 'account' ? 'A' : undefined, run: () => next(unit.id, step!.task!, at) }] : []),
      ...(mayWrite && !still ? free.map((c, i) => ({ icon: Handshake, label: `和 ${c.short} 建立合作`, hint: i ? undefined : 'C', run: () => cooperate({ unitId: unit.id, companyId: c.id, role }) })) : []),
      ...(mayWrite && !still && own.length ? [{ icon: Plus, label: '再加一个角色', run: () => cooperate({ unitId: unit.id, companyId: at || own[0].companyId, role: '' }) }] : []),
      ...(mayWrite && !still && buysFromUs(roles) ? [{ icon: Truck, label: '登记代送授权', issue: openAccountsOf(b, unit.id).length ? undefined : '先开客户账户', run: () => deliver(unit.id) }] : []),
      ...(mayWrite && !still ? ['separator' as const] : []),
      ...(b.agreements?.get(unit.id)?.length ? [{ icon: FileText, label: '看供应商协议', run: () => seeAgreements(unit.id) }] : []),
      ...(mayWrite && !still && !unit.ours
        ? [
            {
              icon: Pencil,
              label: '更新资料',
              run: () => {
                markEditFromRoster(unit.id, null, back.isOpen(businessPartyObjectTabId(unit.id)));
                window.location.hash = profileEditHash(businessPartyObjectHash(unit.id), true);
              },
            },
          ]
        : []),
      ...(lead?.phone ? [{ icon: Copy, label: `复制${lead.name}的电话`, run: () => copy(`${unit.short} ${lead.name}的电话`, lead.phone!) }] : []),
      { icon: Copy, label: '复制单位编码', run: () => copy('单位编码', unit.id) },
      ...(unit.nameless ? [] : [{ icon: SquareArrowOutUpRight, label: '在新标签打开完整详情', run: () => openObject(unit.id) }]),
    ];
  };
  const recordEntries = (r: Relation | Link): SupplyMenuEntry[] => {
    // 那时双方都还不是生效的公司主体：只能查看和结束，确认与修改登记口不收。
    const legacy = r.record.category === 'LEGACY';
    const what = 'kind' in r && r.kind === 'delivery' ? '授权' : '合作';
    const live = r.record.status === 'EFFECTIVE';
    const due = live && r.stage === 'ENDED';
    return [
      ...(mayWrite && confirmable(book!, r.record) ? [{ icon: Handshake, label: '确认' + what, run: () => openForm({ kind: 'approve', record: r.record }) }] : []),
      ...(mayWrite && live && !legacy ? [{ icon: Pencil, label: due ? '续期' : '修改' + what, run: () => openForm({ kind: 'amend', record: r.record }) }] : []),
      ...(mayWrite && live ? [{ icon: CircleOff, label: due ? '登记到期' : '结束' + what, run: () => show({ kind: 'relation', id: r.id }, focus, { end: true }) }] : []),
      ...(mayWrite && 'unitId' in r && r.stage !== 'ENDED' ? [{ icon: Plus, label: '再加一个角色', run: () => cooperate({ unitId: r.unitId, companyId: r.companyId, role: '' }) }] : []),
      ...(mayWrite && (live || r.stage !== 'ENDED') ? ['separator' as const] : []),
      { icon: Eye, label: '看完整记录', run: () => show({ kind: 'relation', id: r.id }, 'unitId' in r ? r.companyId : focus) },
      { icon: Copy, label: '复制关系编号', run: () => copy('关系编号', r.id) },
    ];
  };
  const findRecord = (id: string): Relation | Link | undefined => [...(book?.relations.values() ?? [])].flat().find((r) => r.id === id) ?? book?.links.find((l) => l.id === id);
  const companyEntries = (id: string): SupplyMenuEntry[] => {
    const company = companyOf(book!, id)!;
    return [
      ...(mayWrite ? [{ icon: Handshake, label: '建立合作', hint: 'C', issue: company.closed ? '这家公司已停用' : undefined, run: () => cooperate({ companyId: id }) }, 'separator' as const] : []),
      { icon: Copy, label: '复制主体编号', run: () => copy('主体编号', company.entityIds.join('、')) },
      { icon: Building2, label: '打开公司主体', run: () => seeCompany(book!, id) },
    ];
  };
  const newEntries: SupplyMenuEntry[] = [
    { icon: UserPlus, label: '新增往来单位', hint: 'N', run: openRegister },
    { icon: Handshake, label: '建立合作关系', hint: 'C', issue: nobody ? '先登记往来单位，才能建立合作关系' : undefined, run: () => cooperate() },
    { icon: Truck, label: '登记代送授权', issue: nobody ? '先登记往来单位' : undefined, run: () => deliver() },
  ];

  // ── 键盘 ──
  const subject = (): { unit?: Unit; companyId?: string } => {
    if (view === 'tree') {
      const row = rows.find((r) => r.key === current);
      if (row?.kind === 'unit') return { unit: row.unit, companyId: row.companyId };
      if (row?.kind === 'group' && row.dimension === 'company') return { companyId: row.id };
    } else {
      const [unitId, second] = ((view === 'matrix' ? cell : spot) ?? '').split('|');
      if (unitId) return { unit: unitOf(book!, unitId), companyId: view === 'matrix' ? second : undefined };
    }
    return selection?.kind === 'unit' ? { unit: unitOf(book!, selection.id), companyId: focus } : { companyId: selection?.kind === 'company' ? selection.id : undefined };
  };
  const changeView = (to: View) => {
    setMenu(null);
    setViewOnly(to);
  };
  // 换了视图，右栏里打开着的那一家带过去当光标。
  const seenView = useRef(view);
  useEffect(() => {
    if (seenView.current === view) return;
    seenView.current = view;
    if (selection?.kind !== 'unit') return;
    if (view === 'tree') setCurrent((rows.find((r) => r.kind === 'unit' && r.unit.id === selection.id && r.companyId === focus) ?? rows.find((r) => r.kind === 'unit' && r.unit.id === selection.id))?.key ?? null);
    else if (view === 'matrix') setCell(matrixIds.flat().find((id) => id.startsWith(selection.id + '|') && (!focus || id.endsWith(focus))) ?? null);
    else setSpot(contactIds.flat().find((id) => id.startsWith(selection.id + '|')) ?? null);
  }, [view, rows, matrixIds, contactIds]);
  const onKey = (event: KeyboardEvent) => {
    if (!book || covered || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    // 右栏的输入框里别的键都归输入，只有 Esc 照样是退出。
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]') && !target.closest('[role="listbox"],[role="combobox"],[aria-expanded="true"]'))) return;
    const onControl = !!target?.closest('button,a,input');
    const run = (go: () => void) => {
      event.preventDefault();
      go();
    };
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    const wanted = views[Number(event.key) - 1];
    if (wanted) return run(() => changeView(wanted.id));
    if (event.key === 'Escape') {
      if (compose) return run(() => leave(focusStage));
      if (selection)
        return run(() =>
          leave(() => {
            settle(null);
            focusStage();
          }),
        );
      if (checked.size) return run(() => setChecked(new Set()));
      return;
    }
    const letter = event.key.toLowerCase();
    if (mayWrite && !event.repeat && !event.shiftKey && ['n', 'c', 'a'].includes(letter)) {
      const at = subject();
      if (letter === 'n') return run(openRegister);
      if (letter === 'a') return run(() => openFor(view === 'tree' && chosen.length ? chosen : at.unit ? [at.unit] : [], at.companyId));
      if (nobody) return;
      const own = at.unit ? liveOf(book, at.unit.id) : [];
      const role = own.map((r) => r.role).find((r) => !r.startsWith('~'));
      const free = at.unit && book.companies.find((c) => !c.closed && c.id !== at.unit!.id && !own.some((r) => r.companyId === c.id))?.id;
      // 光标在一段已有的合作上：接着给别的公司建；都合作过了才是再加一个角色。
      if (at.unit) return run(() => cooperate({ unitId: at.unit!.id, companyId: at.companyId && !own.some((r) => r.companyId === at.companyId) ? at.companyId : (free ?? at.companyId), role: free ? role : '' }));
      return run(() => cooperate({ companyId: at.companyId }));
    }
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (onControl && (event.key === ' ' || event.key === 'Enter')) return;
    const page = Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 44) - 2);
    /** 右栏开着时跟着光标换；正填着表单、改着联系人时不动它。 */
    const follow = (unit: string | undefined, at = '', asked: Asked | null = null) => {
      if (selection && !compose && !halfway() && unit) settle({ kind: 'unit', id: unit }, at, asked);
    };
    if (view !== 'tree') {
      const here = view === 'matrix' ? cell : spot;
      const [unitId, second] = (here ?? '').split('|');
      if (event.key === 'Enter' || event.key === ' ') {
        if (!unitId) return;
        return run(() => {
          if (view === 'contacts') {
            const { person, purpose: p } = personAt(book, here!);
            show({ kind: 'unit', id: unitId }, '', person ? { tab: 'contacts', contact: person.index } : mayWrite ? { tab: 'contacts', add: p } : { tab: 'contacts' });
          } else if (relationsOf(book, unitId, second).some((r) => r.stage !== 'ENDED' || ended)) show(targetOf(unitOf(book, unitId)!, second), second);
          else if (mayWrite) cooperate({ unitId, companyId: second, role: rolesOf(book, unitId)[0] });
        });
      }
      const to = gridStep(view === 'matrix' ? matrixIds : contactIds, here, event.key, page);
      if (to)
        run(() => {
          (view === 'matrix' ? setCell : setSpot)(to);
          focusStage();
          const person = view === 'contacts' ? personAt(book, to).person : undefined;
          follow(to.split('|')[0], view === 'matrix' ? to.split('|')[1] : '', person ? { tab: 'contacts', contact: person.index } : null);
        });
      return;
    }
    if (event.shiftKey && event.key === 'ArrowRight') return run(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return run(() => foldAll(true));
    const row = rows.find((r) => r.key === current);
    if (event.key === 'Enter') return row && run(() => (row.kind === 'bare' ? mayWrite && cooperate({ companyId: row.companyId }) : pickRow(row)));
    if (event.key === ' ') return run(() => row?.kind === 'unit' && !row.unit.nameless && setChecked((before) => toggleSelected(before, row.unit.id)));
    const step = treeStep(rows, current, event.key, page);
    if (!step) return;
    run(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      focusStage();
      const to = rows.find((r) => r.key === step.focus);
      if (to?.kind === 'unit' && !to.unit.nameless) follow(to.unit.id, to.companyId);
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

  // ── 摆出来 ──
  const what = compose?.what;
  const about = what?.kind === 'cooperate' ? what.parties.unitId : what?.kind === 'account' && what.unitIds.length === 1 ? what.unitIds[0] : what?.kind === 'approve' || what?.kind === 'amend' ? (findRecord(what.record.relationshipId) as Relation | undefined)?.unitId : undefined;
  /** 左边标出哪一行：开着表单时是表单说的那一家，否则是右栏里的那一个。 */
  const lit = compose ? (about ? 'unit:' + about : null) : view === 'tree' && relation ? 'unit:' + relation.unitId : selectedText;
  const litFocus = compose ? '' : (relation?.companyId ?? focus);
  const closeSide = () => leave(() => settle(null));
  /** 左边只列这一家的合作。我方公司作一方的内部合作记在对方名下，按公司筛不出来，改按编码找。 */
  const showRelations = (partyId: string, role = '') => {
    clear();
    setEnded(true);
    changeView('tree');
    if (book && companyOf(book, partyId) && [...book.relations.values()].flat().some((r) => r.companyId === partyId && (!role || r.role === role))) {
      setCompanyOnly(partyId);
      setType(role);
    } else setPhraseText(partyId);
  };
  const outer = useMemo<Outer>(
    () => ({
      focus,
      ask,
      next,
      cooperate,
      openRelation: (id) => show({ kind: 'relation', id }, focus),
      relationMenu: (id, x, y) => {
        const record = findRecord(id);
        if (record) openMenu(recordEntries(record), x, y);
      },
      pickCompany: (id) => show({ kind: 'company', id }),
      pickUnit: (id) => show({ kind: 'unit', id }, selection?.kind === 'company' ? selection.id : ''),
      deliver,
      onDirty,
    }),
    // 回调都读最新的状态：书、选中的那一个或停靠处变了就换一份。
    [book, focus, ask, selectedText, compose, companyId, mayWrite],
  );
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) => catalogueViewState<unknown>(answer, 0, data.refresh, { module: info, endpoint: 'GET /commercial-business-parties', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked && stateOf(data.blocked);
  const failure = data.failed && stateOf(data.failed);
  const noContacts = data.contactsUnread && catalogueViewState<unknown>(data.contactsUnread, 0, data.refresh, { module: info, endpoint: 'GET /commercial-business-party-contacts', emptyTitle: '', emptyDescription: '' });
  const ghost = drag.view;
  const verdict = drag.verdictAt(ghost?.over ?? null);
  const listedTasks = moreTasks || tasks.length <= maxTasks ? tasks : [...tasks.slice(0, maxTasks - 1), ...tasks.slice(maxTasks - 1).filter((t) => t.task === task)];
  const endedOn = ended || extra.relationship === 'ENDED';
  // 通讯录找的是人，和合作结没结束无关。
  const endedButton = endedCount && view !== 'contacts' ? (
    <Button size="sm" variant="ghost" className={'ml-auto ' + outline} aria-pressed={endedOn} disabled={extra.relationship === 'ENDED'} title={endedOn ? '只看在用的、待确认的和待生效的' : '把结束了的也列出来'} onClick={() => setEnded(!ended)}>
      <History aria-hidden className="h-3.5 w-3.5" />
      {endedOn ? '隐藏' : '显示'}已结束的 {endedCount} 段
    </Button>
  ) : null;
  const head = (
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-6 py-3">
      <h1 className="type-title font-semibold text-idpxyz-textBright" title={info.summary}>
        {info.title}
      </h1>
      {book && book.companies.length > 1 ? (
        book.companies.length > maxCompanyTabs ? (
          <select aria-label="我方公司" className={filterSelectClass} value={companyId} onChange={(e) => setCompanyOnly(e.target.value)}>
            <option value="">全部主体</option>
            {book.companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.short + (c.closed ? '（已停用）' : '')}
              </option>
            ))}
          </select>
        ) : (
          <div role="group" aria-label="我方公司" className="flex flex-wrap gap-0.5 rounded-md border border-idpxyz-border p-0.5 type-body">
            {[{ id: '', short: '全部主体', name: '', closed: false }, ...book.companies].map((c) => {
              const drop = ghost && c.id ? drag.verdictAt({ companyId: c.id }) : null;
              return (
                <button key={c.id} type="button" className="sw-company" title={c.name || undefined} aria-pressed={companyId === c.id} data-company={c.id || undefined} data-drop={drop ? drop.tone + (ghost?.over?.companyId === c.id && !ghost.over.role ? ' over' : '') : undefined} onClick={() => setCompanyOnly(c.id)}>
                  {c.short}
                  {c.closed ? <span className="ml-1 text-idpxyz-breadcrumb">已停用</span> : null}
                </button>
              );
            })}
          </div>
        )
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
          aria-label="检索往来单位"
          title="名称、编码、注册号、外部系统编码、联系人、合作范围、关系编号、客户账户、网点都能搜；空格隔开几个词，要同时满足"
          placeholder={view === 'contacts' ? '单位、姓名、电话，或「单位名 财务」' : '名称、编码、注册号、联系人…'}
          className="min-w-0 flex-1 text-ellipsis bg-transparent text-idpxyz-text outline-none"
          onChange={(e) => setPhrase(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              if (phrase) setPhrase('');
              else stageRef.current?.focus();
            } else if ((e.key === 'ArrowDown' || e.key === 'Enter') && !nothing) {
              e.preventDefault();
              if (view === 'tree') setCurrent((rows.find((r) => r.kind === 'unit') ?? rows[0]).key);
              else if (view === 'matrix') setCell(matrixIds[0][0]);
              else setSpot(contactIds[0][0]);
              stageRef.current?.focus();
            }
          }}
        />
        {phrase ? (
          <button type="button" aria-label="清空检索" title="清空（Esc）" onClick={() => setPhrase('')}>
            <X aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb" />
          </button>
        ) : (
          <Key>/</Key>
        )}
      </label>
      <FilterButton book={book} value={conditions} onApply={applyConditions} />
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="ghost" size="icon" className="text-idpxyz-breadcrumb" aria-label="快捷键和拖动说明" title="快捷键和拖动说明（?）" onClick={() => setHelping(true)}>
          <CircleHelp aria-hidden className="h-4 w-4" />
        </Button>
        <PartyRefreshButton onRefresh={data.refresh} refreshing={data.refreshing} refreshOutcome={failure ? { ok: false, message: failure.kind === 'error' ? failure.description : undefined } : { ok: true }} />
        {mayWrite && book ? (
          <Button
            variant="default"
            className={primaryActionClass}
            aria-haspopup="menu"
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
  );

  const list = !book ? null : (
    <>
      <FilterChips book={book} value={conditions} onApply={applyConditions} onClear={() => applyConditions({ ...noFilter, sort })} />
      {view === 'tree' ? (
        <Levels
          order={order}
          onChange={(to: Dimension[]) => {
            setLevels(dimensionsText(to));
            setClosed(new Set());
            setCurrent(null);
          }}
        >
          <span className="ml-auto flex items-center gap-1">
            {rows.some((r) => r.kind === 'group') ? (
              <Button size="sm" variant="ghost" className={outline} title={unfolded ? '只留最外面一层（Shift + ←）' : '每一层都展开（Shift + →）'} onClick={() => foldAll(unfolded)}>
                {unfolded ? <ChevronsDownUp aria-hidden className="h-3.5 w-3.5" /> : <ChevronsUpDown aria-hidden className="h-3.5 w-3.5" />}
                {unfolded ? '全部收起' : '全部展开'}
              </Button>
            ) : null}
            <ColumnSettings {...settings} />
          </span>
        </Levels>
      ) : view === 'matrix' ? (
        <div className="sw-levels">
          <span className="text-idpxyz-breadcrumb">{mayWrite ? '把左边的单位拖到右边一列，或点空着的格子，就能建立合作' : '每一格是这家单位对我们那家公司担任的角色'}</span>
        </div>
      ) : book.records.contacts ? (
        <ContactsKey book={book} units={people} phrase={phrase} purpose={purpose} onPurpose={setPurpose} />
      ) : null}
      {view === 'contacts' && noContacts && noContacts.kind !== 'ready' ? (
        <StateSlot state={noContacts} />
      ) : nothing ? (
        <NoResults message="没有符合条件的往来单位" search={phrase ? { value: phrase, onChange: setPhrase } : undefined} onClear={narrowed(filter) ? clear : undefined} />
      ) : view === 'tree' ? (
        <Tree
          {...{ book, rows, order, columns, sort, current, checked, drag, stageRef, mayWrite }}
          scroll={treeScroll}
          selected={lit}
          focus={litFocus}
          listed={{ count: listedIds.length, state: selectedOnPage(checked, listedIds) }}
          onSort={sortBy}
          onPick={pickRow}
          onToggle={toggle}
          onCheck={(id) => setChecked((before) => toggleSelected(before, id))}
          onCheckAll={() => setChecked((before) => toggleAllOnPage(before, listedIds))}
          onMenu={(row, x, y) => {
            setCurrent(row.key);
            openMenu(row.kind === 'unit' ? unitEntries(row.unit, row.companyId) : row.kind === 'link' ? recordEntries(row.link) : companyEntries(row.companyId), x, y);
          }}
          onNext={(unit, task, at) => next(unit.id, task, at)}
          onConfirm={(link) => openForm({ kind: 'approve', record: link.record })}
          onCooperate={(id) => cooperate({ companyId: id })}
        />
      ) : view === 'matrix' ? (
        <MatrixView
          {...{ book, matrix, drag, stageRef, mayWrite }}
          scroll={matrixScroll}
          current={cell}
          selected={lit}
          focus={litFocus}
          onPick={(kind, id, at, to) => {
            setCell(to ?? null);
            show(kind === 'unit' ? targetOf(unitOf(book, id)!, at) : { kind, id }, at);
          }}
          onRelation={(id, to) => {
            setCell(to);
            show({ kind: 'relation', id }, to.split('|')[1]);
          }}
          onCooperate={(parties, to) => {
            if (to) setCell(to);
            cooperate({ role: parties.unitId ? rolesOf(book, parties.unitId)[0] : undefined, ...parties });
          }}
          onMenu={({ unit, companyId: id, relation: r }, x, y, to) => {
            if (to) setCell(to);
            openMenu(r ? recordEntries(r) : unit ? unitEntries(unit, id) : companyEntries(id!), x, y);
          }}
        />
      ) : (
        <ContactsView
          {...{ book, phrase, purpose, stageRef, mayWrite }}
          scroll={contactsScroll}
          units={people}
          current={spot}
          selected={lit}
          onPurpose={setPurpose}
          onPick={(unit, to, person) => {
            setSpot(to);
            show({ kind: 'unit', id: unit.id }, '', person ? { tab: 'contacts', contact: person.index } : { tab: 'contacts' });
          }}
          onAdd={(unit, p) => {
            setSpot(unit.id + '|' + p);
            show({ kind: 'unit', id: unit.id }, '', { tab: 'contacts', add: p });
          }}
        />
      )}
      {chosen.length && view === 'tree' && !compose ? (
        <div role="toolbar" aria-label="已选单位" className="absolute inset-x-4 bottom-4 z-10 mx-auto flex w-fit flex-wrap items-center gap-2 rounded-lg border border-idpxyz-accent bg-idpxyz-bg py-1.5 pl-4 pr-2 type-body shadow-xl">
          <span className="whitespace-nowrap font-medium text-idpxyz-textBright">已选 {chosen.length} 家</span>
          {mayWrite && lacking.length ? (
            <Button size="sm" variant="default" className={primaryActionClass} onClick={() => openFor(chosen)}>
              {lacking.length === chosen.length ? '一起开客户账户' : `给其中 ${lacking.length} 家开客户账户`}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" className={outline} title="一家一行，列和「列设置」里选的一样" onClick={exportChosen}>
            导出（CSV）
          </Button>
          <Button size="sm" variant="outline" className={outline} onClick={() => copy(` ${chosen.length} 个单位编码`, chosen.map((u) => u.id).join('、'))}>
            复制编码
          </Button>
          <Button size="icon" variant="ghost" className="text-idpxyz-breadcrumb" aria-label="取消选择" title="取消选择（Esc）" onClick={() => setChecked(new Set())}>
            <X aria-hidden className="h-4 w-4" />
          </Button>
        </div>
      ) : null}
    </>
  );

  return (
    <>
      {covered ? <BusinessPartyRegisterPage register={registerPage} parties={data.partyList} onChanged={data.refresh} onRegistered={partyRegistered} onLeave={leaveRegister} /> : null}
      <div className={'min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (covered ? 'hidden' : 'flex')} data-busy={(data.refreshing && !!book) || undefined}>
        {head}
        {book && (tasks.length || data.stale || data.unread || endedButton) ? (
          <div role="group" aria-label="要办的事" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-idpxyz-border px-6 py-2 type-body">
            {tasks.length ? <ListFilter aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb" /> : null}
            {listedTasks.map((t) => (
              <button
                key={t.task}
                type="button"
                aria-pressed={task === t.task}
                title={taskWhy(t.task)}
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
            {tasks.length > maxTasks ? (
              <button type="button" className={linkClass} aria-expanded={moreTasks} onClick={() => setMoreTasks(!moreTasks)}>
                {moreTasks ? '收起' : `另外 ${tasks.length - listedTasks.length} 件`}
              </button>
            ) : null}
            {data.stale || data.unread ? (
              <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
                <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
                {data.stale ? '没能刷新，显示的是上一次读到的内容' : '有几册没读到，相关的几步暂时说不出办没办'}
              </span>
            ) : null}
            {endedButton}
          </div>
        ) : null}
        <div ref={split.containerRef} className="relative flex min-h-0 flex-1">
          {data.refreshing && book ? <div aria-hidden className="bp-progress" /> : null}
          {data.blocked || !book ? (
            <div className="flex min-w-0 flex-1 flex-col">
              <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
            </div>
          ) : nobody && !narrowed(filter) && !compose ? (
            <div className="flex min-w-0 flex-1 flex-col">
              <EmptyState
                title="还没有登记任何往来单位"
                description="客户、承运商和代理都在这里登记。"
                action={
                  mayWrite ? (
                    <Button variant="default" className={primaryActionClass} onClick={openRegister}>
                      <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
                      新增往来单位
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              <div className="relative flex min-w-0 flex-col" style={{ width: sideOpen && !overlay ? ratio + '%' : '100%' }}>
                {list}
              </div>
              {sideOpen ? (
                <>
                  {overlay ? null : <div className="resize-handle-h" role="separator" aria-orientation="vertical" onMouseDown={split.handleMouseDown} />}
                  <aside data-pane="detail" aria-label={compose ? '表单' : '详情'} className={'bp-side flex min-h-0 min-w-0 flex-col bg-idpxyz-bg ' + (overlay ? 'absolute inset-y-0 right-0 z-20 w-[min(34rem,100%)] border-l border-idpxyz-border shadow-xl' : 'flex-1')}>
                    <BookContext.Provider value={book}>
                      <OuterContext.Provider value={outer}>
                        {compose ? (
                          <div key={compose.key} className="flex min-h-0 flex-1 flex-col">
                            {compose.what.kind === 'account' ? (
                              <AccountSheet
                                {...{ book, data, onDirty }}
                                unitIds={compose.what.unitIds}
                                onClose={() => leave(() => {})}
                                onSaved={(ids) => {
                                  const { unitIds, companyId: from } = compose.what as Extract<Compose, { kind: 'account' }>;
                                  setChecked((before) => new Set([...before].filter((id) => !ids.includes(id))));
                                  if (unitIds.length === 1) {
                                    done('客户账户开好了', `${unitOf(book, unitIds[0])?.short}，下一步：签客户合同`);
                                    return saved(unitIds[0], from);
                                  }
                                  done(`${ids.length} 个客户账户开好了`, ids.map((id) => unitOf(book, id)?.short).join('、') + '。下一步：签客户合同');
                                  setCompose(null);
                                  settle(null);
                                }}
                                onLeft={(ids) => {
                                  setChecked((before) => new Set([...before].filter((id) => !ids.includes(id))));
                                  leave(() => {});
                                }}
                              />
                            ) : (
                              <RelationSheet {...{ book, data, onDirty }} compose={compose.what} onClose={() => leave(() => {})} onSaved={(sent, all) => relationSaved(compose.what, sent, all)} />
                            )}
                          </div>
                        ) : (
                          <Side selection={selection!} book={book} data={data} onClose={closeSide} onOpen={(to, at) => show(to, at)} onCompose={openForm} onShowRelations={showRelations} />
                        )}
                      </OuterContext.Provider>
                    </BookContext.Provider>
                  </aside>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>

      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      {ghost
        ? createPortal(
            <div ref={drag.ghostRef} className="sw-ghost" data-tone={verdict?.tone} role="status">
              <div className="truncate type-value font-medium text-idpxyz-textBright">{ghost.label}</div>
              <div className="type-body text-idpxyz-breadcrumb">{verdict?.text ?? (ghost.over ? '原来就在这里' : '放到我们的一家公司上，建立合作')}</div>
            </div>,
            document.body,
          )
        : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键和拖动">
          <Help view={view} mayWrite={mayWrite} />
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={asking !== null}
        tone="warning"
        title="放弃没保存的内容？"
        message="填好的内容还没保存，离开后不保留。"
        confirmLabel="放弃"
        cancelLabel="继续填写"
        onConfirm={() => {
          const go = asking;
          setAsking(null);
          go?.();
        }}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}

function Help({ view, mayWrite }: { view: View; mayWrite: boolean }) {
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
  const common: [string, string][] = [
    ['切换三个视图', '1 2 3'],
    ['检索', '/'],
    ['关闭右栏，取消拖动', 'Esc'],
  ];
  const keys: Record<View, [string, [string, string][]]> = {
    tree: ['在层级里', [['上下移动', '↑ ↓'], ['展开、收起', '→ ←'], ['打开详情', 'Enter'], ['勾选单位', '空格'], ['全部展开', 'Shift + →'], ['全部收起', 'Shift + ←'], ...common]],
    matrix: ['在合作矩阵里', [['在格子间移动', '↑ ↓ ← →'], ['看合作，或在空格子里建立', 'Enter'], ...common]],
    contacts: ['在通讯录里', [['在联系人间移动', '↑ ↓ ← →'], ['打开这一位', 'Enter'], ...common]],
  };
  const drags: Record<View, string[]> = {
    tree: ['单位放到另一家我方公司：建立合作，角色照原来的填好', '放到那家公司的某个角色下面：按那个角色建立', '还没建立合作的单位放到公司上：建立第一段合作', '我方公司放到另一家我方公司：建立内部合作', '层级标签左右拖：换分组次序，全去掉就是一张平铺的名单'],
    matrix: ['左边的单位放到右边一列：和那家公司建立合作', '格子里的一段合作放到另一列：照这个角色再建一段'],
    contacts: [],
  };
  const lines = mayWrite ? drags[view] : [];
  return (
    <div className="space-y-5">
      <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
        <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
        {lines.length ? '快捷键和拖动' : '快捷键'}
      </h2>
      {table(...keys[view])}
      {mayWrite
        ? table(view === 'tree' ? '对光标所在的一行' : view === 'matrix' ? '对光标所在的一格' : '对光标所在的一位', [
            ['开客户账户', 'A'],
            ['建立合作', 'C'],
            ['新增往来单位', 'N'],
            ['更多操作', '右键'],
          ])
        : null}
      {lines.length ? (
        <section>
          <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">拖动</h3>
          <ul className="space-y-1.5 type-body text-idpxyz-text">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="mt-2 type-body text-idpxyz-breadcrumb">松手只打开填好双方的表单，保存前不会改动任何资料。</p>
        </section>
      ) : null}
    </div>
  );
}
