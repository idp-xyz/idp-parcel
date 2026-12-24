import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { CircleHelp, Copy, ExternalLink, Eye, ListChecks, MoreHorizontal, Pencil, Route, Tag } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { mayMakeDecision, seesNoCustomer } from '../operator-grants';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, under, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { useHeldGrants } from '../use-operator-grants';
import type { UnlabelledShipmentRow } from './api';
import { labelPage, labelShows, labelTasks, type LabelShow, type LabelTask } from './label-address';
import { labelEndpointRegistration, labelOperation, labelResultEntry, labelSourcingRegistration, labelTieRuling, type LabelForm, type LabelPicked } from './label-book';
import { labelTally } from './label-queues';
import { ChannelTree } from './LabelChannels';
import { LabelFormSheet } from './LabelForms';
import { LabelJsonPanel } from './LabelJsonPanel';
import { DecisionSheet, ManifestSheet, ScopeSheet, TransactionSheet, UnlabelledSheet } from './LabelSheets';
import { DecisionsTable, labelSearchHint, ManifestsTable, TransactionsTable, UnlabelledTable, type MenuRow } from './LabelTables';
import type { Settled } from './shipment-draft';
import { useEndpoints, useLabelNames, useManifests, useRouteBooks } from './use-label-books';
import { useSheetKeys } from './use-sheet-keys';

const info = moduleInfoById[labelPage];
const views: readonly WorkspaceView<LabelShow>[] = [
  { id: 'labels', label: '出面单', icon: Tag, title: '哪些货还没有面单，出过的各走了哪家、面单号是什么' },
  { id: 'manifests', label: '交接清单', icon: ListChecks, title: '把面单汇成一张清单，跟着货交给渠道' },
  { id: 'channels', label: '渠道怎么选', icon: Route, title: '每个业务范围能走哪几家渠道，各用哪个账号、协议和价卡' },
];
const taskText: Record<LabelTask, { text: (count: number | null) => string; why: string }> = {
  unlabelled: { text: (count) => `${count ?? ''} 票要出面单`.trim(), why: '受理了，还有件没有能用的面单' },
  tied: { text: (count) => `${count ?? ''} 件几家一样便宜，等人定`.trim(), why: '系统比不出一家，等人定用哪家' },
  awaiting: { text: (count) => `${count ?? ''} 笔等渠道结果`.trim(), why: '向渠道下过单，还没有结果；说清以前别再出一张' },
};
/** 「渠道怎么选」里的三样：现在定的、历次一样便宜的、历次一家都用不了的。 */
const channelLooks = [
  { id: 'routes', label: '候选渠道' },
  { id: 'tied', label: '一样便宜过的' },
  { id: 'unselected', label: '一家都用不了的' },
] as const;
type ChannelLook = (typeof channelLooks)[number]['id'];

