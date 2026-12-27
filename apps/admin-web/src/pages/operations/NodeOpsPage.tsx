import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ClipboardList, CircleHelp, Copy, ExternalLink, Eye, Package, PackageOpen, Pencil, Plus, Scale } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { serverNow } from '../../query/server-clock';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { manualConsolidationDecision, manualReceptionDecision, mayMakeDecision, mayWriteRegistry, seesNoCustomer } from '../operator-grants';
import { usePlaceNames } from '../network/use-place-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, linkClass, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { bagStepLabels, noLastBag, type BagStep } from './bag-draft';
import { BagStepForm, PackForm, TakeOutForm } from './BagForms';
import type { BookMenuRow } from './book';
import { listDeliveryHandoverNotes, type DeliveryHandoverNoteRecord } from './delivery-scope-api';
import { headOf, listHandlingUnits, markOf, taskStep, taskText, type AskedNow, type HandlingUnit, type UnitAct } from './handling-units';
import { advicesShow, nodeOpsPage, nodeOpsShows, nodeOpsTasks, showOfTask, type NodeOpsShow, type NodeOpsTask, type UnitTask } from './node-ops-address';
import { recheckJob, weighTargetOf, type WeighTarget } from './node-ops-draft';
import { ConfirmNoteForm, DesignateForm, noLastWeighed, SupplementForm, VoidForm, WeighForm } from './NodeOpsForms';
import { NodePick } from './node-ops-parts';
import { confirmText, insideOf } from './node-ops-queues';
import { AdviceSheet, BagSheet, movesOf, NoteSheet, WeightSheet } from './NodeOpsSheets';
import { AdvicesTable, BagsTable, NotesTable, searchHints, UnitsTable, WeightsTable } from './NodeOpsTables';
import { listPreAdviceWindows, windowAt, windowText } from './pre-advice-window';
import { PreAdviceWindowForm } from './PreAdviceWindowForm';
import { ReceiveForm, type LastReceived } from './ReceiveForm';
import type { ActualMeasurementRecord, ConsolidationUnitRecord } from './records-api';
import { UnitSheet } from './UnitSheet';
import { useNodeOpsNames } from './use-node-ops-names';

const info = moduleInfoById[nodeOpsPage];
const views: readonly WorkspaceView<NodeOpsShow>[] = [
  { id: 'units', label: '收到的货', icon: Package, title: '网点收到的每件货：是谁的、称过没有、现在在哪' },
  { id: 'notes', label: '送货单', icon: ClipboardList, title: '送货的单位到网点交货开的单子，和客户事先报的预报' },
  { id: 'bags', label: '集包', icon: PackageOpen, title: '装了哪几件、封好没有' },
  { id: 'weights', label: '称重记录', icon: Scale, title: '每一次称重量方，称错了的在这里作废' },
];
const papers = [
  { id: 'notes', label: '送货单' },
  { id: 'advices', label: '预报' },
] as const;
type Paper = (typeof papers)[number]['id'];

