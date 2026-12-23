import './supplier-workspace.css';
import './party-workspace.css';
import './rule-books.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, CircleHelp, Copy, Eye, PencilLine, Send } from 'lucide-react';
import { Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { useApprovalEntry, useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { draftCode, draftHomeHash, draftKeyOf, nextWaiting, productPublishHash, queueRows, queueSections, stageKey, type QueueRow, type Standing } from './approval-queue';
import { ApprovalRuleBadge } from './ApprovalRuleBadge';
import { ApprovalTree } from './ApprovalTree';
import { ContractPublish } from './ContractSheet';
import type { KnownVersion } from './known-versions';
import { treeStep } from './party-network';
import { keysTaken, KeyTable, useCopy } from './party-workspace-parts';
import { PendingDraftPanel } from './PendingDraftPanel';
import { personOf } from './pending-publications';
import { readPublicationDraft, type PublicationDraftRecord } from './publication-draft-api';
import { doneWords } from './publication-run';
import { publicationKindLabels } from './publication-summary';
import { everyKnownVersion } from './published-versions';
import { useCommercialNameDirectory } from './RefLink';
import { RulePublishSheet, type RuleJob } from './RuleSheet';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from './SupplyMenu';
import { useApprover } from './use-approver';
import { everyAccount, useKept } from './use-party-network';
import { everyOpenDraft } from './whole-register';
import { useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead } from './WorkspaceFrame';
import type { NextStep } from './WorkspaceTree';

const go = (hash: string) => {
  window.location.hash = hash;
};

/**
 * 审批与发布：各页交上来、还没发布的改动，按此刻轮到谁排。点开一份，右栏把它写了什么、和上一版差在哪摆出来，当场批准或退回；
 * 批过的在这里发布，旧版跟着让位。改内容回原来填它的那一页。
 */
export function PendingPublicationsPage() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { addToast } = useToast();
  const copy = useCopy();
  const directory = useCommercialNameDirectory();
  const accounts = useKept(everyAccount);
  /** 合同只写着账户编码，批的人认的是哪家客户。 */
  const names = useMemo(() => ({ ...directory, accounts: new Map((accounts.body ?? []).map((a) => [a.accountId, directory.parties.get(a.customerPartyId) ?? a.customerPartyId])) }), [directory, accounts.body]);
  const operators = useOperatorNames();
  const mayApprove = useApprovalEntry('/commercial-publication-draft-approvals');
  const mayWrite = useMayWriteRegistry();
  const approver = useApprover();
  const { me, distinct } = approver;
  const drafts = useKept(everyOpenDraft);
  // 币种名译自名表：读回来时重绘。
  useRefdataNames();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);

  const [phrase, setPhrase] = useAddressKeyword();
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('pending-publications.closed', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('pending-publications.row', null, false);
  const [selected, setSelected] = useTabViewState<string | null>('pending-publications.selected', null);
  /** 正要发布的那一份，和同一个编号在用的各版。 */
  const [compose, setCompose] = useState<{ record: PublicationDraftRecord; known: KnownVersion[]; key: number } | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [turns, setTurns] = useState(0);
  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => setCompose(null));
  const show = (key: string | null) => leave(() => setSelected(key));

  const standing = useMemo((): Standing => ({ me, mayApprove, mayWrite, distinct, now: Math.max(now, Date.now()) }), [me, mayApprove, mayWrite, distinct, now]);
  const person = useCallback((reference: string) => personOf(reference, operators), [operators]);
  // 是谁、规则是什么没问清以前分不出轮到谁，先不摆，免得几行跳来跳去。
  const ready = drafts.body !== null && approver.ready;
  const all = drafts.body ?? [];
  const sections = useMemo(() => (ready ? queueSections(drafts.body!, standing, { phrase, names, person }) : []), [ready, drafts.body, standing, phrase, names, person]);
  const rows = useMemo(() => queueRows(sections, closed), [sections, closed]);
  const row = rows.find((r) => r.key === current);
  const waiting = sections.find((s) => s.stage === 'approve')?.drafts ?? [];
  const at = waiting.findIndex((d) => draftKeyOf(d) === selected);
  /** 眼前这份在等我批的里面排第几：批完它就不在里面了，接着批的是排在它后面的那一份。 */
  const place = useRef(0);
  if (at >= 0) place.current = at;
  const following = nextWaiting(waiting, selected, at >= 0 ? at : place.current);

  // 从别的页带着编号过来，只对得上一份的直接打开。同事刚交的可能还不在手上这份列表里：对不上先重读一次，再说有没有。
  const landed = useRef('');
  const [seeking, setSeeking] = useState('');
  useEffect(() => {
    if (!ready || !phrase || landed.current === phrase || (seeking === phrase && drafts.query.fetching)) return;
    const own = all.filter((d) => d.objectId === phrase.trim());
    if (!own.length && seeking !== phrase) {
      setSeeking(phrase);
      return drafts.query.retry();
    }
    landed.current = phrase;
    setSeeking('');
    if (own.length === 1 && !compose) open(own[0]);
  }, [ready, phrase, drafts.query.fetching]);

  // ── 要办的事 ──
  const tell = (title: string, message: string) => addToast({ type: 'info', title, message });
  const open = (d: PublicationDraftRecord) => {
    setCurrent(draftKeyOf(d));
    show(draftKeyOf(d));
  };
  const serial = useRef(0);
  const publish = async (d: PublicationDraftRecord) => {
    if (d.kind === 'SERVICE_PRODUCT') return leave(() => go(productPublishHash(d)));
    if (d.kind === 'SUPPLIER_AGREEMENT') return open(d);
    const turn = (serial.current += 1);
    const [answer, known] = await Promise.all([readPublicationDraft(d.kind, d.objectId, d.version), everyKnownVersion(d.kind)]);
    if (turn !== serial.current) return;
    const record = answer.kind === 'outcome' ? answer.body.draft : undefined;
    if (!record?.readable || !known) return tell('现在不能发布', record?.readable ? '没有读到在用的各版，不知道该让哪一版让位，刷新以后再试' : '没有读到这份稿，刷新以后再试');
    leave(() => {
      setCurrent(draftKeyOf(d));
      setSelected(draftKeyOf(d));
      setCompose({ record, known, key: turn });
    });
  };
  const published = (job: RuleJob, stopped?: { left: number }) => {
    const { said, next } = doneWords([job], { unit: '份', live: '新接的单就按它算' });
    addToast({ type: stopped?.left ? 'warning' : 'success', title: `${job.objectId} ${job.version}：${said || '没有办'}`, message: stopped?.left ? '还没办完，点它接着办' : next });
    if (!stopped) settle();
  };
  const nextOf = (r: QueueRow): NextStep | null => {
    if (r.kind === 'stage') return null;
    const { draft, stage } = r;
    if (stage === 'approve') return { label: '核对', title: '看它写了什么、和上一版差在哪，再批准或退回', run: () => open(draft) };
    if (stage === 'publish') return { label: '发布', title: `${draftCode(draft)} 批过了，发布以后才算数`, run: () => void publish(draft) };
    if (mayWrite && (stage === 'revise' || stage === 'unreadable')) return { label: '去改', title: `到原来填它的那一页，${stage === 'revise' ? '照退回意见改好' : '重新填一次'}再交`, run: () => leave(() => go(draftHomeHash(draft))) };
    return null;
  };

  // ── 左边 ──
  const scroll = useTabScroll('pending-publications.tree', ready);
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const toggle = (r: QueueRow) => {
    setCurrent(r.key);
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(r.key)) after.add(r.key);
      return after;
    });
  };
  const foldAll = (fold: boolean) => {
    setClosed(fold ? new Set(sections.map((s) => stageKey(s.stage))) : new Set());
    if (fold && row) setCurrent(stageKey(row.stage));
  };
  const pick = (r: QueueRow) => (r.kind === 'draft' ? open(r.draft) : toggle(r));
  const openMenu = (r: QueueRow, x: number, y: number) => {
    setCurrent(r.key);
    if (r.kind === 'stage') return;
    const { draft, stage } = r;
    const next = nextOf(r);
    const entries: SupplyMenuEntry[] = [
      ...(next && next.label !== '核对' ? [{ icon: next.label === '发布' ? Send : PencilLine, label: next.label, run: next.run }] : []),
      { icon: Eye, label: stage === 'approve' ? '核对' : '看内容', run: () => open(draft) },
      ...(mayWrite && draft.status === 'PENDING_APPROVAL' && next?.label !== '去改' ? [{ icon: PencilLine, label: '去原来那一页改', run: () => leave(() => go(draftHomeHash(draft))) }] : []),
      { icon: Copy, label: '复制编号', run: () => copy('编号', draft.objectId) },
    ];
    setMenu({ x, y, label: '可以做的事', entries });
  };

  // ── 键盘 ──
  const onKey = (event: KeyboardEvent) => {
    if (!ready || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]'))) return;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    if (event.key === 'Escape') {
      if (compose) return run(() => leave(focusStage));
      if (selected)
        return run(() => {
          show(null);
          focusStage();
        });
      return;
    }
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (target?.closest('button,a,input') && (event.key === ' ' || event.key === 'Enter')) return;
    if (event.shiftKey && event.key === 'ArrowRight') return run(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return run(() => foldAll(true));
    if (event.key === 'Enter') return row && run(() => pick(row));
    const step = treeStep(rows, current, event.key, Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 46) - 2));
    if (!step) return;
    run(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      focusStage();
      // 右栏开着时跟着光标换；正要发布时不动它。
      const to = rows.find((r) => r.key === step.focus);
      if (selected && !compose && to?.kind === 'draft') show(to.key);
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
  const [kind, objectId, version] = (selected ?? '').split('|');
  const target = version && kind in publicationKindLabels ? { kind: kind as PublicationDraftRecord['kind'], objectId, version } : null;
  const pane = useSidePane('pending-publications.split.layout', { open: !!target || !!compose, min: compose ? 460 : 420 });
  /** 刷新时右栏那一份和审批规则也重读，免得列表是新的、右边还是旧的。 */
  const reread = () => {
    drafts.query.retry();
    approver.retry();
    setTurns((n) => n + 1);
  };
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) =>
    catalogueViewState<unknown>(answer, 0, reread, { module: moduleInfoById['pending-publications'], endpoint: 'GET /commercial-open-publication-drafts', emptyTitle: '', emptyDescription: '' });
  const blocked = drafts.answer && drafts.answer.kind !== 'outcome' ? stateOf(drafts.answer) : null;
  const failed = drafts.query.answer && drafts.query.answer.kind !== 'outcome' ? stateOf(drafts.query.answer) : null;
  const refreshing = drafts.query.fetching && ready;
  const Publish = compose?.record.kind === 'CUSTOMER_CONTRACT' ? ContractPublish : RulePublishSheet;
  const side = compose ? (
    <div key={compose.key} className="flex min-h-0 flex-1 flex-col">
      <Publish record={compose.record} known={compose.known} word={publicationKindLabels[compose.record.kind]} {...{ names, onDirty }} onClose={() => leave(focusStage)} onDone={published} />
    </div>
  ) : target && ready ? (
    <PendingDraftPanel
      key={selected}
      target={target}
      {...{ names, approver, onDirty }}
      refreshed={turns}
      onClose={() => show(null)}
      onPublish={(record) => void publish(record)}
      following={following ? { count: waiting.length - Number(at >= 0), run: () => open(following) } : undefined}
    />
  ) : null;
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead
          title="审批与发布"
          hint="各页交上来的改动，批准并发布以后才算数"
          note={<ApprovalRuleBadge refreshed={turns} />}
          search={{
            ref: searchRef,
            value: phrase,
            label: '检索没发布的改动',
            title: '编号、类别、业务范围、供应商、提交人都能搜；空格隔开几个词，要同时满足',
            placeholder: '编号、类别或提交人',
            onChange: (value) => {
              landed.current = value;
              setPhrase(value);
            },
            onQuit: focusStage,
            onDown: rows.length
              ? () => {
                  setCurrent((rows.find((r) => r.kind === 'draft') ?? rows[0]).key);
                  focusStage();
                }
              : undefined,
          }}
          onHelp={() => setHelping(true)}
          refresh={{ run: reread, busy: drafts.query.fetching, failure: failed ? { message: failed.kind === 'error' ? failed.description : undefined } : null }}
        />
        {drafts.stale ? (
          <p role="status" className="flex shrink-0 items-center gap-1.5 border-b border-idpxyz-border px-6 py-2 type-body text-idpxyz-text">
            <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
            没能刷新，显示的是上一次读到的内容
          </p>
        ) : null}
        <WorkspaceBody pane={pane} label={compose ? '发布' : '详情'} refreshing={refreshing} side={side}>
          {!ready || (!rows.length && !!seeking && seeking === phrase) ? (
            <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
          ) : !all.length ? (
            <EmptyState title="没有等着批准或发布的改动" description="合同、产品、价格和各项规则提交审批以后，排在这里等人批准、发布。" />
          ) : !rows.length ? (
            <NoResults message="没有匹配的改动" search={phrase ? { value: phrase, onChange: setPhrase } : undefined} onClear={() => setPhrase('')} />
          ) : (
            <ApprovalTree {...{ rows, current, names, person, standing, nextOf, stageRef, scroll }} selected={selected} count={sections.reduce((n, s) => n + s.drafts.length, 0)} width={pane.listWidth} onPick={pick} onToggle={toggle} onMenu={openMenu} />
          )}
        </WorkspaceBody>
      </div>
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键">
          <div className="space-y-5">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键
            </h2>
            <KeyTable
              title="看"
              lines={[
                ['上下移动', '↑ ↓'],
                ['展开、收起一段', '→ ←'],
                ['打开这一份', 'Enter'],
                ['全部展开', 'Shift + →'],
                ['全部收起', 'Shift + ←'],
                ['更多操作', '右键'],
                ['检索', '/'],
                ['关闭右栏', 'Esc'],
              ]}
            />
          </div>
        </DialogContent>
      </Dialog>
      {leaving}
    </>
  );
}