interface Place {
  show: LabelShow;
  task: LabelTask | '';
}
const placeOf = (hash: string): Place => {
  const [show, task] = [hashQueryValue(hash, 'show'), hashQueryValue(hash, 'task')];
  return { show: labelShows.find((each) => each === show) ?? 'labels', task: labelTasks.find((each) => each === task) ?? '' };
};
const placeHash = (hash: string, { show, task }: Place) => Object.entries({ show: show === 'labels' ? '' : show, task, shipment: '', decision: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);

/** 胶囊上的数；没读到的记下名字，不说成没有。 */
function useTallies() {
  // 队数是定死的，次序不会变。
  const asked = labelTasks.map((task) => ({ task, ...useAnswer([task === 'tied' ? 'channel-selection' : 'shipment-request', 'label-tally', task], () => labelTally(task)) }));
  const readings = asked.map(({ task, answer }) => ({ task, reading: answer?.kind === 'outcome' ? answer.body : null }));
  return {
    counts: Object.fromEntries(readings.map(({ task, reading }) => [task, reading?.kind === 'count' ? reading.total : null])) as Record<LabelTask, number | null>,
    unread: readings.flatMap(({ task, reading }) => (reading?.kind === 'unavailable' ? [task] : [])),
    fetching: asked.some(({ fetching }) => fetching),
  };
}

/**
 * 面单。货受理以后替它向渠道买面单：系统在定好的几家里选最便宜的，也可以指定一家；渠道的结果、作废、换单、交接清单都在这一页。
 * 从哪几家里选也在这里定，历次比价翻得到。
 */
export function LabelsPage() {
  const held = useHeldGrants();
  const may = (decision: string) => mayMakeDecision(held, decision);
  const names = useLabelNames();
  const { connected } = useEndpoints();
  const { counts, unread, fetching } = useTallies();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<Place>(() => placeOf(ownHash()));
  const { show, task } = place;
  const [look, setLook] = useTabViewState<ChannelLook>('labels.channels.look', 'routes', false);
  const [picked, setPicked] = useTabViewState<LabelPicked | null>('labels.picked', null, false);
  const [ticked, setTicked] = useTabViewState<readonly UnlabelledShipmentRow[]>('labels.ticked', [], false);
  const [form, setForm] = useState<{ form: LabelForm; key: number } | null>(null);
  const [json, setJson] = useState(false);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => {
    setForm(null);
    setJson(false);
  });
  const { leave } = guard;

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
      if (to.show !== show) setSearch('');
      write(to);
    });
  const openForm = (next: LabelForm) => setForm({ form: next, key: (serial.current += 1) });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = placeOf(hash);
    const [shipment, decision] = [hashQueryValue(hash, 'shipment'), hashQueryValue(hash, 'decision')];
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    if (to.show === show && to.task === task && !shipment && !decision) return;
    leave(() => {
      setPlace(to);
      write(to);
      setPicked(shipment ? { kind: 'shipment', id: shipment } : decision ? { kind: 'decision', id: decision } : null);
      if (shipment && may(labelOperation)) openForm({ kind: 'issue', shipments: [shipment] });
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(arrive, []);

  // ── 右栏 ──
  const start = (next: LabelForm) => leave(() => openForm(next));
  const open = (next: LabelPicked) => leave(() => setPicked(next));
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: LabelPicked | null) => leave(() => (form && !next ? undefined : setPicked(next)));
  const take = (next: LabelForm, from: LabelPicked) =>
    leave(() => {
      setPicked(from.id ? from : null);
      openForm(next);
    });
  const done = (said: string, results: readonly Settled[]) => {
    const was = form?.form;
    guard.settle();
    addToast({ type: 'success', title: '办好了', message: said, duration: said.length > 40 ? 6_000 : undefined });
    // 出好的接着看那一笔：面单号、文件和下一步都在上面。
    const made = results.find((result) => result.transaction)?.transaction;
    if (made && (was?.kind === 'issue' || was?.kind === 'rule')) setPicked({ kind: 'transaction', id: made });
    else if (was?.kind === 'sourcing' && was.scope) setPicked({ kind: 'scope', id: was.scope });
  };
  const books = useRouteBooks(show === 'channels' || picked?.kind === 'decision' || picked?.kind === 'scope' || picked?.kind === 'route');
  const manifests = useManifests(show === 'manifests' || picked?.kind === 'manifest');
  const shared = { names, may, connected, onForm: start, onOpen: open, onClose: () => setPicked(null) };
  const detail = () => {
    if (!picked?.id) return null;
    const { kind, id } = picked;
    if (kind === 'transaction') return <TransactionSheet key={id} id={id} {...shared} />;
    if (kind === 'shipment') return <UnlabelledSheet key={id} id={id} {...shared} />;
    if (kind === 'decision') return <DecisionSheet key={id} id={id} books={books} {...shared} />;
    if (kind === 'manifest') {
      const manifest = manifests.rows?.find((row) => row.manifest === id);
      return manifest ? <ManifestSheet key={id} manifest={manifest} {...shared} /> : null;
    }
    if (!books.ready || books.sourcings === null) return null;
    const cut = id.indexOf('|');
    return <ScopeSheet key={id} id={kind === 'route' ? id.slice(0, cut) : id} route={kind === 'route' ? id.slice(cut + 1) : undefined} books={books} {...shared} />;
  };
  const side = form ? <LabelFormSheet key={form.key} form={form.form} names={names} may={may} connected={connected} onOpen={open} onForm={start} onIssued={() => setTicked([])} onDirty={guard.onDirty} onClose={() => leave(() => undefined)} onDone={done} /> : detail();
  const pane = useSidePane('labels.split.layout', { open: !!side, min: 440 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(() => undefined) : setPicked(null)), onHelp: () => setHelping(true) });

  // ── 菜单 ──
  const onMenu = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>, from: LabelPicked, { forms, shipment, number, copies = [] }: MenuRow) => {
    event.preventDefault();
    const acts: SupplyMenuEntry[] = forms.map(({ label, form: next }) => ({ icon: Pencil, label, run: () => take(next, from) }));
    const sees: SupplyMenuEntry[] = [
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(from) },
      ...(shipment ? [{ icon: ExternalLink, label: '看运单', run: () => void (window.location.hash = shipmentDetailHash(shipment)) }] : []),
      ...(number ? [{ icon: Copy, label: '复制运单号', run: () => copy('运单号', number) }] : []),
      ...copies.map(({ what, value }) => {
        const count = value.split('\n').length;
        return { icon: Copy, label: `复制${what}${count > 1 ? `（${count} 个）` : ''}`, run: () => copy(what, value, count > 1 ? `${count} 个，一行一个` : value) };
      }),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries: acts.length ? [...acts, 'separator', ...sees] : sees });
  };
  const mayAny = [labelOperation, labelResultEntry, labelTieRuling, labelEndpointRegistration, labelSourcingRegistration].some(may);
  const others = (event: MouseEvent<HTMLButtonElement>) => {
    const [x, y] = under(event.currentTarget);
    setMenu({ x, y, label: '其他登法', entries: [{ icon: Pencil, label: '逐册登记、贴 JSON', run: () => leave(() => (setPicked(null), setJson(true))) }] });
  };

  if (json) {
    return (
      <>
        <LabelJsonPanel onDirty={guard.onDirty} onClose={() => leave(() => undefined)} />
        {guard.dialog}
      </>
    );
  }

  const tasks = labelTasks.filter((each) => each === task || (counts[each] ?? 0) > 0).map((each) => ({ task: each, text: taskText[each].text(counts[each]), why: taskText[each].why }));
  const table = { search, onSearch: setSearch, picked, onPick: pick, onForm: take, aside: !!side, blind: seesNoCustomer(held), names, may, onMenu };
  const looks = (
    <span role="group" aria-label="看哪一样" className="bp-seg type-body">
      {channelLooks.map(({ id, label }) => (
        <button key={id} type="button" aria-pressed={look === id} onClick={() => leave(() => (setPicked(null), setLook(id)))}>
          {label}
        </button>
      ))}
    </span>
  );
  const stage = () => {
    if (show === 'manifests')
      return (
        <ManifestsTable
          {...table}
          connected={connected}
          head={(parts) => (
            <ListBar parts={parts} input={searchRef}>
              <span className="type-body text-idpxyz-breadcrumb">{views[1].title}</span>
            </ListBar>
          )}
        />
      );
    if (show === 'channels') {
      if (look !== 'routes') return <DecisionsTable key={look} view={look} {...table} head={(parts) => <ListBar parts={parts} input={searchRef}>{looks}</ListBar>} />;
      return (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-4 py-1.5">
            {looks}
            {books.unread.length ? <span role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">{books.unread.join('、')}没有读到，刷新再看</span> : null}
          </div>
          <ChannelTree {...{ books, names, may, connected, search, searchRef, picked, onMenu }} onSearch={setSearch} onPick={pick} onForm={take} width={pane.listWidth} blocked={!!menu || helping || guard.asking || !!form} following={!!side && !form} />
        </>
      );
    }
    const why = (parts: Parameters<Parameters<typeof UnlabelledTable>[0]['head']>[0]) => (
      <ListBar parts={parts} input={searchRef}>
        <span className="type-body text-idpxyz-breadcrumb">{task ? taskText[task].why : '出过的都在这里，最近的在前'}</span>
      </ListBar>
    );
    if (task === 'unlabelled') return <UnlabelledTable {...table} head={why} ticked={ticked} onTick={setTicked} onAll={() => go({ task: '' })} />;
    if (task === 'tied') return <DecisionsTable key="awaiting" view="awaiting" {...table} head={why} />;
    return <TransactionsTable key={task} {...table} awaiting={task === 'awaiting'} connected={connected} head={why} onIssue={counts.unlabelled && !task ? () => go({ task: 'unlabelled' }) : undefined} />;
  };
  const main = (label: string, title: string, run: () => void) => (
    <Button type="button" size="sm" variant="default" className={primaryActionClass} title={title} onClick={run}>
      {label}
    </Button>
  );

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<LabelShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => go({ show: next, task: '' })}
          search={{
            ref: searchRef,
            value: search,
            label: '检索',
            title: '号码输全了最快',
            placeholder: show === 'manifests' ? '搜清单号、渠道账号、面单号…' : show === 'channels' ? (look === 'routes' ? '搜业务范围、渠道、账号…' : '搜包裹号、业务范围、比价编号…') : task === 'unlabelled' ? '搜运单号、客户单号、包裹号…' : labelSearchHint,
            onChange: setSearch,
          }}
          onHelp={() => setHelping(true)}
          refresh={{
            run: () => {
              invalidateAnswers(['shipment-request']);
              invalidateAnswers(['channel-selection']);
              if (show === 'channels') books.refresh();
            },
            busy: fetching || (show === 'channels' && books.refreshing),
          }}
        >
          {show === 'manifests' && may(labelOperation) ? main('做一张清单', '挑几张面单汇成一张，跟着货交给渠道', () => take({ kind: 'manifest' }, { kind: 'manifest', id: '' })) : null}
          {show === 'channels' && may(labelSourcingRegistration) ? main('定渠道', '给一个业务范围定从哪几家渠道里选', () => take({ kind: 'sourcing', scope: '' }, { kind: 'scope', id: '' })) : null}
          {mayAny ? (
            <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" onClick={others}>
              <MoreHorizontal aria-hidden className="mr-1 h-3.5 w-3.5" />
              其他登法
            </Button>
          ) : null}
        </WorkspaceHead>
        {show === 'labels' ? (
          <TaskBar tasks={tasks} task={task} onTask={(next) => go({ task: next })}>
            {unread.length ? <span role="status">{unread.map((each) => taskText[each].text(null)).join('、')}，这次没有读到，刷新再看</span> : null}
          </TaskBar>
        ) : null}
        <WorkspaceBody pane={pane} label={form ? '登记' : '详情'} refreshing={false} side={side}>
          {stage()}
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
                ['展开、收起业务范围', '→ ←'],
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
