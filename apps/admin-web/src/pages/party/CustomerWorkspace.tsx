import './supplier-workspace.css';
import './party-workspace.css';
import './rule-books.css';
import './customer-workspace.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Ban, CircleHelp, ClipboardCheck, Copy, CopyPlus, Eye, FileText, History, ListTree, PencilLine, Plus, Rows3, Send, SquareArrowOutUpRight, Table2, Truck, Users, WalletCards } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import type { WorkbenchHeadParts } from '../../templates';
import { ADDRESS_KEYWORD_PARAM, hashQueryValue } from '../../templates/address-query';
import { StateSlot } from '../../templates/state-slot';
import { useTabReturn } from '../../templates/tab-return-context';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { useApprovalEntry, useRegistryWriteGrant } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import type { CustomerContractRecord } from './api';
import { AccountFixForm, OpenAccountSheet } from './AccountForms';
import { AccountRegister } from './AccountRegister';
import { basisAddAt, basisBookAt } from './basis-places';
import { contractFor, type BasisSource } from './basis-start';
import { CheckTable, checkRowsOf, type CheckRow } from './BasisCheck';
import { BasisForm, type BasisSaved } from './BasisForm';
import { basisColumnsOf, BasisRegister } from './BasisRegister';
import { newDeliveryHash, relationshipsOfPartyHash } from './business-parties-address';
import { ContractRegister, contractRowKey, ContractVersionPanel, useContractColumns } from './ContractRegister';
import { ContractSheet, type ContractStart, type Priced } from './ContractSheet';
import { productsApart } from './contract-products';
import { PricePlaceSheet } from './PricePlaceSheet';
import { versionStanding } from './version-period';
import {
  basisName,
  customerFolds,
  customerRows,
  customerTasks,
  kindsNeeded,
  liftable,
  liftVerdict,
  shownCustomers,
  type AccountNode,
  type ContractLine,
  type CustomerCover,
  type CustomerRow,
  type CustomerTask,
  type Lifted,
} from './customer-cover';
import { AccountPanel, BasisPanel, DraftPanel, type AccountActs } from './CustomerSide';
import { CustomerTree } from './CustomerTree';
import { contractKnownVersions } from './known-versions';
import { customerAskOf, customerListOf, customerPlainHash, type CustomerAsk, type PartyContractsList } from './party-contracts-address';
import { treeStep } from './party-network';
import { DragCard, keysTaken, KeyTable, linkClass, useCopy } from './party-workspace-parts';
import { readPublicationDraft, type PublicationDraftRecord } from './publication-draft-api';
import { pendingPublicationsHash, readyToPublish } from './publication-draft-flow';
import { doneWords } from './publication-run';
import { useCommercialNameDirectory } from './RefLink';
import type { RuleJob } from './RuleSheet';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from './SupplyMenu';
import { useCustomerCover } from './use-customer-cover';
import { useCustomerDrag } from './use-customer-drag';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { versionObjectHash } from './version-object-address';
import { VersionClosureDialog } from './VersionClosureDialog';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from './WorkspaceFrame';
import type { NextStep } from './WorkspaceTree';

type View = 'customers' | 'check' | 'list';
const allViews: WorkspaceView<View>[] = [
  { id: 'customers', label: '按客户', icon: ListTree, title: '每家客户的账户、合同和接单依据，还差哪一步' },
  { id: 'check', label: '接单核对', icon: Table2, title: '照接单依据去找，每个账户每一种找没找到' },
  { id: 'list', label: '列表', icon: Rows3, title: '合同、客户账户、接单依据三本册，能排列、筛选、保存视图' },
];
const books: { id: PartyContractsList; label: string }[] = [
  { id: 'contracts', label: '客户合同' },
  { id: 'accounts', label: '客户账户' },
  { id: 'keys', label: '接单依据' },
];
const sideMin = 420;
const formMin = 480;
const maxTargets = 8;

const go = (hash: string) => {
  window.location.hash = hash;
};
const draftKey = (d: { objectId: string; version: string }) => `${d.objectId}@${d.version}`;
/** 右栏里看的是哪一样。账户与接单依据按账户编码，合同与合同稿按编号加版本。 */
const selectedOf = (text: string | null) => {
  const at = text?.indexOf(':') ?? -1;
  return text && at > 0 ? { kind: text.slice(0, at) as 'account' | 'basis' | 'contract' | 'draft', id: text.slice(at + 1) } : null;
};
type Compose = ({ kind: 'contract'; start: ContractStart } | { kind: 'open'; partyIds: readonly string[] } | { kind: 'fix'; accountId: string } | { kind: 'basis'; start: BasisSource } | { kind: 'place'; accountId: string; priced: Priced; contracts: readonly CustomerContractRecord[] }) & { key: number; back: string };
type Opening = Compose extends infer C ? (C extends Compose ? Omit<C, 'key' | 'back'> : never) : never;

/**
 * 客户与合同：每家客户开了哪几个账户、每个账户签了哪几份合同、接单依据登没登，照着去找时每一种找不找得齐。「按客户」一层层往下看，
 * 「接单核对」一户一行看缺哪一样，「列表」是三本册。三种看法共用检索词、右栏和几张表单。
 */
