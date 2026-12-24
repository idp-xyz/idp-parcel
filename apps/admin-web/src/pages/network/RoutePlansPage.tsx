import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleHelp, Copy, ExternalLink, Eye, History, Pencil, Route } from 'lucide-react';
import { Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { mayMakeDecision, seesNoCustomer } from '../operator-grants';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { listParcelRouteStandings, type ParcelRouteStanding } from './api';
import { routePage, routeShows, routeTasks, type RouteShow, type RouteTask } from './route-address';
import type { RouteChoiceKind } from './route-draft';
import { RouteForm } from './RouteForm';
import { RouteSheet } from './RouteSheet';
import { taskStanding, taskText, type RouteStep } from './route-standing';
import { HistoryTable, historyBooks, ParcelsTable, routeSearchHint, type HistoryBook, type RouteMenuRow, type RoutePicked } from './RouteTables';
import { useRouteNames } from './use-place-names';

const info = moduleInfoById[routePage];
const views: readonly WorkspaceView<RouteShow>[] = [
  { id: 'parcels', label: '现在走哪条', icon: Route, title: '每件包裹现在走哪条路，哪些等人定' },
  { id: 'history', label: '历次', icon: History, title: '历次复核、改路、一样便宜的，按时间翻' },
];

interface Place {
  show: RouteShow;
  task: RouteTask | '';
}
const placeOf = (hash: string): Place => {
  const [show, task] = [hashQueryValue(hash, 'show'), hashQueryValue(hash, 'task')];
  return { show: routeShows.find((each) => each === show) ?? 'parcels', task: routeTasks.find((each) => each === task) ?? '' };
};
const placeHash = (hash: string, { show, task }: Place) => Object.entries({ show: show === 'parcels' ? '' : show, task, parcel: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);

/** 胶囊上的数：不带条件读一次，读口随行答各格各有几件。 */
const readTally = () => listParcelRouteStandings({ pageSize: 20 });

/**
 * 路线规划。运单受理以后系统替每件包裹定走哪条路，货过一次交接就看一次还能不能走。系统定不了的在这里定：几条一样便宜的选一条，
 * 走不了的换一条；网络或价格表缺了东西的，说清缺什么、到哪一页补。
 */
export function RoutePlansPage() {
  const held = useHeldGrants();
  const may = (decision: string) => mayMakeDecision(held, decision);
  const names = useRouteNames();
  const tally = useAnswer(['network', 'route-tally'], readTally);
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<Place>(() => placeOf(ownHash()));
  const { show, task } = place;
  const [book, setBook] = useTabViewState<HistoryBook>('routes.history.book', 'rechecks', false);
  const [picked, setPicked] = useTabViewState<RoutePicked | null>('routes.picked', null, false);
  const [form, setForm] = useState<{ kind: RouteChoiceKind; parcel: string; key: number } | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回只看哪一种原因。
  const [landing, setLanding] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;

  const counts = tally.answer?.kind === 'outcome' ? (tally.answer.body.facets?.standing ?? []) : null;
  const countOf = (each: RouteTask) => counts?.find(({ value }) => value === taskStanding[each])?.count ?? 0;

  // ── 地址 ──
  const write = (next: Place) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', placeHash(window.location.hash, next));
    noted.current();
  };
  const go = (next: Partial<Place>) =>
    leave(() => {
      const to = { ...place, ...next };
      setPlace(to);
      setPicked(null);
      write(to);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = placeOf(hash);
    const parcel = hashQueryValue(hash, 'parcel');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setPlace(to);
      write(to);
      setPicked(parcel ? { parcel } : null);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const parcel = hashQueryValue(ownHash(), 'parcel');
    if (parcel) setPicked({ parcel });
    write(place);
  }, []);

  // ── 右栏 ──
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: RoutePicked | null) => leave(() => (form && !next ? undefined : setPicked(next)));
  const act = (what: NonNullable<RouteStep['act']>, { declaredParcelId: parcel }: ParcelRouteStanding) =>
    leave(() => {
      setPicked((now) => (now?.parcel === parcel ? now : { parcel }));
      if (what !== 'see') setForm({ kind: what, parcel, key: (serial.current += 1) });
    });
  const done = (said: string) => {
    guard.settle();
    addToast({ type: 'success', title: '定好了', message: said, duration: said.length > 40 ? 6_000 : undefined });
  };
  const side = form ? (
    <RouteForm key={form.key} kind={form.kind} parcel={form.parcel} names={names} onDirty={guard.onDirty} onClose={() => leave(() => undefined)} onDone={done} />
  ) : picked ? (
    <RouteSheet key={picked.parcel} {...picked} names={names} may={may} onAct={act} onClose={() => setPicked(null)} />
  ) : null;
  const pane = useSidePane('routes.split.layout', { open: !!side, min: 440 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(() => undefined) : setPicked(null)), onHelp: () => setHelping(true) });

  const onMenu = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>, from: RoutePicked, { step, shipment, number }: RouteMenuRow) => {
    event.preventDefault();
    const entries: SupplyMenuEntry[] = [
      ...(step ? [{ icon: Pencil, label: step.label, run: step.run }, 'separator' as const] : []),
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(from) },
      { icon: ExternalLink, label: '看运单', run: () => void (window.location.hash = shipmentDetailHash(shipment)) },
      ...(number ? [{ icon: Copy, label: '复制运单号', run: () => copy('运单号', number) }] : []),
      { icon: Copy, label: '复制包裹号', run: () => copy('包裹号', from.parcel) },
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  const tasks = routeTasks.filter((each) => each === task || countOf(each) > 0).map((each) => ({ task: each, text: taskText[each].text(counts ? countOf(each) : null), why: taskText[each].why }));
  const table = { search, onSearch: setSearch, picked, onPick: pick, aside: !!side, blind: seesNoCustomer(held), names, onMenu };
  const books = (
    <span role="group" aria-label="看哪一样" className="bp-seg type-body">
      {historyBooks.map(({ id, label }) => (
        <button key={id} type="button" aria-pressed={book === id} onClick={() => leave(() => (setPicked(null), setBook(id)))}>
          {label}
        </button>
      ))}
    </span>
  );
  const bar = (first: ReactNode) => (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {first}
      {extra}
    </ListBar>
  );

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<RouteShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => go({ show: next, task: '' })}
          search={{ ref: searchRef, value: search, label: '检索', title: '号码输全了最快', placeholder: routeSearchHint, onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => invalidateAnswers(['network']), busy: tally.fetching }}
        />
        {show === 'parcels' ? (
          <TaskBar tasks={tasks} task={task} onTask={(next) => go({ task: next })}>
            {tally.answer && tally.answer.kind !== 'outcome' && tally.answer.kind !== 'notGranted' ? <span role="status">有几件等人定，这次没有读到，刷新再看</span> : null}
          </TaskBar>
        ) : null}
        <WorkspaceBody pane={pane} label={form ? '登记' : '详情'} refreshing={false} side={side}>
          {show === 'history' ? (
            <HistoryTable key={book} {...table} book={book} head={bar(books)} />
          ) : (
            <ParcelsTable key={`${task}/${landing}`} {...table} task={task} may={may} onAct={act} onAll={() => go({ task: '' })} head={bar(<span className="type-body text-idpxyz-breadcrumb">{task ? taskText[task].why : '最近定的在前'}</span>)} />
          )}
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
