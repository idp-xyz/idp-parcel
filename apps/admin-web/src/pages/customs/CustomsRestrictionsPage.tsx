import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Ban, Braces, Check, CircleHelp, Copy, Eye, Hand, List, MoreHorizontal, Package, Receipt } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import type { WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { treeStep } from '../party/party-network';
import { keysTaken, KeyTable, linkClass, under, useCopy } from '../party/party-workspace-parts';
import { partyNameOf } from '../party/ref-links';
import { useCommercialNameDirectory } from '../party/RefLink';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import type { NextStep } from '../party/WorkspaceTree';
import { useMayMakeDecision, useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { BookRegister, type BookRow } from './BookRegister';
import type { ExternalResultBody } from './api';
import type { SheetAction } from './CustomsSheets';
import { dutyTasks, type BatchEntry, type DutyEntry, type DutyTask, type HoldEntry } from './duty-book';
import { dutyBooks, type DutyBookId } from './duty-books';
import { batchKey, batchKeyOf, dutyRows, endedCount, placeOf, rankOf, ruleHash, taskCount, type DutyRow, type DutyShow } from './duty-tree';
import { decisionsFor, owing } from './duty-draft';
import { AssignForm, HoldForm, PayForm, ReleaseForm, useFunds } from './DutyForms';
import { DutyJsonPanel } from './DutyJsonPanel';
import { BatchSheet, DutySheet, HoldSheet } from './DutySheets';
import { DutyTree } from './DutyTree';
import { useDutyBook } from './use-duty-book';

const views: readonly WorkspaceView<DutyShow>[] = [
  { id: 'batches', label: '按批次', icon: Package, title: '每一批的税谁付、付清没有，被谁扣着、拦在哪几步' },
  { id: 'list', label: '列表', icon: List, title: '登过的每一条，一册一册翻' },
];
const taskWords: Record<DutyTask, readonly [string, string]> = {
  hold: ['批扣着', '海关或公司扣着，放了才能往下走'],
  rule: ['批税费规则没定', '登了放行检查，没登要不要等税费付清，货走到那一步会停住'],
  say: ['批没说要不要付税', '放行规则要看税费，还没说这一批要不要付，货走到那一步会停住'],
  assign: ['批税费没定谁付', '海关核了税，还没定谁付、交给谁办'],
  pay: ['批税费没付清', '还没对上付款，或者付了没付够、那笔钱说不准'],
};

/** 右栏里正填的那一张。 */
type Compose = { key: number } & (
  | { kind: 'assign'; batch: BatchEntry; duty?: string; waive?: boolean }
  | { kind: 'pay'; batch: BatchEntry; duty: DutyEntry }
  | { kind: 'hold'; batch?: BatchEntry; decision?: string; free?: boolean }
  | { kind: 'release'; batch: BatchEntry; hold: HoldEntry }
);
type Errand = Compose extends infer Each ? (Each extends Compose ? Omit<Each, 'key'> : never) : never;

/** 税费与扣货：每一批报关的货，海关核的税谁付、付清没有，被海关或公司扣着没有、拦在哪几步；差哪一步点一下就办。 */
export function CustomsRestrictionsPage() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { addToast } = useToast();
  const copy = useCopy();
  useRefdataNames();
  const mayWrite = useMayWriteRegistry();
  const mayHold = { customs: useMayMakeDecision('REGULATORY_RESTRICTION_ESTABLISHMENT'), own: useMayMakeDecision('INTERNAL_RESTRICTION_ESTABLISHMENT') };
  const mayRelease = { customs: useMayMakeDecision('REGULATORY_RESTRICTION_RELEASE'), own: useMayMakeDecision('INTERNAL_RESTRICTION_DECISION') };
  const operators = useOperatorNames();
  const directory = useCommercialNameDirectory();
  const nameOf = useMemo(() => (reference: string) => partyNameOf(directory, reference), [directory]);
  const data = useDutyBook();
  const { book } = data;
  /** 一批能扣的都没有时，扣货的表单没得选。 */
  const holding = (mayHold.customs || mayHold.own) && !!book?.batches.some((batch) => batch.live);
  const funds = useFunds();
  const { facts } = funds;
  const refresh = () => {
    data.refresh();
    if (!facts) funds.retry();
  };

  const [show, setShow] = useTabViewState<DutyShow>('duty.show', 'batches');
  const [bookId, setBookId] = useTabViewState<DutyBookId>('duty.register.book', 'assessed');
  const [phrase, setPhrase] = useAddressKeyword();
  const [task, setTask] = useTabViewState<DutyTask | ''>('duty.task', '', false);
  const [ended, setEnded] = useTabViewState('duty.ended', false, false);
  const [turned, setTurned] = useTabViewState<ReadonlySet<string>>('duty.turned', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('duty.row', null, false);
  const [selected, setSelected] = useTabViewState<string | null>('duty.selected', null);
  const [pinned, setPinned] = useState<{ key: string; rank?: number } | null>(null);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [json, setJson] = useState(false);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => {
    setCompose(null);
    setJson(false);
  });
  const serial = useRef(0);

  // ── 左边 ──
  const keep = pinned && book && selected && placeOf(book, selected)?.batch.key === pinned.key ? pinned : undefined;
  const rows = useMemo(() => (book ? dutyRows(book, { phrase, task, ended, keep }, turned, nameOf) : []), [book, phrase, task, ended, keep, turned, nameOf]);
  const row = rows.find((r) => r.key === current);
  const folds = rows.filter((r) => r.open !== undefined);
  const unfolded = folds.some((r) => r.open);
  const foldAll = (fold: boolean) => {
    setTurned(new Set(fold ? folds.map((r) => r.key) : []));
    if (fold && row?.level) setCurrent(batchKey(row.batch.key));
  };
  /** 自己动手换了筛法，就照新的筛，不再留着刚办好的那一批。 */
  const search = (words: string) => (setPinned(null), setPhrase(words));
  const open = (key: string | null) => leave(() => setSelected(key));
  const changeShow = (next: DutyShow) =>
    leave(() => {
      setShow(next);
      setTask('');
      setCurrent(null);
      setSelected(null);
    });
  /** 刚登好的那一行、别处点过来的那一行：收着、筛掉了也要看得见。 */
  const reveal = (key: string, rank?: number) => {
    if (show === 'list') return setSelected(null);
    const place = book && placeOf(book, key);
    if (!place) return setSelected(null);
    const home = batchKey(place.batch.key);
    setPinned({ key: place.batch.key, rank });
    setTurned((before) => new Set([...before].filter((k) => k !== home)));
    setCurrent(key);
    setSelected(key);
  };

  // ── 登 ──
  const start = (next: Errand) => leave(() => setCompose({ ...next, key: (serial.current += 1) } as Compose));
  /** 登好以后，等册子重读到了再落到那一行上。 */
  const [landing, setLanding] = useState<{ key: string; rank?: number } | null>(null);
  const reading = useRef(false);
  useEffect(() => {
    if (!landing) return;
    if (data.refreshing) reading.current = true;
    else if (reading.current) {
      reading.current = false;
      setLanding(null);
      reveal(landing.key, landing.rank);
    }
  }, [landing, data.refreshing]);
  const done = (key: string, said: string) => {
    settle();
    addToast({ type: 'success', title: said });
    reading.current = false;
    // 办完一样，这一批排的档次就变了；先记着原来那一档，它还摆在原处，好接着往下办。
    const batch = book && placeOf(book, batchKeyOf(key))?.batch;
    setLanding({ key, rank: batch ? rankOf(batch) : undefined });
    refresh();
  };
  const openBatch = (batch: BatchEntry | undefined) => (batch?.live ? batch : undefined);
  const create = () => start({ kind: 'hold', batch: show === 'list' ? undefined : openBatch(row?.batch), free: true });
  const dutyStep = (batch: BatchEntry, duty: DutyEntry): NextStep | null => {
    if (!mayWrite || !batch.live) return null;
    if (duty.state === 'unassigned') return { label: '定谁付', title: duty.before ? '海关改过这笔税费，按新的再定一次' : '定谁付、交给谁办', run: () => start({ kind: 'assign', batch, duty: duty.duty }) };
    if (duty.state === 'unpaid' || duty.state === 'short' || duty.state === 'doubt') return { label: '对付款', title: duty.state === 'unpaid' ? '对上是哪一笔付款' : '补了款、弄清了，再对一次', run: () => start({ kind: 'pay', batch, duty }) };
    return null;
  };
  const holdStepOf = (batch: BatchEntry, hold: HoldEntry): NextStep | null => (hold.open.length && mayRelease[hold.by] ? { label: '放货', title: hold.by === 'customs' ? '凭海关后来的放行或决定放' : `说好的：${hold.internal?.condition ?? ''}`, run: () => start({ kind: 'release', batch, hold }) } : null);
  const decisionStep = (batch: BatchEntry, decision: ExternalResultBody): NextStep | null => (batch.live && mayHold.customs && !batch.torn.has(decision.source) ? { label: '扣货', title: '照海关这条决定扣', run: () => start({ kind: 'hold', batch, decision: decision.source }) } : null);
  const sayStep = (batch: BatchEntry): NextStep | null => (mayWrite && batch.tasks.includes('say') ? { label: '定税费', title: '说清这一批要不要付税、谁付', run: () => start({ kind: 'assign', batch }) } : null);
  const ruleStep = (batch: BatchEntry): NextStep | null => (mayWrite && batch.tasks.includes('rule') ? { label: '去定规则', title: '到「清关设置」定货走到这一步要不要等税费付清', run: () => void (window.location.hash = ruleHash(batch)) } : null);
  /** 定过谁付以后海关又免掉、作废的那一笔。还没定谁付的，「定谁付」那张表单里就能选不用付。 */
  const waiveStep = (batch: BatchEntry, duty: DutyEntry): NextStep | null => (mayWrite && batch.live && duty.told && owing(batch).includes(duty) ? { label: '不用付', title: '海关免掉或作废了这一笔', run: () => start({ kind: 'assign', batch, duty: duty.duty, waive: true }) } : null);
  const nextOf = (r: DutyRow): NextStep | null => {
    const step = ((): NextStep | null => {
      if (r.kind === 'duty') return dutyStep(r.batch, r.duty);
      if (r.kind === 'hold') return holdStepOf(r.batch, r.hold);
      if (r.kind === 'decision') return decisionStep(r.batch, r.decision);
      if (r.batch.tasks.includes('rule')) return ruleStep(r.batch);
      if (r.batch.tasks.includes('say')) return sayStep(r.batch);
      // 展开着时下面各行自己有，收起来了才摆到这一行上。
      if (r.open !== false) return null;
      return [...r.batch.duties.map((duty) => dutyStep(r.batch, duty)), ...r.batch.holds.map((hold) => holdStepOf(r.batch, hold)), ...r.batch.unheld.map((decision) => decisionStep(r.batch, decision))].find(Boolean) ?? null;
    })();
    return step && { ...step, run: () => (setCurrent(r.key), step.run()) };
  };

  // ── 从别的页带着看法过来 ──
  const ownHash = useOwnHash();
  const readAddress = () => {
    const now = ownHash();
    const next = now ? hashQueryValue(now, 'show') : '';
    if (next !== 'batches' && next !== 'list') return;
    window.history.replaceState(window.history.state, '', hashWithQueryValue(now, 'show', ''));
    if (next !== show) changeShow(next);
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);

  // ── 键盘与菜单 ──
  const scroll = useTabScroll('duty.tree', book !== null);
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const toggle = (r: DutyRow) => {
    setCurrent(r.key);
    if (r.open === undefined) return;
    setTurned((before) => {
      const after = new Set(before);
      if (!after.delete(r.key)) after.add(r.key);
      return after;
    });
  };
  const pick = (r: DutyRow) => {
    setCurrent(r.key);
    open(r.key);
  };
  const openMenu = (r: DutyRow, x: number, y: number) => {
    setCurrent(r.key);
    const step = nextOf(r);
    const batch = openBatch(r.batch);
    const waive = r.kind === 'duty' ? waiveStep(r.batch, r.duty) : null;
    const entries: SupplyMenuEntry[] = [
      { icon: Eye, label: '打开', hint: 'Enter', run: () => pick(r) },
      ...(step ? [{ icon: Check, label: step.label, run: step.run }] : []),
      ...(r.kind === 'duty' && r.duty.state === 'paid' && mayWrite && r.batch.live ? [{ icon: Receipt, label: '再对一次付款', run: () => start({ kind: 'pay', batch: r.batch, duty: r.duty }) }] : []),
      ...(waive ? [{ icon: Receipt, label: '不用付', run: waive.run }] : []),
      ...(r.kind === 'batch' && batch && mayWrite && step?.label !== '定税费' && (!batch.duties.length || batch.tasks.includes('assign')) ? [{ icon: Receipt, label: '定要不要付税、谁付', run: () => start({ kind: 'assign', batch }) }] : []),
      ...(batch && holding && r.kind !== 'decision' ? [{ icon: Hand, label: '扣货', hint: 'N', run: () => start({ kind: 'hold', batch }) }] : []),
      'separator',
      { icon: Copy, label: r.batch.kind === 'batch' ? '复制批次号' : '复制包裹号', run: () => copy(r.batch.kind === 'batch' ? '批次号' : '包裹号', r.batch.key) },
      ...(r.batch.waybill ? [{ icon: Copy, label: '复制运单号', run: () => copy('运单号', r.batch.waybill) }] : []),
    ];
    setMenu({ x, y, label: '可以做的事', entries });
  };
  const moreMenu = (at: Element) => {
    const [x, y] = under(at);
    setMenu({ x, y, label: '其他登法', entries: [{ icon: Braces, label: '逐册登记、贴 JSON', run: () => leave(() => setJson(true)) }] });
  };
  const onKey = (event: KeyboardEvent) => {
    if (json || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]'))) return;
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    if (event.key.toLowerCase() === 'n' && holding && book && !compose) return run(create);
    if (event.key === 'Escape') {
      if (compose) return run(() => leave(focusStage));
      if (selected && show !== 'list') return run(() => (setSelected(null), focusStage()));
      return;
    }
    if (show === 'list' || !book) return;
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
      // 右栏开着时跟着光标换；正在填时不动它。
      if (selected && !compose) setSelected(step.focus);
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

  // ── 右栏 ──
  const close = () => leave(focusStage);
  const sheet = (): ReactNode => {
    if (!book || !selected || show === 'list') return null;
    const place = placeOf(book, selected);
    if (!place) return null;
    const { batch, duty, hold } = place;
    const onClose = () => (open(null), focusStage());
    const main = (step: NextStep | null): SheetAction[] => (step ? [{ label: step.label, title: step.title, main: true, run: step.run }] : []);
    if (duty)
      return (
        <DutySheet
          {...{ batch, duty, nameOf, facts, onClose }}
          onOpen={reveal}
          actions={dutyStep(batch, duty) ? [...main(waiveStep(batch, duty)).map((action) => ({ ...action, main: false })), ...main(dutyStep(batch, duty))] : duty.state === 'paid' && mayWrite && batch.live ? [{ label: '再对一次付款', title: '钱退回来了、海关说法变了', run: () => start({ kind: 'pay', batch, duty }) }] : []}
        />
      );
    if (hold) return <HoldSheet {...{ batch, hold, onClose }} names={operators} onOpen={reveal} actions={main(holdStepOf(batch, hold))} />;
    const live = openBatch(batch);
    return (
      <BatchSheet
        {...{ batch, nameOf, onClose }}
        blind={data.blind}
        onOpen={reveal}
        usable={new Set(decisionsFor(batch, book.records.results).map((row) => row.source))}
        onHoldBy={live && mayHold.customs ? (decision) => start({ kind: 'hold', batch: live, decision: decision.source }) : null}
        actions={[...(live && ruleStep(live) ? [{ ...ruleStep(live)!, main: true }] : []), ...(live && holding ? [{ label: '扣货', run: () => start({ kind: 'hold', batch: live }) }] : []), ...(live && mayWrite && (!batch.duties.length || batch.tasks.includes('assign')) ? [{ label: batch.tasks.includes('assign') ? '定谁付' : '定要不要付税', main: batch.tasks.includes('say') || batch.tasks.includes('assign'), run: () => start({ kind: 'assign', batch: live }) }] : [])]}
      />
    );
  };
  const form = (): ReactNode => {
    if (!compose || !book) return null;
    const shared = { book, nameOf, onDirty, onClose: close, onDone: done };
    switch (compose.kind) {
      case 'assign':
        return <AssignForm {...shared} batch={compose.batch} duty={compose.duty} waive={compose.waive} />;
      case 'pay':
        return <PayForm {...shared} batch={compose.batch} duty={compose.duty} />;
      case 'hold':
        return <HoldForm {...shared} batch={compose.batch} free={compose.free} decision={compose.decision} rights={mayHold} />;
      case 'release':
        return <ReleaseForm {...shared} batch={compose.batch} hold={compose.hold} />;
    }
  };
  const inner = compose ? form() : sheet();
  const side = inner ? (
    <div key={compose ? `form ${compose.key}` : selected} className="flex min-h-0 flex-1 flex-col">
      {inner}
    </div>
  ) : null;
  const pane = useSidePane('duty.split.layout', { open: !!side, min: 440 });

  // ── 列表里的一条：去看它那一批 ──
  const editOf = (_id: DutyBookId, { subject }: BookRow) => {
    const home = book?.byKey.has(subject) ? subject : book?.homes.get(subject);
    if (!home) return undefined;
    return {
      label: '看这一批',
      run: () =>
        leave(() => {
          const key = batchKey(home);
          setShow('batches');
          setTask('');
          setPhrase('');
          setPinned({ key: home });
          setTurned((before) => new Set([...before].filter((k) => k !== key)));
          setCurrent(key);
          setSelected(key);
        }),
    };
  };

  // ── 摆出来 ──
  const info = moduleInfoById['customs-restrictions'];
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) => catalogueViewState<unknown>(answer, 0, refresh, { module: info, endpoint: 'GET /customs-duty-collaborations', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked ? stateOf(data.blocked) : null;
  const failed = data.failed ? stateOf(data.failed) : null;
  const tasks = book
    ? dutyTasks.flatMap((t) => {
        const n = taskCount(book, t);
        return n ? [{ task: t, text: `${n} ${taskWords[t][0]}`, why: taskWords[t][1] }] : [];
      })
    : [];
  const head = (
    <WorkspaceHead
      title="税费与扣货"
      hint="每一批的税谁付、付清没有，被海关或公司扣着没有；差哪一步直接办"
      {...{ views }}
      view={show}
      onView={changeShow}
      search={{
        ref: searchRef,
        value: phrase,
        label: '检索税费与扣货',
        title: show === 'list' ? '在这本册里找' : '报关批次、运单号、包裹号、清关单号、税单号、谁付、付款流水、谁扣的、为什么扣都能搜；没有税费也没扣着的批次也搜得到',
        placeholder: show === 'list' ? dutyBooks[bookId].keyword : '报关批次、运单号、包裹号或税单号',
        onChange: search,
        onQuit: show === 'list' ? undefined : focusStage,
        onDown:
          show !== 'list' && rows.length
            ? () => {
                setCurrent(rows[0].key);
                focusStage();
              }
            : undefined,
      }}
      onHelp={() => setHelping(true)}
      refresh={{ run: refresh, busy: data.refreshing, failure: failed ? { message: failed.kind === 'error' ? failed.description : undefined } : null }}
    >
      {book && holding ? (
        <Button variant="default" className={primaryActionClass} title="扣货（N）" onClick={create}>
          <Hand aria-hidden className="mr-1 h-3.5 w-3.5" />
          扣货
        </Button>
      ) : null}
      {book && (mayWrite || (mayHold.customs && mayRelease.customs)) ? (
        <Button variant="outline" size="icon" aria-label="其他登法" title="逐册登记、贴 JSON" onClick={(e) => moreMenu(e.currentTarget)}>
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </Button>
      ) : null}
    </WorkspaceHead>
  );
  const note =
    data.stale || data.blind ? (
      <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
        <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
        {data.blind ? '扣货没有读到，哪几批扣着说不准' : '没能刷新，显示的是上一次读到的内容'}
      </span>
    ) : null;
  const gone = book ? endedCount(book) : 0;
  const blank = book && !book.batches.length;
  const quiet = book && !rows.length && !phrase && !task;
  const body =
    show === 'list' ? (
      // 换一本册整个重摆：上一本的答复形状不同，不能拿来画这一本的行。
      <BookRegister<DutyBookId>
        key={bookId}
        books={dutyBooks}
        title="税费与扣货"
        moduleId="customs-restrictions"
        viewKey="customs-duty"
        nameOf={nameOf}
        id={bookId}
        onBook={(next) => leave(() => setBookId(next))}
        search={phrase}
        onSearch={setPhrase}
        aside={!!side}
        frame={(parts: WorkbenchHeadParts, filters?: ReactNode) => (
          <>
            {head}
            <ListBar parts={parts} input={searchRef}>
              {filters}
            </ListBar>
          </>
        )}
        editOf={editOf}
      />
    ) : !book ? (
      <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
    ) : blank ? (
      <EmptyState
        title="还没有报关批次"
        description="在「清关单」里建了单、分了报关批次以后，要付税的、扣着的货列到这里。"
        action={
          <a className={linkClass} href="#/customs-cases">
            去清关单
          </a>
        }
      />
    ) : quiet ? (
      <EmptyState title="没有要付的税，也没有扣着的货" description="海关核了税、或者有货要扣，就列到这里。要找某一批，在上面搜批次号、运单号或包裹号。" />
    ) : !rows.length ? (
      <NoResults
        message={phrase ? '没有匹配的' : '这一类已经办完了'}
        search={phrase ? { value: phrase, onChange: search } : undefined}
        onClear={() => {
          search('');
          setTask('');
        }}
      />
    ) : (
      <DutyTree {...{ rows, current, nameOf, nextOf, stageRef, scroll }} blind={data.blind} selected={compose ? null : selected} width={pane.listWidth} onPick={pick} onToggle={toggle} onMenu={openMenu} />
    );
  return (
    <>
      <div className={'min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (json ? 'hidden' : 'flex')}>
        {show === 'list' ? null : (
          <>
            {head}
            {book && !blank ? (
              <TaskBar
                {...{ tasks, task }}
                onTask={(next) => (setTask(next), setCurrent(null), setPinned(null))}
                ended={{ on: ended, count: gone, title: '清关单关了、也没有事要办的也列出来', onChange: setEnded }}
                fold={folds.length ? { unfolded, titles: ['只留批次（Shift + ←）', '每一批都展开（Shift + →）'], onFold: foldAll } : undefined}
              >
                {note}
              </TaskBar>
            ) : null}
          </>
        )}
        <WorkspaceBody pane={pane} label={compose ? '登记' : '详情'} refreshing={data.refreshing && !!book} side={side}>
          {body}
        </WorkspaceBody>
      </div>
      {json ? <DutyJsonPanel duties={mayWrite} holds={mayHold.customs || mayRelease.customs} onDirty={onDirty} onClose={() => leave(() => (setJson(false), refresh()))} /> : null}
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
                ['展开、收起', '→ ←'],
                ['打开', 'Enter'],
                ['全部展开', 'Shift + →'],
                ['全部收起', 'Shift + ←'],
                ['更多操作', '右键'],
                ['检索', '/'],
                ['关闭右栏', 'Esc'],
              ]}
            />
            {holding ? <KeyTable title="办" lines={[['扣货', 'N']]} /> : null}
          </div>
        </DialogContent>
      </Dialog>
      {leaving}
    </>
  );
}
