import './supplier-workspace.css';
import './party-workspace.css';
import './rule-books.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, CalendarClock, CircleHelp, Copy, CopyPlus, Eye, FileText, History, ListTree, PencilLine, Plus, Rows3, SquareArrowOutUpRight, Users, WalletCards } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import { StateSlot } from '../../templates/state-slot';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useApprovalEntry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import type { CommercialPolicyListResponseBody } from './api';
import { relationshipsOfPartyHash } from './business-parties-address';
import { policyKnownVersions } from './known-versions';
import { contractForAccountHash, resolutionKeyForAccountHash } from './party-contracts-address';
import { dayText, treeStep } from './party-network';
import { DragCard, keysTaken, KeyTable, linkClass, useCopy } from './party-workspace-parts';
import { policyClosureTarget, PolicyRegisters, PolicyVersionPanel } from './PolicyRegisters';
import { rowsOf, type PolicyRow } from './policy-rows';
import { policyKindSources } from './presentation';
import { pendingPublicationsHash, readyToPublish } from './publication-draft-flow';
import { doneWords } from './publication-run';
import type { NameDirectory } from './ref-links';
import type { SettleStart } from './settle-form';
import type { SettleJob } from './settle-run';
import { SettleForm } from './SettleForm';
import {
  copyVerdict,
  coverRows,
  coverTasks,
  foldKeys,
  lacksTerms,
  shownCustomers,
  sourceTerms,
  termKeyOf,
  unpublished,
  type CopySource,
  type Cover,
  type CoverContract,
  type CoverRow,
  type CoverTask,
  type Fee,
} from './settlement-cover';
import { BeforeContracts, ContractPanel } from './SettlementSide';
import { SettlementTree } from './SettlementTree';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from './SupplyMenu';
import { useSettlementCover } from './use-settlement-cover';
import { useSettlementDrag } from './use-settlement-drag';
import { closableKeys, closureKeyOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { versionObjectHash } from './version-object-address';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from './WorkspaceFrame';
import type { NextStep } from './WorkspaceTree';

type View = 'customers' | 'list';
const views: WorkspaceView<View>[] = [
  { id: 'customers', label: '按客户', icon: ListTree, title: '每家客户的每份合同，各项费用怎么结、还差哪几项（1）' },
  { id: 'list', label: '列表', icon: Rows3, title: '一版一行，能排列、筛状态、保存视图（2）' },
];
const sideMin = 400;
const formMin = 480;
const maxTargets = 8;

const go = (hash: string) => {
  window.location.hash = hash;
};
const lively = (c: CoverContract) => !!c.record && (c.stage === 'now' || c.stage === 'later');
/** 这份合同上现在定不了的原因；定得了是空串。 */
const settleIssue = (c: CoverContract) => (c.stage === 'past' ? '这份合同已经结束' : !c.record ? '合同册上查不到这份合同' : '');
const selectedOf = (text: string | null) => {
  const at = text?.indexOf(':') ?? -1;
  return text && at > 0 ? { kind: text.slice(0, at) as 'contract' | 'term', id: text.slice(at + 1) } : null;
};
const rowsFrom = (policies: readonly unknown[], directory: NameDirectory): PolicyRow[] => rowsOf({ outcome: 'COMMERCIAL_POLICIES_LISTED', kind: 'SETTLEMENT_POLICY', policies } as unknown as CommercialPolicyListResponseBody, directory);

/**
 * 结算政策：每家客户的每份合同，各项费用是预付还是账期。「按客户」从客户、合同往下排到一项项费用，缺的、快到期的、两条撞上的
 * 都在那一行上，行尾一枚钮接着办；「列表」是册上逐版一行。两个视图共用一个检索词、一张「定怎么结」表单。
 *
 * 换到别的规则册时整页藏着不卸（`active` 为假）：填了一半的表单、展开到哪都还在。
 */
export function SettlementWorkspace({
  active,
  mayWrite,
  directory,
  asked,
  phrase,
  onPhrase,
}: {
  active: boolean;
  mayWrite: boolean;
  directory: NameDirectory;
  /** 从旧的发布地址进来几次：每来一次打开一张空表单。 */
  asked: number;
  phrase: string;
  onPhrase: (phrase: string) => void;
}) {
  const activeTab = (useWorkspaceTabPanel()?.isActiveTab ?? true) && active;
  const { addToast } = useToast();
  const copy = useCopy();
  const data = useSettlementCover();
  const { cover } = data;
  const mayApprove = useApprovalEntry('/commercial-publication-draft-approvals');
  // 币种名译自名表：读回来时重绘。
  useRefdataNames();

  // ── 看什么 ──
  const [view, setViewOnly] = useTabViewState<View>('settlement.view', 'customers');
  const [task, setTaskOnly] = useTabViewState<CoverTask | ''>('settlement.task', '');
  const [ended, setEnded] = useTabViewState('settlement.ended', false);
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('settlement.closed', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('settlement.row', null, false);
  const [selectedText, setSelectedText] = useTabViewState<string | null>('settlement.selected', null);
  /** `start` 空着：还没有一份合同能定，右栏说清先要办什么。 */
  const [compose, setCompose] = useState<{ start: SettleStart | null; key: number } | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  /** 刚办好的几项：等重读完，把光标挪过去。 */
  const [arrived, setArrived] = useState<{ ids: readonly string[]; before: Cover | null } | null>(null);

  const filter = useMemo(() => ({ phrase, task, ended }), [phrase, task, ended]);
  const shown = useMemo(() => (cover ? shownCustomers(cover, filter, directory.scopes) : []), [cover, filter, directory.scopes]);
  const rows = useMemo(() => coverRows(shown, closed), [shown, closed]);
  const tasks = useMemo(() => (cover ? coverTasks(cover) : []), [cover]);
  /** 藏着的：结束了的合同、不再用的结法。检索时只数对得上的。 */
  const hiddenCount = useMemo(() => {
    if (!cover) return 0;
    const count = (all: boolean) => shownCustomers(cover, { phrase, task: '', ended: all }, directory.scopes).reduce((sum, s) => sum + s.contracts.reduce((n, c) => n + Math.max(1, c.fees.length), 0), 0);
    return count(true) - count(false);
  }, [cover, phrase, directory.scopes]);
  /** 在用的里面一个都对不上，已结束的里面有。按「要办的」筛着时说不准，不说。 */
  const onlyEnded = !task && !ended && hiddenCount > 0;
  const scopeName = useCallback((scope: string) => directory.scopes.get(scope) ?? scope, [directory.scopes]);
  const available = useMemo(() => (cover ? [...cover.contracts.values()].filter(lively) : []), [cover]);
  useEffect(() => {
    if (cover && task && !tasks.some((t) => t.task === task)) setTaskOnly('');
  }, [cover, task, tasks]);
  useEffect(() => {
    if (!arrived || !cover || arrived.before === cover) return;
    setArrived(null);
    const fee = [...cover.fees.values()].find((f) => arrived.ids.some((id) => f.draft?.objectId === id || f.terms.some((t) => t.record.objectId === id)));
    if (!fee) return;
    const contract = cover.contracts.get(fee.contractKey)!;
    setClosed((before) => {
      const after = new Set(before);
      after.delete('customer:' + contract.customerId);
      after.delete('contract:' + contract.key);
      return after;
    });
    setCurrent('fee:' + fee.key);
  }, [arrived, cover]);

  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => setCompose(null));
  const serial = useRef(0);
  const show = (next: string | null) => leave(() => setSelectedText(next));
  const openForm = (start: SettleStart | null) => leave(() => setCompose({ start, key: (serial.current += 1) }));
  const tell = (title: string, message: string) => addToast({ type: 'info', title, message });

  // ── 要办的事 ──
  const settleNew = (contract?: CoverContract, feeKey?: string) => {
    const issue = contract && settleIssue(contract);
    if (issue) tell('现在不能定怎么结', issue);
    else if (!available.length) openForm(null);
    else openForm({ kind: 'new', contractKey: contract?.key ?? (available.length === 1 ? available[0].key : ''), feeKey });
  };
  const amend = (contract: CoverContract, fees: readonly Fee[], renew = false) => {
    const issue = settleIssue(contract);
    if (issue) tell(renew ? '现在不能续期' : '现在不能改结法', issue);
    else if (fees.some((f) => f.draft)) tell('已经有一份在审批', `先把 ${fees.find((f) => f.draft)!.draft!.objectId} ${fees.find((f) => f.draft)!.draft!.version} 批准发布，或者改那一份`);
    else openForm({ kind: renew ? 'renew' : 'amend', feeKeys: fees.map((f) => f.key) });
  };
  const amendFeeOf = (objectId: string, version: string) => {
    const fee = [...(cover?.fees.values() ?? [])].find((f) => f.terms.some((t) => t.key === termKeyOf({ objectId, version })));
    const contract = fee && cover!.contracts.get(fee.contractKey);
    if (fee && contract) amend(contract, [fee], fee.state === 'over' || fee.state === 'ending');
    else tell('现在不能改结法', cover ? '合同册上查不到它的合同' : '几册还没读完，稍后再试');
  };
  /** 同一编号两版同时有效、旧的那版收得了的：让它让位。 */
  const closureOf = (fee: Fee | undefined, key?: string): ClosureTarget | null => {
    const terms = fee?.terms ?? [];
    const own = key ? terms.filter((t) => t.key === key) : terms.filter((t) => t.stage !== 'past').sort((a, b) => a.startsAt - b.startsAt);
    const closable = closableKeys(policyKnownVersions({ outcome: 'COMMERCIAL_POLICIES_LISTED', kind: 'SETTLEMENT_POLICY', policies: terms.map((t) => t.record) } as unknown as CommercialPolicyListResponseBody));
    for (const t of own) {
      const target = policyClosureTarget({ kind: 'SETTLEMENT_POLICY', record: t.record });
      if (target && closable.has(closureKeyOf(target))) return target;
    }
    return null;
  };
  const basisHash = (c: CoverContract) => resolutionKeyForAccountHash(c.accountId, c.fees.find((f) => f.legalEntity)?.legalEntity, 'commercial-policies');
  const feeNext = (contract: CoverContract, fee: Fee): NextStep | null => {
    const { draft } = fee;
    if (draft && draft.status !== 'APPROVED') return mayApprove ? { label: '去审批', title: `${draft.objectId} ${draft.version}，批准并发布以后才算数`, run: () => leave(() => go(pendingPublicationsHash(draft.objectId))) } : null;
    if (!mayWrite || !contract.record) return null;
    if (draft) return readyToPublish(draft, Date.now()) ? { label: '发布', title: `${draft.objectId} ${draft.version} 批过了，发布以后才算数`, run: () => openForm({ kind: 'publish', feeKey: fee.key }) } : null;
    if (contract.stage === 'past') return null;
    if (fee.state === 'missing') return fee.carry ? { label: '照上一版', title: `合同上一版怎么结，这一版还怎么结：${fee.why}`, run: () => settleNew(contract, fee.key) } : { label: '定怎么结', title: fee.why, run: () => settleNew(contract, fee.key) };
    if (fee.state === 'over' || fee.state === 'ending') return { label: '续期', title: fee.why, run: () => amend(contract, [fee], true) };
    if (fee.state === 'clash') {
      const target = closureOf(fee);
      return target && { label: '旧版让位', title: `${target.version} 收尾以后只剩新的那一版`, run: () => leave(() => setClosing(target)) };
    }
    return null;
  };
  const nextOf = (row: CoverRow): NextStep | null => {
    if (row.kind === 'fee') return feeNext(row.contract, row.fee);
    if (!mayWrite) return null;
    if (row.kind === 'customer') {
      const { step, id, accounts } = row.customer;
      if (step === 'account') return { label: '开账户', title: '到往来单位给它开客户账户', run: () => leave(() => go(relationshipsOfPartyHash(id))) };
      if (step === 'contract') return { label: '签合同', title: '到客户与合同给它签一份', run: () => leave(() => go(contractForAccountHash(accounts[0].accountId, 'commercial-policies'))) };
      return null;
    }
    const { contract } = row;
    if (settleIssue(contract)) return null;
    const missing = contract.fees.filter((f) => f.state === 'missing');
    if (!contract.fees.some((f) => f.state !== 'gone')) return { label: '定怎么结', title: '这份合同一项都还没定', run: () => settleNew(contract) };
    // 展开着只缺一项时，那一项自己的行上就有。
    if (missing.length > (row.open ? 1 : 0)) {
      const carried = missing.every((f) => f.carry);
      const label = carried ? (missing.length > 1 ? '都照上一版' : '照上一版') : missing.length > 1 ? '一起定' : '定怎么结';
      return { label, title: missing.map((f) => f.chargeScope).join('、') + '还没定', run: () => settleNew(contract) };
    }
    if (!lacksTerms(contract) && !unpublished(contract) && contract.basis?.length === 0 && contract.accountId) return { label: '登接单依据', title: '怎么结定好了，还要登接单依据，接单时才知道按哪份合同', run: () => leave(() => go(basisHash(contract))) };
    return null;
  };
  const onDone = (jobs: readonly SettleJob[], closed?: { left: number }) => {
    const { said, next } = doneWords(jobs, { unit: '项', live: '接单就按它结' });
    if (closed?.left) {
      const half = jobs.filter((j) => j.stage === 'published').map((j) => `${j.objectId} ${j.version} 发布了，旧版还没让位`);
      addToast({ type: half.length ? 'warning' : 'info', title: '停下了', message: [said && '已经' + said, ...half].filter(Boolean).join('；') + (said || half.length ? '，其余的没有办' : '一项都没有办') });
      return;
    }
    addToast({ type: 'success', title: said, message: next });
    // 表单早就关了，右边说不定已经换成别的，不去动它。
    if (closed) return;
    settle();
    if (view === 'customers') setSelectedText(null);
    setTaskOnly('');
    setArrived({ ids: jobs.map((j) => j.objectId), before: cover });
  };

  // ── 旧的发布地址 ──
  const answeredAsk = useRef(0);
  useEffect(() => {
    if (!cover || !mayWrite || asked <= answeredAsk.current) return;
    answeredAsk.current = asked;
    settleNew();
  }, [asked, cover, mayWrite]);

  // ── 左边 ──
  const scroll = useTabScroll('settlement.tree', !!cover && view === 'customers');
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const drag = useSettlementDrag({
    cover: mayWrite ? cover : null,
    scrollRef: scroll.ref,
    onCopy: (contractKey, verdict) => openForm({ kind: 'new', contractKey, terms: verdict.terms }),
    onRefuse: (text) => tell('放不到这里', text),
  });
  const toggle = (row: CoverRow) => {
    setCurrent(row.key);
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(row.key)) after.add(row.key);
      return after;
    });
  };
  const folds = useMemo(() => foldKeys(shown), [shown]);
  const unfolded = folds.customers.some((key) => !closed.has(key));
  const foldAll = (fold: boolean) => {
    setClosed(fold ? new Set([...folds.customers, ...folds.contracts]) : new Set());
    const row = rows.find((r) => r.key === current);
    if (fold && row) setCurrent('customer:' + row.customer.id);
  };
  const setPhrase = (next: string) => {
    if (!phrase && next) setClosed(new Set());
    onPhrase(next);
  };
  const setTask = (next: CoverTask | '') => {
    if (next) setClosed(new Set());
    setTaskOnly(next);
  };
  const clear = () => {
    onPhrase('');
    setTaskOnly('');
  };
  /** 右栏该给这一行看什么；客户那一行没有。 */
  const sideFor = (row: CoverRow | undefined): string | null => (!row || row.kind === 'customer' ? null : row.kind === 'fee' && row.fee.term ? 'term:' + row.fee.term.key : 'contract:' + row.contract.key);
  const pick = (row: CoverRow) => {
    setCurrent(row.key);
    if (row.kind === 'customer') {
      if (row.open !== undefined) toggle(row);
    } else if (row.kind === 'fee' && row.fee.state === 'missing' && mayWrite && !settleIssue(row.contract)) settleNew(row.contract, row.fee.key);
    else show(sideFor(row));
  };

  // ── 右栏 ──
  const selected = selectedOf(selectedText);
  const picked = view === 'customers' && selected?.kind === 'contract' ? cover?.contracts.get(selected.id) : undefined;
  const pickedFee = view === 'customers' && selected?.kind === 'term' ? [...(cover?.fees.values() ?? [])].find((f) => f.terms.some((t) => t.key === selected.id)) : undefined;
  const sideOpen = !!cover && (!!compose || !!picked || !!pickedFee);
  const pane = useSidePane('settlement.split.layout', { open: sideOpen, min: compose ? formMin : sideMin });

  // ── 菜单 ──
  const targetsOf = (source: CopySource): SupplyMenuEntry[] =>
    available.flatMap((c) => {
      const verdict = copyVerdict(cover!, source, c.key);
      if (!verdict) return [];
      const customer = cover!.customers.find((k) => k.id === c.customerId);
      return [{ icon: FileText, label: `${customer?.short ?? c.customerId} · ${c.objectId} ${c.version}`, issue: verdict.terms ? undefined : verdict.text, run: () => openForm({ kind: 'new', contractKey: c.key, terms: verdict.terms }) }];
    });
  const copyEntry = (source: CopySource, x: number, y: number): SupplyMenuEntry[] => {
    if (!mayWrite || !sourceTerms(cover!, source).length) return [];
    const targets = targetsOf(source);
    // 定得了的排前面；还是太多就只列头几份，别的拖过去。
    const listed = [...targets.filter((t) => t !== 'separator' && !t.issue), ...targets.filter((t) => t !== 'separator' && t.issue)].slice(0, maxTargets);
    return [{ icon: CopyPlus, label: '照着定到别的合同…', issue: listed.length ? undefined : '没有别的合同', run: () => setMenu({ x, y, label: '照着定到哪份合同', entries: listed }) }];
  };
  const entriesOf = (row: CoverRow, x: number, y: number): SupplyMenuEntry[] => {
    const next = nextOf(row);
    const party = (id: string): SupplyMenuEntry[] => (id && cover!.customers.find((c) => c.id === id)?.unit ? [{ icon: Users, label: '看往来单位', run: () => leave(() => go(relationshipsOfPartyHash(id))) }] : []);
    if (row.kind === 'customer') {
      const { customer } = row;
      return [
        ...(next ? [{ icon: FileText, label: next.label, run: next.run }, 'separator' as const] : []),
        ...party(customer.id),
        ...(customer.unit ? [{ icon: Copy, label: '复制客户编码', run: () => copy('客户编码', customer.id) }] : []),
      ];
    }
    const { contract } = row;
    const about: SupplyMenuEntry[] = [
      ...(contract.record ? [{ icon: SquareArrowOutUpRight, label: '打开这份合同', run: () => leave(() => go(versionObjectHash('party-contracts', contract.objectId, contract.version))) }] : []),
      ...party(contract.customerId),
    ];
    if (row.kind === 'contract') {
      const issue = settleIssue(contract);
      return [
        ...(mayWrite ? [{ icon: WalletCards, label: next?.label && next.label !== '登接单依据' ? next.label : '再定一项费用', hint: 'N', issue: issue || undefined, run: next && next.label !== '登接单依据' ? next.run : () => settleNew(contract) }] : []),
        ...copyEntry({ contractKey: contract.key }, x, y),
        ...(mayWrite && contract.accountId && contract.basis?.length === 0 ? [{ icon: FileText, label: '登接单依据', run: () => leave(() => go(basisHash(contract))) }] : []),
        ...(mayWrite ? ['separator' as const] : []),
        { icon: Eye, label: '看各项怎么结', run: () => pick(row) },
        ...about,
        { icon: Copy, label: '复制合同编号', run: () => copy('合同编号', contract.objectId) },
      ];
    }
    const { fee } = row;
    const { term, draft } = fee;
    const closure = mayWrite ? closureOf(fee, term?.key) : null;
    const issue = settleIssue(contract) || (draft ? '先把审批里的那一份办完' : '');
    const settled = !!term && fee.state !== 'missing';
    return [
      ...(next && !(settled && next.label === '续期') ? [{ icon: next.label === '去审批' ? Eye : WalletCards, label: next.label, run: next.run }] : []),
      ...(mayWrite && settled ? [{ icon: PencilLine, label: '改结法', issue: issue || undefined, run: () => amend(contract, [fee]) }] : []),
      ...(mayWrite && settled && term.endsAt < contract.endsAt ? [{ icon: CalendarClock, label: '续期', issue: issue || undefined, run: () => amend(contract, [fee], true) }] : []),
      ...(mayWrite && draft?.body && draft.status === 'PENDING_APPROVAL' ? [{ icon: PencilLine, label: '改这份审批稿', issue: contract.record ? undefined : '合同册上查不到这份合同', run: () => openForm({ kind: 'revise', feeKey: fee.key }) }] : []),
      ...copyEntry({ contractKey: contract.key, feeKey: fee.key }, x, y),
      ...(closure && next?.label !== '旧版让位' ? [{ icon: History, label: '收尾…', run: () => leave(() => setClosing(closure)) }] : []),
      ...(mayWrite ? ['separator' as const] : []),
      ...(term
        ? [
            { icon: Eye, label: '看详情', run: () => show('term:' + term.key) },
            { icon: SquareArrowOutUpRight, label: '整页打开', run: () => leave(() => go(versionObjectHash('commercial-policies', term.record.objectId, term.record.version, { register: 'SETTLEMENT_POLICY' }))) },
          ]
        : []),
      ...(draft && next?.label !== '去审批' ? [{ icon: Eye, label: '看审批稿', run: () => leave(() => go(pendingPublicationsHash(draft.objectId))) }] : []),
      ...(row.kind === 'fee' ? row.fee.rivals : []).map((d) => ({ icon: Eye, label: `看另一份审批稿 ${d.objectId} ${d.version}`, run: () => leave(() => go(pendingPublicationsHash(d.objectId))) })),
      ...about,
      ...(term ?? draft ? [{ icon: Copy, label: '复制政策编号', run: () => copy('政策编号', term?.record.objectId ?? draft!.objectId) }] : []),
    ];
  };
  const openMenu = (row: CoverRow, x: number, y: number) => {
    setCurrent(row.key);
    const entries = entriesOf(row, x, y);
    while (entries[0] === 'separator') entries.shift();
    if (entries.length) setMenu({ x, y, label: '可以做的事', entries });
  };

  // ── 键盘 ──
  const changeView = (to: View) => {
    setMenu(null);
    setViewOnly(to);
  };
  const row = rows.find((r) => r.key === current);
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
      if (compose || (view === 'customers' && sideOpen))
        return run(() =>
          leave(() => {
            if (!compose) setSelectedText(null);
            focusStage();
          }),
        );
      return;
    }
    if (mayWrite && !event.repeat && !event.shiftKey && event.key.toLowerCase() === 'n') {
      const at = view === 'customers' && row && row.kind !== 'customer' && !settleIssue(row.contract) ? row.contract : undefined;
      return run(() => settleNew(at));
    }
    if (view !== 'customers') return;
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (target?.closest('button,a,input') && (event.key === ' ' || event.key === 'Enter')) return;
    if (event.shiftKey && event.key === 'ArrowRight') return run(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return run(() => foldAll(true));
    if (event.key === 'Enter') return row && run(() => pick(row));
    const page = Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 44) - 2);
    const step = treeStep(rows, current, event.key, page);
    if (!step) return;
    run(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      focusStage();
      // 右栏开着时跟着光标换；正填着表单时不动它。
      const side = sideFor(rows.find((r) => r.key === step.focus));
      if (sideOpen && !compose && side) setSelectedText(side);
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
    catalogueViewState<unknown>(answer, 0, data.refresh, { module: moduleInfoById['commercial-policies'], endpoint: 'GET /commercial-policies?kind=SETTLEMENT_POLICY', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked && stateOf(data.blocked);
  const failure = data.failed && stateOf(data.failed);
  const { start } = compose ?? {};
  const startFee = start && ('feeKeys' in start ? start.feeKeys[0] : start.feeKey);
  /** 左边标出哪一行：开着表单时是它要定的那一项，否则是右栏里看着的。 */
  const lit = compose ? (startFee ? 'fee:' + startFee : start?.kind === 'new' ? 'contract:' + start.contractKey : null) : picked ? 'contract:' + picked.key : pickedFee ? 'fee:' + pickedFee.key : null;
  const nothing = view === 'customers' && !rows.length;
  const nobody = !!cover && !cover.customers.length;

  const head = (
    <WorkspaceHead
      title="结算政策"
      hint={policyKindSources.SETTLEMENT_POLICY}
      {...{ views, view }}
      onView={changeView}
      search={{
        ref: searchRef,
        value: phrase,
        label: '检索结算政策',
        title: view === 'customers' ? '客户、合同、账户、费用、币种、公司、政策编号都能搜；空格隔开几个词，要同时满足' : '编号、版本和引用的公司、单位、合同',
        placeholder: view === 'customers' ? '客户、合同、费用、政策编号…' : '编号、版本或引用',
        onChange: setPhrase,
        onQuit: view === 'customers' ? focusStage : undefined,
        onDown:
          view === 'customers' && !nothing
            ? () => {
                setCurrent((rows.find((r) => r.kind === 'fee') ?? rows[0]).key);
                focusStage();
              }
            : undefined,
      }}
      onHelp={() => setHelping(true)}
      refresh={{
        run: () => {
          data.refresh();
          setReloadKey((n) => n + 1);
        },
        busy: data.refreshing,
        failure: failure ? { message: failure.kind === 'error' ? failure.description : undefined } : null,
      }}
    >
      {mayWrite && cover ? (
        <Button variant="default" className={primaryActionClass} title="选一份合同，写明每项费用是预付还是账期（N）" onClick={() => settleNew(view === 'customers' && row && row.kind !== 'customer' && !settleIssue(row.contract) ? row.contract : undefined)}>
          <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
          定怎么结
        </Button>
      ) : null}
    </WorkspaceHead>
  );
  const bar =
    view === 'customers' && cover && !nobody ? (
      <TaskBar
        {...{ tasks, task }}
        onTask={setTask}
        ended={{ on: ended, count: hiddenCount, title: '把结束了的合同、不再用的结法也列出来', onChange: setEnded }}
        fold={folds.customers.length ? { unfolded, titles: ['只留客户一层（Shift + ←）', '每一层都展开（Shift + →）'], onFold: foldAll } : undefined}
      >
        {data.stale || data.unread ? (
          <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
            <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
            {data.stale ? '没能刷新，显示的是上一次读到的内容' : '有几册没读到，相关的几项暂时说不准'}
          </span>
        ) : null}
        {cover.loose.length ? (
          <a className={linkClass} href={pendingPublicationsHash(cover.loose.length === 1 ? cover.loose[0].objectId : '')}>
            另有 {cover.loose.length} 份审批稿没读出内容，去看
          </a>
        ) : null}
      </TaskBar>
    ) : null;

  const pool = pickedFee && data.policies ? rowsFrom(data.policies.filter((p) => pickedFee.terms.some((t) => t.record.objectId === p.objectId)), directory) : [];
  const versionRow = pool.find((r) => r.key === 'settlement:' + selected?.id);
  const closure = pickedFee && mayWrite ? closureOf(pickedFee, selected?.id) : null;
  const pickedContract = pickedFee && cover?.contracts.get(pickedFee.contractKey);
  const renewing = pickedFee?.state === 'over' || pickedFee?.state === 'ending';
  const side = !cover ? null : compose ? (
    <div key={compose.key} className="flex min-h-0 flex-1 flex-col">
      {compose.start ? (
        <SettleForm {...{ cover, scopeName, onDirty, onDone }} start={compose.start} onClose={() => leave(focusStage)} onStart={openForm} />
      ) : (
        <BeforeContracts cover={cover} nextOf={nextOf} onClose={() => leave(focusStage)} />
      )}
    </div>
  ) : picked ? (
    <ContractPanel
      {...{ cover, mayWrite, scopeName }}
      contract={picked}
      nextOf={(fee) => feeNext(picked, fee)}
      onFee={(fee) => {
        setCurrent('fee:' + fee.key);
        setSelectedText('term:' + fee.term!.key);
      }}
      onSettle={mayWrite && !settleIssue(picked) && lacksTerms(picked) && !picked.fees.some((f) => f.state === 'over') ? () => settleNew(picked) : undefined}
      onClose={() => show(null)}
    />
  ) : versionRow ? (
    <PolicyVersionPanel
      kind="SETTLEMENT_POLICY"
      {...{ pool, directory }}
      row={versionRow}
      withStatus={cover.standing}
      actions={
        mayWrite && pickedContract ? (
          <>
            {settleIssue(pickedContract) ? null : (
              <Button variant="outline" size="sm" className="type-body" onClick={() => amend(pickedContract, [pickedFee!], renewing)}>
                {renewing ? '续期' : '改结法'}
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
      onSelect={(next) => setSelectedText('term:' + next.key.slice('settlement:'.length))}
      onClose={() => show(null)}
    />
  ) : null;

  return (
    <>
      <div className={'min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (active ? 'flex' : 'hidden')} data-busy={(data.refreshing && !!cover) || undefined}>
        {head}
        {bar}
        <WorkspaceBody pane={pane} label={compose ? '表单' : '详情'} refreshing={data.refreshing && !!cover} side={side}>
          {data.blocked || !cover ? (
            <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
          ) : view === 'list' ? (
            active ? (
              <PolicyRegisters
                openLabel="定怎么结"
                kind="SETTLEMENT_POLICY"
                {...{ reloadKey, directory }}
                search={phrase}
                onSearch={onPhrase}
                aside={!!compose}
                frame={(parts, filters) => (
                  <ListBar parts={parts} input={searchRef}>
                    {filters}
                  </ListBar>
                )}
                newVersionLabel="改结法"
                onStartNewVersion={(source) => amendFeeOf(source.record.objectId, source.record.version)}
                onOpenPublish={() => settleNew()}
              />
            ) : null
          ) : nobody ? (
            <EmptyState
              title="还没有客户"
              description="怎么结是照客户合同定的：先登记客户、开客户账户、签合同，再回来定每项费用预付还是账期。"
              action={
                <Button variant="outline" onClick={() => go('#/business-parties')}>
                  去往来单位
                </Button>
              }
            />
          ) : nothing ? (
            <NoResults
              message={onlyEnded ? '在用的里面没有匹配的，已结束的里面有' : '没有匹配的客户或合同'}
              search={phrase ? { value: phrase, onChange: onPhrase } : undefined}
              elsewhere={onlyEnded ? { label: '看已结束的', onClick: () => setEnded(true) } : undefined}
              onClear={clear}
            />
          ) : (
            <SettlementTree
              {...{ cover, rows, current, mayWrite, drag, scroll, stageRef, scopeName, nextOf }}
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
      <DragCard drag={drag} hint="放到另一份合同上，照着定" />
      <VersionClosureDialog
        target={closing}
        onClose={() => setClosing(null)}
        onClosed={() => {
          data.refresh();
          setReloadKey((n) => n + 1);
        }}
      />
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
        title="在「按客户」里"
        lines={[
          ['上下移动', '↑ ↓'],
          ['展开、收起', '→ ←'],
          ['打开这一行', 'Enter'],
          ['全部展开', 'Shift + →'],
          ['全部收起', 'Shift + ←'],
          ['切换两个视图', '1 2'],
          ['检索', '/'],
          ['关闭右栏，取消拖动', 'Esc'],
        ]}
      />
      {mayWrite ? (
        <>
          <KeyTable
            title="对光标所在的一行"
            lines={[
              ['定怎么结', 'N'],
              ['更多操作', '右键'],
            ]}
          />
          <section>
            <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">拖动</h3>
            <ul className="space-y-1.5 type-body text-idpxyz-text">
              <li>一项费用放到另一份合同上：那份合同照着定这一项</li>
              <li>整份合同放到另一份合同上：还没定的几项都照着定，已经定过的不动</li>
            </ul>
            <p className="mt-2 type-body text-idpxyz-breadcrumb">松手只打开填好的表单，提交前不会改动任何内容。</p>
          </section>
        </>
      ) : null}
    </div>
  );
}
