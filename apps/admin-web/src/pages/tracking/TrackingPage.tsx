import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleHelp, Copy, ExternalLink, Eye, MapPinned, MessageSquareText, PackageSearch, Pencil, Plus, Rss } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { effectiveTimeJudgmentDecision, etaEntryDecision, externalTrackingEntryDecision, mayMakeDecision, mayWriteRegistry, seesNoCustomer } from '../operator-grants';
import type { BookMenuRow } from '../operations/book';
import { useTransportNames } from '../operations/use-transport-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { timeTask, trackingPage, trackingPlaceOf, type TrackingShow, type TrackingTask } from './tracking-address';
import { listTrackingSources, listWaitingSources, type TrackingSourceRecord } from './tracking-registers';
import { EndpointForm, EntryForm, EtaForm, RuleForm, StartForm, type EntrySeed, type EtaSeed } from './TrackingForms';
import { EtaSheet, ParcelSheet, SourceSheet, TraceSheet } from './TrackingSheets';
import { EtasTable, ParcelsTable, SourcesTable, TracesTable, trackingHints } from './TrackingTables';

const info = moduleInfoById[trackingPage];
const views: readonly WorkspaceView<TrackingShow>[] = [
  { id: 'parcels', label: '包裹', icon: PackageSearch, title: '一件一行：走到哪了，多久没动静，预计几时到' },
  { id: 'facts', label: '承运商轨迹', icon: MessageSquareText, title: '承运商报来的原话，和它从何时起算' },
  { id: 'etas', label: '预计到达', icon: MapPinned, title: '承运商说的、自己估的，几时能到' },
  { id: 'sources', label: '轨迹来源', icon: Rss, title: '轨迹是从哪几家来的，时间照什么规则算，是系统去问还是人录' },
];
const timeWhy = '承运商报来的，定了从何时起算才进物流动态';

interface Place {
  show: TrackingShow;
  task: TrackingTask | '';
}
const placeHash = (hash: string, { show, task }: Place) => Object.entries({ show: show === 'parcels' || task ? '' : show, task, open: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task }: Place, search: string) => JSON.stringify([show, task, search]);

type OpenForm = { kind: 'start'; parcel: string; fact?: string } | { kind: 'entry'; seed: EntrySeed } | { kind: 'eta'; seed: EtaSeed } | { kind: 'rule' | 'endpoint'; row?: TrackingSourceRecord };

/**
 * 物流动态。每件货走到哪一步、多久没动静、预计几时到；承运商报来的轨迹在这里定从何时起算，没有接口的照单子录，各家怎么算、
 * 怎么收也在这里定。
 */