export function CustomerWorkspace() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { addToast } = useToast();
  const tabReturn = useTabReturn();
  const copy = useCopy();
  const grant = useRegistryWriteGrant();
  const { mayWrite } = grant;
  const mayApprove = useApprovalEntry('/commercial-publication-draft-approvals');
  const directory = useCommercialNameDirectory();
  const operatorNames = useOperatorNames();
  const contractColumns = useContractColumns();
  const data = useCustomerCover();
  const { cover } = data;
  // 币种名译自名表：读回来时重绘。
  useRefdataNames();

  // ── 看什么 ──
  const [view, setViewOnly] = useTabViewState<View>('customers.view', 'customers');
  const [book, setBook] = useTabViewState<PartyContractsList>('customers.book', 'contracts');
  const [task, setTaskOnly] = useTabViewState<CustomerTask | ''>('customers.task', '');
  const [ended, setEnded] = useTabViewState('customers.ended', false);
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('customers.closed', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('customers.row', null, false);
  const [selectedText, setSelectedText] = useTabViewState<string | null>('customers.selected', null);
  /** 接单依据看的是哪一版；换一户就回到正用着的那一版。 */
  const [basisVersion, setBasisVersion] = useState<number | undefined>(undefined);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [phrase, putPhrase] = useAddressKeyword();
  /** 检索框里上一回的词。地址带着新词过来时检索框先跟着变，拿 `phrase` 比不出这个词是新来的。 */
  const lastWord = useRef(phrase);
  const onPhrase = (next: string) => {
    lastWord.current = next;
    putPhrase(next);
  };
  /** 刚办好的一样：等重读完，把光标挪过去，右栏打开它。 */
  const [arrived, setArrived] = useState<{ row: string; side: string | null; before: CustomerCover | null } | null>(null);

  // 没核到时核对表一格都填不出来，不摆那个视图；正看着它时照样留着，说清为什么。
  const views = allViews.filter((v) => v.id !== 'check' || !data.unchecked || view === 'check');
  const filter = useMemo(() => ({ phrase, task, ended }), [phrase, task, ended]);
  const shown = useMemo(() => (cover ? shownCustomers(cover, filter, directory.scopes) : []), [cover, filter, directory.scopes]);
  const rows = useMemo(() => customerRows(shown, closed), [shown, closed]);
  const checkRows = useMemo(() => checkRowsOf(shown.flatMap((s) => s.accounts.map(({ node }) => ({ customer: s.customer, node })))), [shown]);
  const kinds = useMemo(() => kindsNeeded(checkRows.map((r) => r.node)), [checkRows]);
  const tasks = useMemo(() => (cover ? customerTasks(cover) : []), [cover]);
  /** 藏着的：停用的账户、结束了的合同。检索时只数对得上的。 */
  const hiddenCount = useMemo(() => {
    if (!cover) return 0;
    const count = (all: boolean) => shownCustomers(cover, { phrase, task: '', ended: all }, directory.scopes).reduce((sum, s) => sum + s.loose.length + s.accounts.reduce((n, a) => n + 1 + a.contracts.length, 0), 0);
    return count(true) - count(false);
  }, [cover, phrase, directory.scopes]);
  const onlyEnded = !task && !ended && hiddenCount > 0;
  const scopeName = useCallback((scope: string) => directory.scopes.get(scope) ?? scope, [directory.scopes]);
  const productName = useCallback((id: string) => directory.serviceProducts.get(id) || id, [directory.serviceProducts]);
  const customerOf = useCallback((accountId: string) => cover?.customers.find((c) => c.id === cover.accounts.get(accountId)?.customerId)?.name, [cover]);
  const basisColumns = useMemo(() => basisColumnsOf({ customerOf, directory, operatorNames }), [customerOf, directory, operatorNames]);
  useEffect(() => {
    if (cover && task && !tasks.some((t) => t.task === task)) setTaskOnly('');
  }, [cover, task, tasks]);
  useEffect(() => {
    if (!arrived || !cover || arrived.before === cover) return;
    setArrived(null);
    const [kind, id] = [arrived.row.slice(0, arrived.row.indexOf(':')), arrived.row.slice(arrived.row.indexOf(':') + 1)];
    const accountId = kind === 'contract' ? cover.contracts.get(id)?.accountId : id;
    const node = accountId ? cover.accounts.get(accountId) : undefined;
    if (node)
      setClosed((before) => {
        const after = new Set(before);
        after.delete('customer:' + node.customerId);
        after.delete('account:' + node.key);
        return after;
      });
    setCurrent(arrived.row);
    if (arrived.side) setSelectedText(arrived.side);
  }, [arrived, cover]);

  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => setCompose(null));
  const serial = useRef(0);
  const show = (next: string | null) =>
    leave(() => {
      setBasisVersion(undefined);
      setSelectedText(next);
    });
  const openForm = (next: Opening, back = '') => leave(() => setCompose({ ...next, back, key: (serial.current += 1) } as Compose));
  const tell = (title: string, message: string) => addToast({ type: 'info', title, message });
  const reread = () => {
    data.refresh();
    setReloadKey((n) => n + 1);
  };

  // ── 要办的事 ──
  const liveAccounts = useMemo(() => (cover ? [...cover.accounts.values()].filter((a) => a.state !== 'stopped') : []), [cover]);
  const openAccount = (partyIds: readonly string[] = [], back = '') => {
    if (cover && !cover.book.records.accounts) return tell('现在不能开账户', '客户账户没读到，看不出谁已经有了，刷新以后再试');
    openForm({ kind: 'open', partyIds }, back);
  };
  const sign = (accountId = '', like?: string, back = '', priced?: Priced) => {
    if (cover && !cover.book.records.accounts) return tell('现在不能签合同', '客户账户没读到，看不出有哪几个能签，刷新以后再试');
    if (!liveAccounts.length) {
      tell('先开客户账户', '合同是和一个客户账户签的，还没有能签的账户');
      return openAccount();
    }
    openForm({ kind: 'contract', start: { on: 'new', accountId: accountId || (liveAccounts.length === 1 ? liveAccounts[0].key : ''), like, priced } }, back);
  };
  /** 上一版当时交的那份稿还在，全文照它带。 */
  const amend = async (record: CustomerContractRecord, renew = false, back = '', priced?: Priced) => {
    const line = cover?.contracts.get(record.objectId);
    if (line?.draft) return tell('已经有一份没发布', `先把 ${line.draft.objectId} ${line.draft.version} 批准发布，或者改那一份`);
    const known = line?.record?.version === record.version && line.control;
    const answer = known ? null : await readPublicationDraft('CUSTOMER_CONTRACT', record.objectId, record.version);
    openForm({ kind: 'contract', start: { on: 'amend', record, renew, stored: (answer?.kind === 'outcome' && answer.body.draft) || undefined, priced } }, back);
  };
  /**
   * 报价谈成了，让合同写上这套价：已经写着它的、同一个业务范围的那份，接着签新版本，免得同一个账户多出一份。在用的合同都不是
   * 这个范围的，写进去会把那份合同管的单也改成新价，由人选写进哪份还是另签。
   */
  const signPriced = (accountId: string, priced: Priced, back: string) => {
    const using = [...(cover?.contracts.values() ?? [])].filter((l) => l.accountId === accountId && l.record && versionStanding(l.record) === 'EFFECTIVE').map((l) => l.record!);
    const naming = using.filter((r) => r.sellPriceArrangement?.sources.some((s) => s.pricingScope === priced.price));
    const on = naming.length ? naming : using.filter((r) => r.scope === priced.price);
    const fits = on.filter((r) => !productsApart(r.serviceProductIds, priced.products));
    const only = on.length === 1 ? on[0] : fits.length === 1 ? fits[0] : undefined;
    if (only) return void amend(only, false, back, priced);
    if (!using.length) return sign(accountId, undefined, back, priced);
    openForm({ kind: 'place', accountId, priced, contracts: using }, back);
  };
  const basisOf = (accountId: string, more: Partial<BasisSource> = {}, back = '') => {
    if (cover && !cover.book.records.keys) return tell('现在不能登接单依据', '已登的接单依据没读到，看不出登过没有，刷新以后再试');
    openForm({ kind: 'basis', start: { accountId, ...more } }, back);
  };
  /** 同一份合同两版同时在用、旧的那版收得了的：让它让位。 */
  const closureOf = (line: ContractLine | undefined, version?: string): ClosureTarget | null => {
    const versions = line?.versions ?? [];
    const closable = closableKeys(contractKnownVersions({ contracts: versions }));
    const own = [...versions].filter((v) => !version || v.version === version).sort((a, b) => Date.parse(a.effectiveStartsAt) - Date.parse(b.effectiveStartsAt));
    const row = own.find((v) => closable.has(closureKeyOf(v)));
    return row ? closureTargetOf('CUSTOMER_CONTRACT', '客户合同', row) : null;
  };
  /** 账户停用了：它的合同只看，不再续、不再出新版。 */
  const retired = (line: ContractLine) => cover?.accounts.get(line.accountId)?.state === 'stopped';
  const contractNext = (line: ContractLine): NextStep | null => {
    const { draft, record } = line;
    if (draft && draft.status !== 'APPROVED') return mayApprove ? { label: '去审批', title: `${draft.objectId} ${draft.version}，批准并发布以后才算数`, run: () => leave(() => go(pendingPublicationsHash(draft.objectId))) } : null;
    if (!mayWrite) return null;
    if (draft) return readyToPublish({ status: draft.status, startsAt: draft.effectiveStartsAt }, Date.now()) ? { label: '发布', title: `${draft.objectId} ${draft.version} 批过了，发布以后才算数`, run: () => openForm({ kind: 'contract', start: { on: 'publish', record: draft } }) } : null;
    if (line.state === 'clash') {
      const target = closureOf(line);
      return target && { label: '旧版让位', title: `${target.version} 收尾以后只剩新的那一版`, run: () => leave(() => setClosing(target)) };
    }
    if (line.state === 'ending' && record && !retired(line)) return { label: '续签', title: line.why, run: () => void amend(record, true) };
    return null;
  };
  const accountNext = (node: AccountNode): NextStep | null => {
    if (node.state === 'gap') {
      const lacking = node.groups.filter((g) => !g.ready);
      const missing = [...new Set(lacking.flatMap((g) => g.results[0].missing))];
      const clashing = [...new Set(lacking.flatMap((g) => g.results[0].conflicting))];
      const at = contractFor(node, node.basis?.version.scope)?.key ?? '';
      // 只差一样、又不是合同的，直接送到那一册；差几样的先打开这一户逐条看。
      const only = missing.length + clashing.length === 1 ? (missing[0] ?? clashing[0]) : '';
      const to = only && (clashing.length ? basisBookAt(only, at) : mayWrite ? basisAddAt(only, at) : '');
      if (to) return { label: clashing.length ? '去看' : only === 'SETTLEMENT_POLICY' ? '定怎么结' : '去补', title: clashing.length ? `${basisName(only)}同时有两份在用，留一份` : `缺${basisName(only)}，去登一份`, run: () => leave(() => go(to)) };
      return { label: '看差什么', title: node.why, run: () => show('account:' + node.key) };
    }
    if (!mayWrite) return null;
    if (node.state === 'contract' && !node.contracts.some((l) => l.state === 'later' || l.state === 'pending')) return { label: '签合同', title: node.why, run: () => sign(node.key) };
    if (node.state === 'basis') return { label: '登接单依据', title: '合同签了，还要登接单依据，接单时才找得到', run: () => basisOf(node.key) };
    return null;
  };
  const nextOf = (row: CustomerRow): NextStep | null => {
    if (row.kind === 'contract') return contractNext(row.line);
    if (row.kind === 'account') return accountNext(row.node);
    if (row.kind === 'basis') return null;
    return mayWrite && row.customer.step === 'account' ? { label: '开账户', title: '开了客户账户，才能签合同、下单', run: () => openAccount([row.customer.id]) } : null;
  };

  // ── 办完了 ──
  const landed = (title: string, message: string, row: string, side: string | null) => {
    addToast({ type: 'success', title, message });
    const back = compose?.back;
    settle();
    setReloadKey((n) => n + 1);
    setTaskOnly('');
    setSelectedText(null);
    setBasisVersion(undefined);
    setArrived({ row, side, before: cover });
    if (back) tabReturn.returnTo(back);
  };
  const contractDone = (job: RuleJob, stopped?: { left: number }) => {
    const renewed = compose?.kind === 'contract' && compose.start.on === 'amend';
    const { said, next } = doneWords([job], { unit: '份', live: renewed ? '怎么结是照着上一版定的，接着到结算政策里照上一版再定一次' : '接着登接单依据、定怎么结' });
    const title = `合同 ${job.objectId} ${job.version}：${said || '没有办'}`;
    if (stopped) {
      setReloadKey((n) => n + 1);
      return addToast({ type: stopped.left ? 'warning' : 'success', title, message: stopped.left ? '还没办完，在这份合同那一行接着办' : next });
    }
    landed(title, next, 'contract:' + job.objectId, null);
  };
  const basisDone = ({ accountId, version, same }: BasisSaved) =>
    landed(same ? '和登过的一样，没有多出一版' : `${accountId} 的接单依据登好了，第 ${version} 版`, '右边是照它去找的结果', 'account:' + accountId, 'account:' + accountId);
  const accountsDone = (ids: readonly string[]) => landed(ids.length > 1 ? `开好了 ${ids.length} 个账户` : `账户 ${ids[0]} 开好了`, '接着给它签合同', 'account:' + ids[0], null);
  /** 不办了：从别的页带过来的回那一页去。 */
  const quit = () => {
    const back = compose?.back;
    leave(back ? () => tabReturn.returnTo(back) : focusStage);
  };

  // ── 从别的页带着要看的、要办的过来 ──
  const [errand, setErrand] = useState<CustomerAsk | null>(null);
  const ownHash = useOwnHash();
  const keep = (hash: string) => window.history.replaceState(window.history.state, '', hash);
  const readAddress = () => {
    const now = ownHash();
    if (!now) return;
    const [list, ask, word] = [customerListOf(now), customerAskOf(now), hashQueryValue(now, ADDRESS_KEYWORD_PARAM)];
    if (list) setViewOnly('list');
    // 带着别的词过来是找一份合同：原来按「要办的」筛着、收着的层级、停在别的册上，都会把它挡在外面。
    if (word && word !== lastWord.current) {
      setTaskOnly('');
      setClosed(new Set());
      if (!list && view === 'check') setViewOnly('customers');
    }
    lastWord.current = word;
    const at = list ?? (view !== 'list' ? null : word ? 'contracts' : book);
    if (at && at !== book) setBook(at);
    if (ask) setErrand(ask);
    keep(customerPlainHash(now, at));
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);
  useEffect(() => {
    // 刚在别的页开的账户，这几册正在重读：照上一份去找会说没有，填出来的也是旧的。
    if (!errand || !cover || !grant.settled || data.refreshing) return;
    setErrand(null);
    if (!mayWrite) return tell('当前账号只能查看', '要登记或修改，请权限管理员授予登记权限');
    if (errand.open === 'account') return openAccount(errand.customer ? [errand.customer] : [], errand.from);
    if (errand.account && cover.book.records.accounts && !cover.accounts.has(errand.account)) return tell('没有找到这个客户账户', errand.account);
    if (errand.account) setCurrent('account:' + errand.account);
    if (errand.open === 'contract') errand.price ? signPriced(errand.account, errand, errand.from) : sign(errand.account, undefined, errand.from);
    else basisOf(errand.account, { companyId: errand.company }, errand.from);
  }, [errand, cover, grant.settled, mayWrite, data.refreshing]);

  // ── 左边 ──
  const treeScroll = useTabScroll('customers.tree', !!cover && view === 'customers');
  const checkScroll = useTabScroll('customers.check', !!cover && view === 'check');
  const scroll = view === 'check' ? checkScroll : treeScroll;
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  /** 照着办：照一份合同给另一个账户签，照一个账户的接单依据给另一个登。 */
  const follow = (lifted: Lifted, accountId: string) => ('contract' in lifted ? sign(accountId, lifted.contract) : basisOf(accountId, { like: lifted.basis }));
  const drag = useCustomerDrag({ cover: mayWrite ? cover : null, scrollRef: treeScroll.ref, onDrop: follow, onRefuse: (text) => tell('放不到这里', text) });
  const toggle = (row: CustomerRow) => {
    setCurrent(row.key);
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(row.key)) after.add(row.key);
      return after;
    });
  };
  const folds = useMemo(() => customerFolds(shown), [shown]);
  const unfolded = folds.customers.some((key) => !closed.has(key));
  const foldAll = (fold: boolean) => {
    setClosed(fold ? new Set([...folds.customers, ...folds.accounts]) : new Set());
    const row = rows.find((r) => r.key === current);
    if (fold && row) setCurrent('customer:' + row.customer.id);
  };
  const setPhrase = (next: string) => {
    if (!phrase && next) setClosed(new Set());
    onPhrase(next);
  };
  const setTask = (next: CustomerTask | '') => {
    if (next) setClosed(new Set());
    setTaskOnly(next);
  };
  const clear = () => {
    onPhrase('');
    setTaskOnly('');
  };
  const lineSide = (line: ContractLine) => (line.record ? 'contract:' + contractRowKey(line.record) : line.draft ? 'draft:' + draftKey(line.draft) : null);
  const sideFor = (row: CustomerRow | CheckRow | undefined): string | null => (!row || (('kind' in row) && row.kind === 'customer') ? null : 'kind' in row ? (row.kind === 'contract' ? lineSide(row.line) : row.kind === 'basis' ? 'basis:' + row.node.key : row.kind === 'account' ? 'account:' + row.node.key : null) : 'account:' + row.node.key);
  const pick = (row: CustomerRow) => {
    setCurrent(row.key);
    if (row.kind !== 'customer') show(sideFor(row));
    else if (row.open !== undefined) toggle(row);
  };
  const pickCheck = (row: CheckRow) => {
    setCurrent(row.key);
    show(sideFor(row));
  };

  // ── 右栏 ──
  const selected = selectedOf(selectedText);
  const node = selected && (selected.kind === 'account' || selected.kind === 'basis') ? cover?.accounts.get(selected.id) : undefined;
  const at = selected && (selected.kind === 'contract' || selected.kind === 'draft') ? selected.id.lastIndexOf('@') : -1;
  const pickedLine = at > 0 ? cover?.contracts.get(selected!.id.slice(0, at)) : undefined;
  const pickedRecord = selected?.kind === 'contract' ? pickedLine?.versions.find((v) => contractRowKey(v) === selected.id) : undefined;
  const pickedDraft = selected?.kind === 'draft' && pickedLine?.draft && draftKey(pickedLine.draft) === selected.id ? pickedLine.draft : undefined;
  const pickedBasis = selected?.kind === 'basis' && node?.basis ? node : undefined;
  const pickedAccount = selected?.kind === 'account' ? node : undefined;
  const sideOpen = !!cover && (!!compose || !!pickedRecord || !!pickedDraft || !!pickedBasis || !!pickedAccount);
  const pane = useSidePane('customers.split.layout', { open: sideOpen, min: compose ? formMin : sideMin });
  /** 一份合同能做的几件：右栏与菜单同一份。 */
  const revise = (line: ContractLine) => (mayWrite && line.draft?.status === 'PENDING_APPROVAL' ? () => (line.draft!.readable ? openForm({ kind: 'contract', start: { on: 'revise', record: line.draft! } }) : void refill(line.draft!)) : undefined);
  /** 手上这份没有内容的，可能只是那一次没读到：再读一次，真读不出来的才照编号重新填。 */
  const refill = async ({ kind, objectId, version }: PublicationDraftRecord) => {
    const answer = await readPublicationDraft(kind, objectId, version);
    const record = answer.kind === 'outcome' ? answer.body.draft : undefined;
    if (record) openForm({ kind: 'contract', start: { on: 'revise', record } });
    else addToast({ type: 'error', title: '没有读到这份稿', message: '刷新以后再试' });
  };

  // ── 菜单 ──
  const followEntry = (lifted: Lifted, label: string, x: number, y: number): SupplyMenuEntry[] => {
    if (!mayWrite || !drag.able) return [];
    const targets = liveAccounts.flatMap((a): SupplyMenuEntry[] => {
      const verdict = liftVerdict(cover!, lifted, a.key);
      if (!verdict) return [];
      const customer = cover!.customers.find((c) => c.id === a.customerId);
      return [{ icon: WalletCards, label: `${customer?.short ?? a.customerId} · ${a.key}`, issue: verdict.tone === 'no' ? verdict.text : undefined, run: () => follow(lifted, a.key) }];
    });
    return [{ icon: CopyPlus, label, issue: targets.length ? undefined : '没有别的账户', run: () => setMenu({ x, y, label, entries: targets.slice(0, maxTargets) }) }];
  };
  const entriesOf = (row: CustomerRow, x: number, y: number): SupplyMenuEntry[] => {
    const next = nextOf(row);
    const party: SupplyMenuEntry[] = row.customer.unit ? [{ icon: Users, label: '看往来单位', run: () => leave(() => go(relationshipsOfPartyHash(row.customer.id))) }] : [];
    if (row.kind === 'customer') {
      const { customer } = row;
      const may = mayWrite && customer.unit && customer.step !== 'wait';
      return [
        ...(may ? [{ icon: WalletCards, label: customer.accounts.length ? '再开一个账户' : '开账户', hint: 'A', run: () => openAccount([customer.id]) }, 'separator' as const] : []),
        ...party,
        ...(customer.unit ? [{ icon: Copy, label: '复制客户编码', run: () => copy('客户编码', customer.id) }] : []),
      ];
    }
    if (row.kind === 'account') {
      const { node } = row;
      const open = node.state !== 'stopped';
      return [
        ...(next && !['签合同', '登接单依据'].includes(next.label) ? [{ icon: Eye, label: next.label, run: next.run }] : []),
        ...(mayWrite && open
          ? [
              { icon: FileText, label: '签合同', hint: 'N', run: () => sign(node.key) },
              ...(node.basis === undefined ? [] : [{ icon: ClipboardCheck, label: node.basis ? '改接单依据' : '登接单依据', run: () => basisOf(node.key) }]),
              { icon: PencilLine, label: '更正账户', run: () => openForm({ kind: 'fix', accountId: node.key }) },
              ...(node.account.status === 'EFFECTIVE' ? [{ icon: Truck, label: '登记代送授权', run: () => leave(() => go(newDeliveryHash(node.key))) }] : []),
              'separator' as const,
            ]
          : []),
        { icon: Eye, label: '看详情', run: () => pick(row) },
        ...party,
        { icon: Copy, label: '复制账户编码', run: () => copy('账户编码', node.key) },
      ];
    }
    if (row.kind === 'basis') {
      const { node } = row;
      return [
        ...(mayWrite && node.state !== 'stopped' ? [{ icon: PencilLine, label: '改接单依据', run: () => basisOf(node.key) }] : []),
        ...followEntry({ basis: node.key }, '照着登到别的账户…', x, y),
        ...(mayWrite ? ['separator' as const] : []),
        { icon: Eye, label: '看详情', run: () => pick(row) },
        ...party,
      ];
    }
    const { line } = row;
    const { record, draft } = line;
    const closure = mayWrite ? closureOf(line) : null;
    const change = revise(line);
    return [
      ...(next ? [{ icon: next.label === '发布' ? Send : next.label === '去审批' ? Eye : FileText, label: next.label, run: next.run }] : []),
      ...(change ? [{ icon: PencilLine, label: '改这份审批稿', run: change }] : []),
      ...(mayWrite && record && line.state !== 'gone' && !retired(line) ? [{ icon: PencilLine, label: '签新版本', issue: draft ? '先把没发布的那一份办完' : undefined, run: () => void amend(record) }] : []),
      ...(mayWrite && record && Number.isFinite(line.endsAt) && line.state !== 'ending' && !retired(line) ? [{ icon: History, label: '续签', issue: draft ? '先把没发布的那一份办完' : undefined, run: () => void amend(record, true) }] : []),
      ...(liftable(line) ? followEntry({ contract: line.key }, '照着签给别的账户…', x, y) : []),
      ...(closure && next?.label !== '旧版让位' ? [{ icon: History, label: '收尾…', run: () => leave(() => setClosing(closure)) }] : []),
      ...(mayWrite ? ['separator' as const] : []),
      { icon: Eye, label: '看详情', run: () => pick(row) },
      ...(record ? [{ icon: SquareArrowOutUpRight, label: '整页打开', run: () => leave(() => go(versionObjectHash('party-contracts', record.objectId, record.version))) }] : []),
      ...(draft && next?.label !== '去审批' ? [{ icon: Eye, label: '看审批进度', run: () => leave(() => go(pendingPublicationsHash(draft.objectId))) }] : []),
      ...party,
      { icon: Copy, label: '复制合同编号', run: () => copy('合同编号', line.key) },
    ];
  };
  const openMenu = (row: CustomerRow, x: number, y: number) => {
    setCurrent(row.key);
    const entries = entriesOf(row, x, y);
    while (entries[0] === 'separator') entries.shift();
    if (entries.length) setMenu({ x, y, label: '可以做的事', entries });
  };

  // ── 键盘 ──
  const changeView = (to: View) => {
    setMenu(null);
    setViewOnly(to);
    keep(customerPlainHash(window.location.hash, to === 'list' ? book : null));
  };
  const changeBook = (to: PartyContractsList) => {
    setBook(to);
    keep(customerPlainHash(customerPlainHash(window.location.hash, null), to));
  };
  const row = view === 'customers' ? rows.find((r) => r.key === current) : undefined;
  const checkRow = view === 'check' ? checkRows.find((r) => r.key === current) : undefined;
  /** 光标落在哪个账户上：「签合同」就给它签。 */
  const accountHere = () => {
    const here = checkRow?.node ?? (row && row.kind !== 'customer' ? row.node : undefined) ?? (view === 'list' ? (pickedAccount ?? pickedBasis) : undefined);
    return here && here.state !== 'stopped' ? here.key : '';
  };
  const onKey = (event: KeyboardEvent) => {
    if (!cover || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking || closing) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    // 右栏的输入框里别的键都归输入，只有 Esc 照样是退出。
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]') && !target.closest('[role="listbox"],[role="combobox"],[aria-expanded="true"]'))) return;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    const wanted = views[Number(event.key) - 1];
    if (wanted) return run(() => changeView(wanted.id));
    if (event.key === 'Escape') {
      if (compose) return run(quit);
      if (sideOpen)
        return run(() => {
          show(null);
          focusStage();
        });
      return;
    }
    if (mayWrite && !event.repeat && !event.shiftKey) {
      if (event.key.toLowerCase() === 'n') return run(() => sign(accountHere()));
      if (event.key.toLowerCase() === 'a') return run(() => openAccount(row?.kind === 'customer' && row.customer.unit && row.customer.step !== 'wait' ? [row.customer.id] : []));
    }
    if (view === 'list') return;
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (target?.closest('button,a,input') && (event.key === ' ' || event.key === 'Enter')) return;
    const page = Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 46) - 2);
    if (view === 'check') {
      if (event.key === 'Enter') return checkRow && run(() => pickCheck(checkRow));
      const step = treeStep(checkRows, current, event.key, page);
      if (!step || 'toggle' in step) return;
      return run(() => {
        setCurrent(step.focus);
        focusStage();
        document.getElementById('cc-' + step.focus)?.scrollIntoView({ block: 'nearest' });
        const side = sideFor(checkRows.find((r) => r.key === step.focus));
        if (sideOpen && !compose && side) setSelectedText(side);
      });
    }
    if (event.shiftKey && event.key === 'ArrowRight') return run(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return run(() => foldAll(true));
    if (event.key === 'Enter') return row && run(() => pick(row));
    const step = treeStep(rows, current, event.key, page);
    if (!step) return;
    run(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      focusStage();
      // 右栏开着时跟着光标换；正填着表单时不动它。
      const side = sideFor(rows.find((r) => r.key === step.focus));
      if (sideOpen && !compose && side) {
        setBasisVersion(undefined);
        setSelectedText(side);
      }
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
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) =>
    catalogueViewState<unknown>(answer, 0, data.refresh, { module: moduleInfoById['party-contracts'], endpoint: 'GET /commercial-customer-accounts', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked && stateOf(data.blocked);
  const failure = data.failed && stateOf(data.failed);
  const nobody = !!cover && !cover.customers.length;
  const nothing = view === 'customers' ? !rows.length : view === 'check' && !checkRows.length;
  /** 左边标出哪一行：开着表单时是它在办的那一户，否则是右栏里看着的。 */
  const composing = compose && (compose.kind === 'contract' ? (compose.start.on === 'new' ? (compose.start.accountId ? 'account:' + compose.start.accountId : null) : 'contract:' + compose.start.record.objectId) : compose.kind === 'basis' ? 'account:' + compose.start.accountId : compose.kind === 'fix' || compose.kind === 'place' ? (compose.accountId ? 'account:' + compose.accountId : null) : compose.partyIds.length === 1 ? 'customer:' + compose.partyIds[0] : null);
  const lit = compose ? composing : pickedLine && (pickedRecord || pickedDraft) ? 'contract:' + pickedLine.key : pickedBasis ? 'basis:' + pickedBasis.key : pickedAccount ? 'account:' + pickedAccount.key : null;

  const head = (
    <WorkspaceHead
      title="客户与合同"
      {...{ views, view }}
      onView={changeView}
      search={{
        ref: searchRef,
        value: phrase,
        label: '检索客户与合同',
        title: view === 'list' ? '在这本册里找；检索词换看法时还在' : '客户、账户、合同编号、业务范围、公司都能搜；空格隔开几个词，要同时满足',
        placeholder: view === 'list' ? { contracts: '合同、客户账户或规则包', accounts: '客户或账户编码', keys: '客户、账户或公司主体' }[book] : '客户、账户、合同编号…',
        onChange: setPhrase,
        onQuit: view === 'list' ? undefined : focusStage,
        onDown:
          view !== 'list' && !nothing
            ? () => {
                setCurrent(view === 'check' ? checkRows[0].key : (rows.find((r) => r.kind !== 'customer') ?? rows[0]).key);
                focusStage();
              }
            : undefined,
      }}
      onHelp={() => setHelping(true)}
      refresh={{ run: reread, busy: data.refreshing, failure: failure ? { message: failure.kind === 'error' ? failure.description : undefined } : null }}
    >
      {mayWrite && cover ? (
        <>
          <Button variant="outline" className="type-body" title="给客户开一个下单、对账用的账户（A）" onClick={() => openAccount(row?.kind === 'customer' && row.customer.step === 'account' ? [row.customer.id] : [])}>
            开账户
          </Button>
          <Button variant="default" className={primaryActionClass} title="选一个客户账户，写明业务范围、期限和按什么价收（N）" onClick={() => sign(accountHere())}>
            <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
            签合同
          </Button>
        </>
      ) : null}
    </WorkspaceHead>
  );
  const bar =
    view !== 'list' && cover && !nobody ? (
      <TaskBar
        {...{ tasks, task }}
        onTask={setTask}
        ended={view === 'customers' ? { on: ended, count: hiddenCount, title: '把停用的账户、结束了的合同也列出来', onChange: setEnded } : undefined}
        fold={view === 'customers' && folds.customers.length ? { unfolded, titles: ['只留客户一层（Shift + ←）', '每一层都展开（Shift + →）'], onFold: foldAll } : undefined}
      >
        {data.stale || data.unread || (data.unchecked && !data.stale) ? (
          <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
            <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
            {data.stale ? '没能刷新，显示的是上一次读到的内容' : data.unread ? '有几册没读到，相关的几项暂时说不准' : '这会儿核不了依据齐不齐：没连上，或服务端比页面旧'}
          </span>
        ) : null}
        {mayWrite && cover.loose.length === 1 && cover.loose[0].status === 'PENDING_APPROVAL' ? (
          <button type="button" className={linkClass} onClick={() => void refill(cover.loose[0])}>
            合同稿 {cover.loose[0].objectId} 没读出内容，重新填
          </button>
        ) : cover.loose.length ? (
          <a className={linkClass} href={pendingPublicationsHash(cover.loose.length === 1 ? cover.loose[0].objectId : '')}>
            另有 {cover.loose.length} 份合同稿没读出内容，去看
          </a>
        ) : null}
      </TaskBar>
    ) : null;

  const acts = (of: AccountNode): AccountActs | null => (mayWrite && of.state !== 'stopped' ? { sign: () => sign(of.key), basis: () => basisOf(of.key), fix: () => openForm({ kind: 'fix', accountId: of.key }) } : null);
  /** 快到期的是正用着的那一版；翻着历史里的旧版时不叫续签，它的条款不是现在的。 */
  const renewing = pickedLine?.state === 'ending' && pickedRecord?.version === pickedLine.record?.version;
  const closure = pickedLine && pickedRecord && mayWrite ? closureOf(pickedLine, pickedRecord.version) : null;
  const form = !cover || !compose ? null : compose.kind === 'contract' ? (
    <ContractSheet {...{ cover, onDirty }} start={compose.start} names={directory} onClose={quit} onDone={contractDone} />
  ) : compose.kind === 'place' ? (
    <PricePlaceSheet
      price={compose.priced.price}
      contracts={compose.contracts}
      scopeName={(scope) => directory.scopes.get(scope) ?? scope}
      onPick={(contract) => (contract ? void amend(contract, false, compose.back, compose.priced) : sign(compose.accountId, undefined, compose.back, compose.priced))}
      onClose={quit}
    />
  ) : compose.kind === 'open' ? (
    <OpenAccountSheet {...{ cover, onDirty }} partyIds={compose.partyIds} refresh={data.refresh} onClose={quit} onSaved={accountsDone} onLeft={(ids) => leave(() => landed(`开好了 ${ids.length} 个账户`, '其余的没有开', 'account:' + ids[0], null))} />
  ) : compose.kind === 'fix' && cover.accounts.has(compose.accountId) ? (
    <AccountFixForm {...{ cover, onDirty }} account={cover.accounts.get(compose.accountId)!.account} onClose={quit} onDone={() => landed(`账户 ${compose.accountId} 更正了`, '', 'account:' + compose.accountId, 'account:' + compose.accountId)} onRefresh={data.refresh} />
  ) : compose.kind === 'basis' ? (
    <BasisForm {...{ cover, onDirty }} start={compose.start} onClose={quit} onDone={basisDone} onRefresh={data.refresh} />
  ) : null;
  const side = !cover ? null : form ? (
    <div key={compose!.key} className="flex min-h-0 flex-1 flex-col">
      {form}
    </div>
  ) : pickedRecord && pickedLine ? (
    <ContractVersionPanel
      row={pickedRecord}
      pool={pickedLine.versions}
      columns={contractColumns}
      actions={
        mayWrite ? (
          <>
            {retired(pickedLine) ? null : (
              <Button variant="outline" size="sm" className="type-body" onClick={() => void amend(pickedRecord, renewing)}>
                {renewing ? '续签' : '签新版本'}
              </Button>
            )}
            {closure ? (
              <Button variant="outline" size="sm" className="type-body" onClick={() => setClosing(closure)}>
                收尾…
              </Button>
            ) : null}
          </>
        ) : undefined
      }
      onSelect={(next) => setSelectedText('contract:' + contractRowKey(next))}
      onClose={() => show(null)}
    />
  ) : pickedDraft && pickedLine ? (
    <DraftPanel record={pickedDraft} names={directory} next={contractNext(pickedLine)} onRevise={revise(pickedLine)} onClose={() => show(null)} />
  ) : pickedBasis ? (
    <BasisPanel
      node={pickedBasis}
      version={basisVersion}
      columns={basisColumns}
      {...{ directory, operatorNames, productName }}
      unchecked={data.unchecked}
      onAmend={mayWrite && pickedBasis.state !== 'stopped' ? () => basisOf(pickedBasis.key) : undefined}
      onSign={mayWrite && pickedBasis.state !== 'stopped' ? () => sign(pickedBasis.key) : undefined}
      onVersion={setBasisVersion}
      onClose={() => show(null)}
    />
  ) : pickedAccount ? (
    <AccountPanel
      {...{ cover, scopeName, productName, operatorNames }}
      node={pickedAccount}
      acts={acts(pickedAccount)}
      unchecked={data.unchecked}
      nextOf={contractNext}
      onContract={(line) => show(lineSide(line))}
      onBasis={() => show('basis:' + pickedAccount.key)}
      onClose={() => show(null)}
    />
  ) : null;

  const frame = (parts: WorkbenchHeadParts, filters?: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      <div role="group" aria-label="看哪一本" className="bp-seg type-body">
        {books.map((b) => (
          <button key={b.id} type="button" aria-pressed={book === b.id} onClick={() => changeBook(b.id)}>
            {b.label}
          </button>
        ))}
      </div>
      {filters}
    </ListBar>
  );
  const listProps = { reloadKey, search: phrase, onSearch: onPhrase, aside: sideOpen, frame };
  const selectedIn = (kind: string) => (!compose && selected?.kind === kind ? selected.id : null);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg" data-busy={(data.refreshing && !!cover) || undefined}>
        {head}
        {bar}
        <WorkspaceBody pane={pane} label={compose ? '表单' : '详情'} refreshing={data.refreshing && !!cover} side={side}>
          {data.blocked || !cover ? (
            <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
          ) : view === 'list' ? (
            book === 'contracts' ? (
              <ContractRegister {...listProps} selected={selectedIn('contract')} onOpen={(key) => show(key && 'contract:' + key)} onNew={() => sign()} />
            ) : book === 'accounts' ? (
              <AccountRegister {...listProps} selected={selectedIn('account')} onOpen={(key) => show(key && 'account:' + key)} onNew={() => openAccount()} />
            ) : (
              <BasisRegister {...listProps} {...{ customerOf, directory }} selected={selectedIn('basis')} onOpen={(key) => show(key && 'basis:' + key)} onNew={() => basisOf(liveAccounts.length === 1 ? liveAccounts[0].key : '')} />
            )
          ) : nobody ? (
            <EmptyState
              title="还没有客户"
              description="先在往来单位登记客户，写明它是我们的客户，再回来给它开账户、签合同。"
              action={
                <Button variant="outline" onClick={() => go('#/business-parties')}>
                  去往来单位
                </Button>
              }
            />
          ) : nothing ? (
            view === 'check' && !phrase && !task ? (
              <EmptyState title="还没有客户账户" description="开了账户、签了合同、登了接单依据，这里逐户核对接单要的几样找不找得齐。" />
            ) : (
              <NoResults
                message={view === 'customers' && onlyEnded ? '在用的里面没有匹配的，已结束的里面有' : '没有匹配的客户、账户或合同'}
                search={phrase ? { value: phrase, onChange: onPhrase } : undefined}
                elsewhere={view === 'customers' && onlyEnded ? { label: '看已结束的', onClick: () => setEnded(true) } : undefined}
                onClear={clear}
              />
            )
          ) : view === 'check' ? (
            <CheckTable {...{ kinds, current, productName, stageRef }} rows={checkRows} scroll={checkScroll} selected={compose ? null : (pickedAccount?.key ?? null)} nextOf={(r) => (r.first ? accountNext(r.node) : null)} onPick={pickCheck} />
          ) : (
            <CustomerTree
              {...{ cover, rows, current, mayWrite, drag, stageRef, scopeName, nextOf }}
              scroll={treeScroll}
              count={shown.length}
              width={pane.listWidth}
              selected={lit}
              onPick={pick}
              onToggle={toggle}
              onMenu={openMenu}
            />
          )}
        </WorkspaceBody>
      </div>

      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      <DragCard drag={drag} hint="放到另一个客户账户上，照着办" />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={reread} />
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键和拖动">
          <Help mayWrite={mayWrite} />
        </DialogContent>
      </Dialog>
      {leaving}
    </>
  );
}

function Help({ mayWrite }: { mayWrite: boolean }) {
  return (
    <div className="space-y-5">
      <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
        <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
        {mayWrite ? '快捷键和拖动' : '快捷键'}
      </h2>
      <KeyTable
        title="看"
        lines={[
          ['上下移动', '↑ ↓'],
          ['展开、收起', '→ ←'],
          ['打开这一行', 'Enter'],
          ['全部展开', 'Shift + →'],
          ['全部收起', 'Shift + ←'],
          ['切换几种看法', '1 2 3'],
          ['检索', '/'],
          ['关闭右栏，取消拖动', 'Esc'],
        ]}
      />
      {mayWrite ? (
        <>
          <KeyTable
            title="办"
            lines={[
              ['给光标所在的账户签合同', 'N'],
              ['开客户账户', 'A'],
              ['更多操作', '右键'],
            ]}
          />
          <section>
            <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">在「按客户」里拖动</h3>
            <ul className="space-y-1.5 type-body text-idpxyz-text">
              <li>一份合同放到另一个客户账户上：照它的条款给那个账户签一份</li>
              <li>一个账户的接单依据放到另一个账户上：照着给那个账户登</li>
            </ul>
            <p className="mt-2 type-body text-idpxyz-breadcrumb">松手只打开填好的表单，提交前不会改动任何内容。</p>
          </section>
        </>
      ) : null}
    </div>
  );
}
