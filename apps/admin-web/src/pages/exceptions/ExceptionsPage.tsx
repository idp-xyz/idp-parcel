import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { AlertTriangle, CircleHelp, Copy, ExternalLink, Eye, FolderOpen, Megaphone, Pencil, Plus } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { serverNow } from '../../query/server-clock';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { exceptionCaseMergeDecision, exceptionCaseTakeUpDecision, exceptionSignalRecordDecision, mayMakeDecision, seesNoCustomer, signalEpisodeEndDecision } from '../operator-grants';
import type { BookMenuRow } from '../operations/book';
import { useWho } from '../operations/TransportSheets';
import { useTransportNames } from '../operations/use-transport-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { runShipmentJobs, type Settled } from '../shipment-request/shipment-draft';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { exceptionTriageConditions, listExceptionCaseRecords, listExceptionTriageRecords, type CaseEvidenceRecord, type ExceptionCaseRecord, type ExceptionSignalRecordResponseBody, type SignalEpisodeRecord } from '../visibility/case-api';
import { recoveryKeywordHash } from '../visibility/claims-address';
import { RecoveryOpeningDialog } from '../visibility/RecoveryOpeningDialog';
import type { CaseAct, SignalAct } from './exception-acts';
import { job, type Lost } from './exception-run';
import { caseName, openStages, reviewSteps, taskWords } from './exception-words';
import { exceptionPlaceOf, exceptionsPage, exceptionTasks, showOfTask, type ExceptionShow, type ExceptionTask } from './exceptions-address';
import { AppraiseForm, AttachForm, CloseForm, EndForm, EstablishForm, EvidenceForm, MergeForm, NotifyForm, RecordForm, RedactForm } from './ExceptionForms';
import { CaseSheet, SignalSheet, type EvidenceAct } from './ExceptionSheets';
import { CasesTable, exceptionHints, SignalsTable } from './ExceptionTables';

const info = moduleInfoById[exceptionsPage];
const views: readonly WorkspaceView<ExceptionShow>[] = [
  { id: 'cases', label: '案件', icon: FolderOpen, title: '有人跟着办的：谁在办，办到哪了' },
  { id: 'signals', label: '异常信号', icon: AlertTriangle, title: '系统认出来的和人登进来的每一条，归到哪了' },
  { id: 'notices', label: '客户通知', icon: Megaphone, title: '要不要告诉客户，告诉到哪一步' },
];
/** 哪几种异常要怎么办，在这一页定。 */
const rulesHash = '#/tracking-judgment-rules';

interface Place {
  show: ExceptionShow;
  task: ExceptionTask | '';
}
const placeHash = (hash: string, { show, task }: Place) => Object.entries({ show: show === 'cases' || task ? '' : show, task, open: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task }: Place, search: string) => JSON.stringify([show, task, search]);

type OpenForm = { kind: SignalAct | 'close' | 'merge'; ids: readonly string[] } | { kind: 'record' } | { kind: 'evidence'; act: EvidenceAct; record: ExceptionCaseRecord; evidence?: CaseEvidenceRecord };
const noTicks: ReadonlyMap<string, never> = new Map<string, never>();