export function TrackingPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<Place>(() => trackingPlaceOf(ownHash()));
  const { show, task } = place;
  const [picked, setPicked] = useTabViewState<string | null>('tracking.picked', null, false);
  // 各张表「只看哪一种」选着的。离开这一页再回来还在；从别处点进来的看的是整张，不带着它。
  const [kinds, setKinds] = useTabViewState<Readonly<Record<string, string>>>('tracking.kinds', {}, false);
  const lastLook = useTabViewRef('tracking.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const [round, setRound] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;

  const mayRule = mayMakeDecision(held, effectiveTimeJudgmentDecision);
  const mayEnter = mayMakeDecision(held, externalTrackingEntryDecision);
  const mayEta = mayMakeDecision(held, etaEntryDecision);
  const mayWrite = mayWriteRegistry(held);

  const waitingSources = useAnswer(['operations', 'tracking-waiting'], listWaitingSources);
  const sources = useAnswer(['operations', 'tracking-sources'], listTrackingSources);
  const known = sources.answer?.kind === 'outcome' ? (sources.answer.body.sources ?? []) : [];
  const knownNames = known.map(({ source }) => source);
  const waiting = waitingSources.answer?.kind === 'outcome' ? waitingSources.answer.body.sources.reduce((sum, { pending }) => sum + pending, 0) : 0;
  const unread = !!waitingSources.answer && waitingSources.answer.kind !== 'outcome' && waitingSources.answer.kind !== 'notGranted';

  // ── 地址 ──
  const write = (next: Place) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', placeHash(window.location.hash, next));
    noted.current();
  };
  const go = (next: Partial<Place>, kindsNext: Readonly<Record<string, string>> = {}) =>
    leave(() => {
      const to = { ...place, ...next };
      setPlace(to);
      setPicked(null);
      setKinds((now) => ({ ...now, ...kindsNext }));
      write(to);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = trackingPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setKinds({});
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
  const done = (title: string, gone = false) => (message: string) => {
    guard.settle();
    // 换成了新的一条，原来那一条的详情已经对不上了。
    if (gone) setPicked(null);
    addToast({ type: 'success', title, message, duration: message.length > 40 ? 6_000 : undefined });
  };
  const sheet = { names, onDirty: guard.onDirty, onClose: () => leave(() => undefined) };
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    switch (open.kind) {
      case 'start':
        return <StartForm key={open.key} {...sheet} parcel={open.parcel} fact={open.fact} onDone={done('定好了')} />;
      case 'entry':
        return <EntryForm key={open.key} {...sheet} seed={open.seed} sources={knownNames} onDone={done(open.seed.correct ? '更正了' : '录好了', !!open.seed.correct)} />;
      case 'eta':
        return <EtaForm key={open.key} {...sheet} seed={open.seed} onDone={done('登好了', show === 'etas' && !!open.seed.eta)} />;
      case 'rule':
        return <RuleForm key={open.key} {...sheet} row={open.row} sources={known} onDone={done('登好了')} />;
      default:
        return <EndpointForm key={open.key} {...sheet} row={open.row} sources={known} onDone={done('登好了')} />;
    }
  };
  const enter = mayEnter ? (seed: EntrySeed = {}, beside?: string) => openForm({ kind: 'entry', seed }, beside) : undefined;
  const eta = mayEta ? (seed: EtaSeed = {}, beside?: string) => openForm({ kind: 'eta', seed }, beside) : undefined;
  const ruleSource = (row?: TrackingSourceRecord) => openForm({ kind: 'rule', row }, row?.source);
  const waitingFrom = (source: string) => go({ show: 'facts', task: timeTask }, { source });
  const sheetOf = (id: string): ReactNode => {
    const look = { id, names, onClose: () => setPicked(null) };
    if (show === 'parcels')
      return (
        <ParcelSheet
          key={id}
          {...look}
          onRule={mayRule ? (parcel) => openForm({ kind: 'start', parcel }) : undefined}
          onEnter={enter && ((parcel, credential) => enter({ parcel, credential }))}
          onEta={eta && ((parcel, before) => eta({ parcel, eta: before }))}
        />
      );
    if (show === 'facts') return <TraceSheet key={id} {...look} onRule={mayRule ? (parcel) => openForm({ kind: 'start', parcel, fact: id }) : undefined} onCorrect={enter && ((correct) => enter({ parcel: correct.object, correct }))} />;
    if (show === 'etas') return <EtaSheet key={id} {...look} onEta={eta && ((parcel, before) => eta({ parcel, eta: before }))} />;
    return <SourceSheet key={id} {...look} row={known.find((each) => each.source === id)} loading={!sources.answer} onWaiting={waitingFrom} onRule={mayWrite ? ruleSource : undefined} onEndpoint={mayWrite ? (row) => openForm({ kind: 'endpoint', row }) : undefined} />;
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('tracking.split.layout', { open: !!side, min: 440 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(() => undefined) : setPicked(null)), onHelp: () => setHelping(true) });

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

  const kindOf = (of: string) => ({ kind: kinds[of] ?? '', onKind: (kind: string) => setKinds((now) => ({ ...now, [of]: kind })) });
  const table = { round, search, onSearch: setSearch, picked, onPick: pick, aside: !!side, blind: seesNoCustomer(held), names, onMenu };
  const bar = (first: ReactNode) => (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {first}
      {extra}
    </ListBar>
  );
  const tableOf = (): ReactNode => {
    const key = `${show}/${task}/${landing}`;
    if (show === 'parcels') return <ParcelsTable key={key} {...table} {...kindOf('parcels')} mayRule={mayRule} onRule={(parcel) => openForm({ kind: 'start', parcel }, parcel)} head={bar(null)} />;
    if (show === 'facts')
      return (
        <TracesTable
          key={key}
          {...table}
          {...kindOf('facts')}
          task={task}
          source={kinds.source ?? ''}
          onSource={(source) => setKinds((now) => ({ ...now, source }))}
          sources={knownNames}
          mayRule={mayRule}
          onRule={(row) => openForm({ kind: 'start', parcel: row.object, fact: row.fact }, row.fact)}
          onAll={() => go({ task: '' }, { source: '' })}
          onNew={enter && (() => enter())}
          head={bar(task ? <span className="type-body text-idpxyz-breadcrumb">{timeWhy}</span> : null)}
        />
      );
    if (show === 'etas') return <EtasTable key={key} {...table} onNew={eta && (() => eta())} onRenew={eta && ((before) => eta({ parcel: before.parcel, eta: before }, before.version))} head={bar(null)} />;
    const connect = mayWrite ? (
      <Button type="button" size="sm" variant="outline" className="whitespace-nowrap text-idpxyz-text" title="接上以后系统自己去问，不用照单子录" onClick={() => openForm({ kind: 'endpoint' })}>
        <Rss aria-hidden className="mr-1 h-3.5 w-3.5" />
        接承运商接口
      </Button>
    ) : null;
    return <SourcesTable key={key} {...table} blind={false} answer={sources.answer} retry={sources.retry} mayWrite={mayWrite} onRule={ruleSource} onWaiting={waitingFrom} head={bar(connect)} />;
  };
  const primary =
    show === 'etas'
      ? eta && { label: '登预计到达', title: '承运商说了几时到，或者自己估了一个', run: () => eta() }
      : show === 'sources'
        ? mayWrite
          ? { label: '登规则', title: '说清一家给的时间怎么算，以后收到的不用一条条定', run: () => ruleSource() }
          : undefined
        : enter && { label: '录轨迹', title: '没有接口的承运商，照它给的单子录进来', run: () => enter() };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<TrackingShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => go({ show: next, task: '' })}
          search={{ ref: searchRef, value: search, label: '检索', title: '运单号、包裹号、承运商单号都行', placeholder: trackingHints[show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), invalidateAnswers(['operations']), invalidateAnswers(['visibility'])), busy: waitingSources.fetching || sources.fetching }}
        >
          {primary ? (
            <Button type="button" size="sm" className={primaryActionClass} title={primary.title} onClick={primary.run}>
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              {primary.label}
            </Button>
          ) : null}
        </WorkspaceHead>
        <TaskBar tasks={task || waiting ? [{ task: timeTask, text: waiting ? `等定时间 ${waiting} 条` : '等定时间', why: timeWhy }] : []} task={task} onTask={(next) => go(next ? { show: 'facts', task: next } : { task: '' }, { source: '' })}>
          {unread ? <span role="status">有没有等定时间的，这次没有读到，刷新再看</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '登记' : '详情'} refreshing={false} side={side}>
          {tableOf()}
        </WorkspaceBody>
      </div>
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      {guard.dialog}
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