interface Place {
  show: NodeOpsShow;
  task: NodeOpsTask | '';
}
const placeOf = (hash: string): Place => {
  const [show, task] = [hashQueryValue(hash, 'show'), hashQueryValue(hash, 'task')];
  const queue = nodeOpsTasks.find((each) => each === task) ?? '';
  return { show: queue ? showOfTask(queue) : show === advicesShow ? 'notes' : (nodeOpsShows.find((each) => each === show) ?? 'units'), task: queue };
};
/** 地址点名看送货单还是预报；没点名的留在上回看的那一段。 */
const paperOf = (hash: string): Paper | null => {
  if (hashQueryValue(hash, 'show') === advicesShow) return 'advices';
  return placeOf(hash).show === 'notes' && (hashQueryValue(hash, 'open') || hashQueryValue(hash, 'task')) ? 'notes' : null;
};
const placeHash = (hash: string, { show, task }: Place) => Object.entries({ show: show === 'units' ? '' : show, task, open: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);

type OpenForm =
  | { kind: 'receive' }
  | { kind: 'designate' | 'supplement'; unit: HandlingUnit }
  | { kind: 'weigh'; target: WeighTarget; title: string; before?: ActualMeasurementRecord }
  | { kind: 'void'; measurement: ActualMeasurementRecord; title: string }
  | { kind: 'confirm'; note: DeliveryHandoverNoteRecord }
  | { kind: 'bag'; step: 'open' }
  | { kind: 'bag'; step: BagStep; bag: ConsolidationUnitRecord; inside: readonly string[] }
  | { kind: 'window' };

/**
 * 网点作业。货到网点：收进来、认是谁的、称重，装袋、交出去。扫描终端报来的都在这里看得到；没有终端的网点在这里照单据手工登。
 * 系统认不出是谁的货，也在这里由人看过货来定。
 */
export function NodeOpsPage() {
  const held = useHeldGrants();
  const may = (decision: string) => mayMakeDecision(held, decision);
  const names = useNodeOpsNames();
  const places = usePlaceNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<Place>(() => placeOf(ownHash()));
  const { show, task } = place;
  const [node, setNode] = useTabViewState('node-ops.node', '', false);
  const [paper, setPaper] = useTabViewState<Paper>('node-ops.paper', 'notes', false);
  const [picked, setPicked] = useTabViewState<string | null>('node-ops.picked', null, false);
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  // 上一次填的留在页上：表单一办完就收掉，自己记不住。
  const [lastReceived, setLastReceived] = useState<LastReceived>({ node: '', deliveredBy: '' });
  const [lastWeighed, setLastWeighed] = useState(noLastWeighed);
  const [lastBag, setLastBag] = useState(noLastBag);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [checking, setChecking] = useState(false);
  const [asked, setAsked] = useState<{ unit: string; now: AskedNow } | null>(null);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;

  // 胶囊上的数跟着顶上选的网点走：人管的是自己那个网点。
  const units = useAnswer(['operations', 'units-tally', node], () => listHandlingUnits({ pageSize: 20, filters: { node: node ? [node] : [] } }));
  const notes = useAnswer(['operations', 'notes-tally', node], () => listDeliveryHandoverNotes({ pageSize: 20, selectors: node ? { node } : {} }));
  const onAdvices = show === 'notes' && paper === 'advices' && !task;
  const windows = useAnswer(['operations', 'pre-advice-windows'], listPreAdviceWindows, { enabled: onAdvices });
  const windowsRead = windows.answer?.kind === 'outcome' ? windows.answer.body.windows : null;
  const countOf = (each: NodeOpsTask): number | null => {
    const answer = each === 'confirm' ? notes.answer : units.answer;
    if (answer?.kind !== 'outcome') return null;
    const [facet, value] = each === 'confirm' ? ['awaiting', 'true'] : ['nextStep', taskStep[each]];
    return answer.body.facets?.[facet]?.find((entry) => entry.value === value)?.count ?? 0;
  };

  // ── 地址 ──
  const write = (next: Place) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', placeHash(window.location.hash, next));
    noted.current();
  };
  const go = (next: Partial<Place>) =>
    leave(() => {
      const to = { ...place, ...next };
      if (to.task === 'confirm') setPaper('notes');
      setPlace(to);
      setPicked(null);
      write(to);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = placeOf(hash);
    const open = hashQueryValue(hash, 'open');
    const section = paperOf(hash);
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      if (section) setPaper(section);
      // 队里的件数是全部网点的，点进来就看全部网点的。
      if (to.task) setNode('');
      setPlace(to);
      write(to);
      setPicked(open || null);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const open = hashQueryValue(ownHash(), 'open');
    const section = paperOf(ownHash());
    if (section) setPaper(section);
    if (task) setNode('');
    if (open) setPicked(open);
    write(place);
  }, []);

  // ── 右栏 ──
  const openForm = (next: OpenForm, beside?: string) =>
    leave(() => {
      if (beside) setPicked(beside);
      setForm({ ...next, key: (serial.current += 1) });
    });
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setPicked(next)));
  const said = (title: string, message: string) => addToast({ type: 'success', title, message, duration: message.length > 40 ? 6_000 : undefined });

  /** 再核对一次：没有要填的，按下去就办。 */
  const recheck = async (unit: HandlingUnit) => {
    if (checking) return;
    setChecking(true);
    setAsked(null);
    const reading = await recheckJob(unit, (parcel) => `包裹 ${parcelNoOf(parcel)}`, (now) => setAsked({ unit: unit.unit, now })).run(serverNow().toISOString());
    setChecking(false);
    invalidateAnswers(['operations']);
    addToast({ type: reading.done ? 'success' : 'warning', title: reading.done ? '核对过了' : '没核对成', message: reading.text, duration: 6_000 });
  };
  const act = (what: UnitAct, unit: HandlingUnit) => {
    if (what === 'recheck') return leave(() => (setPicked(unit.unit), void recheck(unit)));
    if (what === 'weigh') return openForm({ kind: 'weigh', target: weighTargetOf(unit), title: titleOf(unit), before: unit.measurement }, unit.unit);
    return openForm({ kind: what, unit }, unit.unit);
  };
  /** 称完一件接着称下一件：在「没称重」那一队里才接。 */
  const weighNext = async (done: string) => {
    const answer = await listHandlingUnits({ sort: 'waitingSince', pageSize: 20, filters: { nextStep: [taskStep.weigh], node: node ? [node] : [] } });
    const next = answer.kind === 'outcome' ? answer.body.units.find((unit) => unit.unit !== done) : undefined;
    if (next) act('weigh', next);
    else setPicked(null);
  };
  const done = (title: string) => (message: string) => {
    guard.settle();
    setAsked(null);
    said(title, message);
  };
  const sheet = { names, onDirty: guard.onDirty, onClose: () => leave(() => undefined) };
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    switch (open.kind) {
      case 'receive':
        return (
          <ReceiveForm
            key={open.key}
            {...sheet}
            node={node}
            last={lastReceived}
            onLast={setLastReceived}
            onReceived={(message, tag) => {
              done('登好了')(message);
              if (tag && show === 'units' && !task) setPicked(tag);
            }}
          />
        );
      case 'designate':
        return <DesignateForm key={open.key} {...sheet} unit={open.unit} onDone={done('记下了')} />;
      case 'supplement':
        return <SupplementForm key={open.key} {...sheet} unit={open.unit} onDone={done('补录了')} />;
      case 'weigh':
        return (
          <WeighForm
            key={open.key}
            {...sheet}
            target={open.target}
            title={open.title}
            before={open.before}
            last={lastWeighed}
            onLast={setLastWeighed}
            onDone={(message) => {
              done('登好了')(message);
              if (task === 'weigh') void weighNext(open.target.id);
            }}
          />
        );
      case 'void':
        return <VoidForm key={open.key} {...sheet} measurement={open.measurement} title={open.title} last={lastWeighed} onDone={done('作废了')} />;
      case 'bag': {
        const bagged = { ...sheet, last: lastBag, onLast: setLastBag, onDone: (message: string, bag: string) => (done('登好了')(message), setPicked(bag)) };
        if (open.step === 'open') return <PackForm key={open.key} {...bagged} />;
        if (open.step === 'pack') return <PackForm key={open.key} {...bagged} bag={open.bag} />;
        if (open.step === 'takeOut') return <TakeOutForm key={open.key} {...bagged} bag={open.bag} inside={open.inside} />;
        return <BagStepForm key={open.key} {...bagged} step={open.step} bag={open.bag} />;
      }
      case 'window':
        return <PreAdviceWindowForm key={open.key} {...sheet} windows={windowsRead ?? []} onDone={done('定好了')} />;
      default:
        return <ConfirmNoteForm key={open.key} {...sheet} note={open.note} onDone={done('记下了')} />;
    }
  };
  const confirm = (note: DeliveryHandoverNoteRecord) => openForm({ kind: 'confirm', note }, note.noteId);
  const weighBag = (bag: ConsolidationUnitRecord) => openForm({ kind: 'weigh', target: { kind: 'CONSOLIDATION_UNIT', id: bag.unitId, node: '', basis: bag.openedSourceId, late: bag.phase === 'CLOSED' }, title: `袋子 ${bag.unitId}` }, bag.unitId);
  /** 取货要先知道里面有哪几件：右栏开着的、右键点的都现读一遍，不拿旧的来勾。 */
  const stepBag = async (step: BagStep, bag: ConsolidationUnitRecord) => {
    if (step !== 'takeOut') return openForm({ kind: 'bag', step, bag, inside: [] }, bag.unitId);
    const moves = await movesOf(bag.unitId);
    if (moves.kind !== 'outcome') return addToast({ type: 'warning', title: bagStepLabels[step], message: '没有读到里面有哪几件，再按一次。' });
    openForm({ kind: 'bag', step, bag, inside: insideOf(bag.unitId, moves.body).map((move) => move.member) }, bag.unitId);
  };
  const voidWeight = (measurement: ActualMeasurementRecord) => openForm({ kind: 'void', measurement, title: measurement.objectId }, measurement.sourceId);
  const look = { names, may, onClose: () => setPicked(null) };
  const sheetOf = (id: string): ReactNode => {
    if (show === 'units') return <UnitSheet key={id} tag={id} {...look} asked={asked?.unit === id ? asked.now : undefined} onAct={act} />;
    if (show === 'bags') return <BagSheet key={id} id={id} {...look} onStep={(step, bag) => void stepBag(step, bag)} onWeigh={weighBag} />;
    if (show === 'weights') return <WeightSheet key={id} id={id} {...look} onVoid={voidWeight} />;
    return paper === 'advices' ? <AdviceSheet key={id} id={id} {...look} /> : <NoteSheet key={id} id={id} {...look} onConfirm={confirm} />;
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('node-ops.split.layout', { open: !!side, min: 440 });
  const mayReceive = may(manualReceptionDecision);
  // 看着集包时，头上那一枚就是开袋。
  const starts = show === 'bags' ? { may: may(manualConsolidationDecision), label: '开袋', title: '照装袋单，开一个新袋子，把货装进去', run: () => openForm({ kind: 'bag', step: 'open' }) } : { may: mayReceive, label: '收货登记', title: '没有扫描终端的，照收货单把收到的货登进来', run: () => openForm({ kind: 'receive' }) };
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

  const textOf = (each: NodeOpsTask) => (each === 'confirm' ? confirmText : taskText[each]);
  const tasks = nodeOpsTasks.filter((each) => each === task || (countOf(each) ?? 0) > 0).map((each) => ({ task: each, text: textOf(each).text(countOf(each)), why: textOf(each).why }));
  const unread = [units.answer, notes.answer].some((answer) => answer && answer.kind !== 'outcome' && answer.kind !== 'notGranted');
  const table = { search, onSearch: setSearch, picked, onPick: pick, aside: !!side, blind: seesNoCustomer(held), names, may, onMenu };
  const nodePick = (
    <span className="w-56">
      <NodePick places={places} value={node} onChange={(value) => leave(() => (setPicked(null), setNode(value)))} />
    </span>
  );
  const bar = (first: ReactNode) => (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {first}
      {extra}
    </ListBar>
  );
  const why = task ? <span className="type-body text-idpxyz-breadcrumb">{textOf(task).why}</span> : null;
  const filed = { node, onAllNodes: () => setNode('') };
  const tableOf = (): ReactNode => {
    const key = `${show}/${paper}/${task}/${landing}`;
    if (show === 'bags') return <BagsTable key={key} {...table} onStep={(step, bag) => void stepBag(step, bag)} onWeigh={weighBag} head={bar(null)} />;
    if (show === 'weights') return <WeightsTable key={key} {...table} onVoid={voidWeight} head={bar(null)} />;
    if (show === 'units') return <UnitsTable key={key} {...table} {...filed} task={task as UnitTask | ''} onAct={act} onAll={() => go({ task: '' })} head={bar(<>{nodePick}{why}</>)} />;
    const segment = (
      <span role="group" aria-label="看哪一样" className="bp-seg type-body">
        {papers.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={paper === id} onClick={() => leave(() => (setPicked(null), setPaper(id)))}>
            {label}
          </button>
        ))}
      </span>
    );
    if (onAdvices) {
      const standing = windowsRead && windowAt(windowsRead, serverNow().getTime());
      const mayFix = mayWriteRegistry(held);
      const fix = windowsRead ? (
        <span className="flex flex-wrap items-center gap-2 type-body text-idpxyz-breadcrumb">
          {standing ? `${windowText(standing)}的算数` : '公司还没定预报多早多晚算数，照预报认不出客户自己编的号'}
          {mayFix ? (
            <button type="button" className={linkClass} onClick={() => openForm({ kind: 'window' })}>
              {standing ? '改' : '去定'}
            </button>
          ) : null}
        </span>
      ) : null;
      return <AdvicesTable key={key} {...table} {...filed} head={bar(<>{segment}{nodePick}{fix}</>)} />;
    }
    return <NotesTable key={key} {...table} {...filed} awaiting={task === 'confirm'} onConfirm={confirm} onAll={() => go({ task: '' })} head={bar(<>{task ? null : segment}{nodePick}{why}</>)} />;
  };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<NodeOpsShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => go({ show: next, task: '' })}
          search={{ ref: searchRef, value: search, label: '检索', title: '扫一下货上的条码也行', placeholder: searchHints[show === 'notes' ? paper : show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => invalidateAnswers(['operations']), busy: units.fetching || notes.fetching || checking }}
        >
          {starts.may ? (
            <Button type="button" size="sm" className={primaryActionClass} title={starts.title} onClick={starts.run}>
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              {starts.label}
            </Button>
          ) : null}
        </WorkspaceHead>
        <TaskBar tasks={tasks} task={task} onTask={(next) => go(next ? { show: showOfTask(next), task: next } : { task: '' })}>
          {unread ? <span role="status">有几件等人办，这次没有读到，刷新再看</span> : null}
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
            {mayReceive || may(manualConsolidationDecision) ? <KeyTable title="收货、装袋" lines={[['下一件', 'Enter'], ['一次贴一串号', 'Ctrl V']]} /> : null}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
const titleOf = (unit: HandlingUnit): string => markOf(headOf(unit)) || unit.unit;