/** 异常。出了什么事、立没立案、谁在办、告诉客户没有，在一处看，下一步的键就在行上；几条一样的勾上一起办。 */
export function ExceptionsPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  const who = useWho();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<Place>(() => exceptionPlaceOf(ownHash()));
  const { show, task } = place;
  const [picked, setPicked] = useTabViewState<string | null>('exceptions.picked', null, false);
  // 各张表「只看哪一种」选着的。离开这一页再回来还在；从别处点进来的看的是整张，不带着它。
  const [kinds, setKinds] = useTabViewState<Readonly<Record<string, string>>>('exceptions.kinds', {}, false);
  const lastLook = useTabViewRef('exceptions.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [tickedCases, setTickedCases] = useState<ReadonlyMap<string, ExceptionCaseRecord>>(noTicks);
  const [tickedSignals, setTickedSignals] = useState<ReadonlyMap<string, SignalEpisodeRecord>>(noTicks);
  const [recovering, setRecovering] = useState<ExceptionCaseRecord | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const [round, setRound] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;
  const may = (decision: string) => mayMakeDecision(held, decision);

  const cases = useAnswer(['visibility', 'case-phases'], () => listExceptionCaseRecords({ pageSize: 20 }));
  const signals = useAnswer(['visibility', 'signal-steps'], () => listExceptionTriageRecords(exceptionTriageConditions('signal-episode', { pageSize: 20 })));
  const phases = cases.answer?.kind === 'outcome' ? cases.answer.body.facets?.phase : undefined;
  const facets = signals.answer?.kind === 'outcome' ? signals.answer.body.facets : undefined;
  const sum = (counted: readonly { value: string; count: number }[] | undefined, wanted: readonly string[]) => (counted ?? []).filter(({ value }) => wanted.includes(value)).reduce((total, { count }) => total + count, 0);
  const counts: Readonly<Record<ExceptionTask, number>> = { review: sum(facets?.step, reviewSteps), respond: sum(phases, ['AWAITING_RESPONSE']), progress: sum(phases, ['IN_PROGRESS']), notify: sum(facets?.notice, openStages) };
  const unread = [cases, signals].some(({ answer }) => answer && answer.kind !== 'outcome' && answer.kind !== 'notGranted');

  // ── 地址 ──
  const write = (next: Place) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', placeHash(window.location.hash, next));
    noted.current();
  };
  const untick = () => (setTickedCases(noTicks), setTickedSignals(noTicks));
  const goTo = (to: Place, open: string | null = null) =>
    leave(() => {
      setPlace(to);
      setPicked(open);
      untick();
      write(to);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = exceptionPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setKinds({});
      untick();
      setPlace(to);
      write(to);
      setPicked(open || null);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const open = hashQueryValue(ownHash(), 'open');
    if (open || lastLook.current !== lookAt(place, search)) setKinds({});
    if (open) setPicked(open);
    write(place);
  }, []);
  useEffect(() => {
    lastLook.current = lookAt(place, search);
  }, [place, search]);

  // ── 右栏 ──
  const openForm = (next: OpenForm, beside?: string) =>
    leave(() => {
      if (beside) setPicked(beside);
      setForm({ ...next, key: (serial.current += 1) });
    });
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setPicked(next)));
  const refreshed = () => invalidateAnswers(['visibility']);
  const done = (title: string) => (message: string) => {
    guard.settle();
    untick();
    addToast({ type: 'success', title, message, duration: message.length > 40 ? 6_000 : undefined });
  };
  const sheet = { names, may, who, onDirty: guard.onDirty, onClose: () => leave(() => undefined) };
  const recorded = (bodies: readonly ExceptionSignalRecordResponseBody[]) => {
    // 登了一条的打开它；登了几条的看全部信号，新的在最前。
    const to: Place = { show: 'signals', task: '' };
    setSearch('');
    setKinds({});
    setPlace(to);
    write(to);
    setPicked(bodies.length === 1 ? (bodies[0].episodeId ?? null) : null);
  };
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const { key } = open;
    if (open.kind === 'record') return <RecordForm key={key} {...sheet} onRules={rulesHash} onRecorded={recorded} onDone={done('登好了')} />;
    if (open.kind === 'evidence') {
      const { act, record, evidence } = open;
      if (!evidence) return <EvidenceForm key={key} {...sheet} record={record} onDone={done('登好了')} />;
      return act === 'appraise' ? <AppraiseForm key={key} {...sheet} {...{ record, evidence }} onDone={done('评好了')} /> : <RedactForm key={key} {...sheet} {...{ record, evidence }} onDone={done('记下了')} />;
    }
    const { ids, kind } = open;
    const one = (id: string) => openForm({ kind, ids: [id] }, id);
    switch (kind) {
      case 'establish':
        return <EstablishForm key={key} {...sheet} ids={ids} onOne={one} onAttach={(those) => openForm({ kind: 'attach', ids: those })} onDone={done('立好了')} />;
      case 'attach':
        return <AttachForm key={key} {...sheet} ids={ids} onOne={one} onDone={done('并好了')} />;
      case 'end':
        return <EndForm key={key} {...sheet} ids={ids} onOne={one} onDone={done('结束了')} />;
      case 'notify':
        return <NotifyForm key={key} {...sheet} ids={ids} onOne={one} onDone={done('告诉客户了')} />;
      case 'close':
        return <CloseForm key={key} {...sheet} ids={ids} onDone={done('关好了')} />;
      default:
        return <MergeForm key={key} {...sheet} ids={ids} onDone={done('并好了')} />;
    }
  };

  // ── 接单：点一下就办 ──
  const asking = useRef(false);
  const lost = useRef<Lost>(new Set()).current;
  const takeUp = async (rows: readonly ExceptionCaseRecord[]) => {
    if (asking.current) return;
    asking.current = true;
    const landed = new Map<string, Settled>();
    await runShipmentJobs(rows.map((row) => job('takeUp', { key: row.caseId, name: caseName(row), body: { caseId: row.caseId }, done: '接了', lost })), serverNow().toISOString(), landed).finally(() => (asking.current = false));
    const results = [...landed.values()];
    const failed = results.filter((result) => !result.done);
    const got = results.length - failed.length;
    if (got) addToast({ type: 'success', title: got > 1 ? `接了 ${got} 件` : '接单了', message: failed.length ? undefined : got > 1 ? '都在「处理中」里' : `${results[0].name} 你来办，在「处理中」里` });
    if (failed.length) addToast({ type: 'error', title: `${failed.length > 1 ? `${failed.length} 件` : failed[0].name}没接上`, message: [...new Set(failed.map(({ text }) => text))].join('；') });
    untick();
    refreshed();
  };

  const signalAct = (kind: SignalAct, signal: SignalEpisodeRecord) => openForm({ kind, ids: [signal.episodeId] }, show === 'cases' ? undefined : signal.episodeId);
  const caseAct = (act: CaseAct, record: ExceptionCaseRecord) => (act === 'takeUp' ? void takeUp([record]) : act === 'recover' ? setRecovering(record) : openForm({ kind: act, ids: [record.caseId] }, record.caseId));
  const openCase = (id: string) => goTo({ show: 'cases', task: '' }, id);
  const openSignal = (id: string) => goTo({ show: 'signals', task: '' }, id);
  const sheetOf = (id: string): ReactNode => {
    const look = { id, names, who, may, onSignal: signalAct, onClose: () => setPicked(null) };
    if (show !== 'cases') return <SignalSheet key={id} {...look} told={show === 'notices'} onCase={openCase} />;
    return <CaseSheet key={id} {...look} onAct={caseAct} onEvidence={(act, record, evidence) => openForm({ kind: 'evidence', act, record, evidence }, record.caseId)} onOpenSignal={openSignal} onOpenCase={openCase} />;
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('exceptions.split.layout', { open: !!side, min: 460 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || !!recovering || guard.asking, onClose: () => (form ? leave(() => undefined) : setPicked(null)), onHelp: () => setHelping(true) });
  // 立项窗口按这一份认「还是同一次打开」。
  const seed = useMemo(() => (recovering ? { parcel: recovering.rootParcel, caseId: recovering.caseId } : undefined), [recovering]);

  const onMenu = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>, { id, shipment, copies, steps }: BookMenuRow) => {
    event.preventDefault();
    const entries: SupplyMenuEntry[] = [
      ...steps.map((step) => ({ icon: Pencil, label: step.label, run: step.run })),
      ...(steps.length ? (['separator'] as const) : []),
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(id) },
      ...(shipment ? [{ icon: ExternalLink, label: '看运单', run: () => void (window.location.hash = shipmentDetailHash(shipment)) }] : []),
      ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) })),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  const table = { round, search, onSearch: setSearch, picked, onPick: pick, aside: !!side, blind: seesNoCustomer(held), names, who, may, onMenu, only: kinds[show] ?? '', onOnly: (only: string) => setKinds((now) => ({ ...now, [show]: only })), onAll: () => goTo({ show, task: '' }) };
  const ticksOf = <Row,>(ticked: ReadonlyMap<string, Row>, set: (next: (now: ReadonlyMap<string, Row>) => ReadonlyMap<string, Row>) => void) => ({
    ticked,
    onTick: (rows: readonly (readonly [string, Row])[], on: boolean) =>
      set((now) => {
        const next = new Map(now);
        for (const [key, row] of rows) if (on) next.set(key, row);
        else next.delete(key);
        return next;
      }),
  });
  const together = (count: number, keys: readonly { label: string; title: string; run: () => void }[]) => (
    <span role="group" aria-label="勾着的" className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
      {`勾了 ${count} ${task ? taskWords[task].unit : '条'}`}
      {keys.map(({ label, title, run }, at) => (
        <Button key={label} type="button" size="sm" variant={at ? 'outline' : 'default'} className={at ? 'text-idpxyz-text' : primaryActionClass} title={title} onClick={run}>
          {label}
        </Button>
      ))}
      <Button type="button" size="sm" variant="ghost" onClick={untick}>
        不勾了
      </Button>
    </span>
  );
  const why = task ? <span className="type-body text-idpxyz-breadcrumb">{taskWords[task].why}</span> : null;
  const bar = (first: ReactNode) => (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {first}
      {extra}
    </ListBar>
  );
  const signalKeys = (): { label: string; title: string; run: () => void }[] => {
    const ids = [...tickedSignals.keys()];
    if (task === 'notify') return [{ label: '一起告诉客户', title: '走到同一步、同一家客户的一起办', run: () => openForm({ kind: 'notify', ids }) }];
    const all = [
      { decision: exceptionCaseTakeUpDecision, kind: 'establish' as const, label: '立案', title: '合成一件或各立一件' },
      { decision: exceptionCaseMergeDecision, kind: 'attach' as const, label: '并入案件', title: '一起并进办着的一件' },
      { decision: signalEpisodeEndDecision, kind: 'end' as const, label: '结束', title: '都已经过去了的' },
    ];
    return all.filter(({ decision }) => may(decision)).map(({ kind, label, title }) => ({ label, title, run: () => openForm({ kind, ids }) }));
  };
  const tableOf = (): ReactNode => {
    const key = `${show}/${task}/${landing}`;
    if (show === 'cases') {
      const rows = [...tickedCases.values()];
      const one = task === 'respond' ? { label: '一起接单', title: '这几件都由我来办', run: () => void takeUp(rows) } : { label: '一起关闭', title: '处理完的几件一起关', run: () => openForm({ kind: 'close', ids: rows.map(({ caseId }) => caseId) }) };
      return <CasesTable key={key} {...table} task={task === 'respond' || task === 'progress' ? task : ''} onAct={caseAct} {...ticksOf(tickedCases, setTickedCases)} head={bar(rows.length ? together(rows.length, [one]) : why)} />;
    }
    return <SignalsTable key={key} {...table} told={show === 'notices'} queue={!!task} onAct={signalAct} {...ticksOf(tickedSignals, setTickedSignals)} head={bar(tickedSignals.size ? together(tickedSignals.size, signalKeys()) : why)} />;
  };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<ExceptionShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => goTo({ show: next, task: '' })}
          search={{ ref: searchRef, value: search, label: '检索', title: '案件号、运单号、包裹号都行', placeholder: exceptionHints[show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), refreshed()), busy: cases.fetching || signals.fetching }}
        >
          {may(exceptionSignalRecordDecision) ? (
            <Button type="button" size="sm" className={primaryActionClass} title="承运商通知、海关来函、客户投诉，照原件登进来" onClick={() => openForm({ kind: 'record' })}>
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              登记异常
            </Button>
          ) : null}
        </WorkspaceHead>
        <TaskBar
          tasks={exceptionTasks.filter((each) => task === each || counts[each]).map((each) => ({ task: each, text: counts[each] ? `${taskWords[each].text} ${counts[each]} ${taskWords[each].unit}` : taskWords[each].text, why: taskWords[each].why }))}
          task={task}
          onTask={(next) => goTo(next ? { show: showOfTask(next), task: next } : { show, task: '' })}
        >
          {unread ? <span role="status">有几队的件数这次没有读到，刷新再看</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '办理' : '详情'} refreshing={false} side={side}>
          {tableOf()}
        </WorkspaceBody>
      </div>
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      {guard.dialog}
      <RecoveryOpeningDialog open={!!recovering} seed={seed} onOpenChange={(open) => (open ? undefined : setRecovering(null))} onOpened={(_, parcel) => void (window.location.hash = recoveryKeywordHash(parcel))} />
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键">
          <div className="space-y-4">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键
            </h2>
            <KeyTable
              title="看"
              lines={[
                ['换上一行、下一行', '↑ ↓'],
                ['检索', '/'],
                ['更多操作', '右键'],
                ['关闭右栏', 'Esc'],
              ]}
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
