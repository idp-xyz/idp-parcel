import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CalendarClock, CircleHelp, ClipboardList, Copy, ExternalLink, Eye, Handshake, Pencil, Plus, RefreshCw, Route, TimerReset, Truck } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { entryLinkOf, hashWithoutEntryLink, type EntryLink } from '../../templates/entry-link';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { commissionRevisionDecision, commissionSubmissionDecision, dispatchReaskDecision, dispatchTaskDecision, manualTransportFactDecision, mayMakeDecision, seesNoCustomer, segmentClosureDecision } from '../operator-grants';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import type { BookMenuRow } from './book';
import { AnswerForm, CommissionForm, RecostForm, ReviseForm, VoidCostForm, type CommissionSeed } from './CommissionForms';
import { DispatchForm, ResultForm, RevokeForm, SettleForm, SignForm, type DispatchSeed } from './DeliveryForms';
import { HandoverForm, type HandoverSeed } from './HandoverForm';
import type { BookingRequestRecord } from './records-api';
import { quietHoursText } from './segment-auto-closure';
import { listSegmentRecords, segmentConditions, type ActualFulfillmentSegmentRecord } from './segment-records';
import { SegmentAutoClosureDialog } from './SegmentAutoClosureDialog';
import { CloseForm, CoverForm, ReleaseForm, StopForm } from './SegmentForms';
import { SegmentSheet } from './SegmentSheet';
import { showOfTask, transportPage, transportPlaceOf, transportTasks, type DeliveryTask, type ScheduleSection, type SegmentTask, type TransportShow, type TransportTask } from './transport-address';
import { readCommissionWorkbench, type WorkbenchCommission, type WorkbenchOccurrence } from './transport-commissions';
import { goodsText, nodeSide, partySide, reaskDispatches } from './transport-draft';
import { carrierOf, deliveryStep, segmentQueue, taskText, type DeliveryAct, type SegmentAct } from './transport-queues';
import { listDeliveryStandings, listUncosted, type DeliveryStandingRecord, type HandoverSheetRecord, type UncostedRecord } from './transport-registers';
import { BookingSheet, BounceSheet, CommissionSheet, DeliverySheet, DocumentSheet, HandoverSheet, ScheduleSheet } from './TransportSheets';
import { BookingsTable, BouncesTable, CommissionsTable, DeliveriesTable, DocumentsTable, HandoversTable, SchedulesTable, sectionLabels, SegmentsTable, transportHints, UncostedTable } from './TransportTables';
import { useSegmentAutoClosure } from './use-segment-auto-closure';
import { useTransportNames } from './use-transport-names';

const info = moduleInfoById[transportPage];
const views: readonly WorkspaceView<TransportShow>[] = [
  { id: 'segments', label: '运输段', icon: Route, title: '货交给一家承运商就起算一段：谁在运、还有几件在路上、供应商成本算没算' },
  { id: 'deliveries', label: '派送', icon: Truck, title: '送到收件人手上的那一程：派了没有、送到没有、谁签收的' },
  { id: 'handovers', label: '交接单', icon: Handshake, title: '货从一家转到另一家手上的单子' },
  { id: 'commissions', label: '委托', icon: ClipboardList, title: '委托哪家承运商、照哪份协议运' },
  { id: 'schedules', label: '班次与订舱', icon: CalendarClock, title: '几时有车、有飞机，订到了没有' },
];

interface Place {
  show: TransportShow;
  task: TransportTask | '';
}
const placeHash = (hash: string, { show, task }: Place, section: ScheduleSection) =>
  Object.entries({ show: show === 'segments' || task ? '' : show === 'schedules' ? section : show, task, open: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);

/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task }: Place, section: ScheduleSection, search: string) => JSON.stringify([show, show === 'schedules' ? section : '', task, search]);

type OpenForm =
  | { kind: 'handover'; seed: HandoverSeed }
  | { kind: 'dispatch'; seed: DispatchSeed; again?: boolean }
  | { kind: 'result' | 'sign' | 'confirm' | 'revoke'; row: DeliveryStandingRecord }
  | { kind: 'cover' | 'close' | 'release'; segment: ActualFulfillmentSegmentRecord }
  | { kind: 'stop'; segment: ActualFulfillmentSegmentRecord; objects: readonly string[] }
  | { kind: 'commission'; seed: CommissionSeed }
  | { kind: 'revise'; commission: WorkbenchCommission }
  | { kind: 'void' | 'recost'; segment: string; head: WorkbenchOccurrence }
  | { kind: 'answer'; row: BookingRequestRecord };

const textAt = (value: string | string[] | undefined): string => (typeof value === 'string' ? value : '');
const listAt = (value: string | string[] | undefined): string[] => (Array.isArray(value) ? value : value ? [value] : []);

/**
 * 运输。货交出去以后的事都在这里：交接单、一段段由谁运、派送到签收、委托与供应商成本、班次与订舱。承运商的接口和作业设备报来的都看得到；
 * 没有接口的照纸质单据在这里手工登。
 */
export function TransportPage() {
  const held = useHeldGrants();
  const may = (decision: string) => mayMakeDecision(held, decision);
  const names = useTransportNames();
  const operators = useOperatorNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<Place>(() => transportPlaceOf(ownHash()));
  const { show, task } = place;
  const [section, setSection] = useTabViewState<ScheduleSection>('transport.section', 'schedules', false);
  const [picked, setPicked] = useTabViewState<string | null>('transport.picked', null, false);
  // 各张表「只看哪一种」选着的。离开这一页再回来还在；从别处点进来的看的是整张，不带着它。
  const [kinds, setKinds] = useTabViewState<Readonly<Record<string, string>>>('transport.kinds', {}, false);
  const lastLook = useTabViewRef('transport.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [ruling, setRuling] = useState(false);
  const [asking, setAsking] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const [round, setRound] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;
  const autoClosure = useSegmentAutoClosure();
  const { quietHours } = autoClosure.state;

  const queued = (each: SegmentTask) => listSegmentRecords(segmentConditions('actual-fulfillment-segment', { pageSize: 20, filters: segmentQueue(each, !!quietHours) }));
  const closing = useAnswer(['operations', 'segments-closing', quietHours ? 'stuck' : 'all'], () => queued('close'), { enabled: autoClosure.state.known });
  const unadopted = useAnswer(['operations', 'segments-unadopted'], () => queued('adopt'));
  const deliveries = useAnswer(['operations', 'deliveries-tally'], () => listDeliveryStandings({ pageSize: 20 }));
  const uncosted = useAnswer(['operations', 'uncosted-tally'], () => listUncosted({ pageSize: 20 }));
  const countOf = (each: TransportTask): number | null => {
    if (each === 'adopt') return unadopted.answer?.kind === 'outcome' ? (unadopted.answer.body.page.total ?? unadopted.answer.body.segments.length) : null;
    if (each === 'uncosted') return uncosted.answer?.kind === 'outcome' ? (uncosted.answer.body.page.total ?? uncosted.answer.body.unformed.length) : null;
    if (each === 'close') return closing.answer?.kind === 'outcome' ? (closing.answer.body.page.total ?? closing.answer.body.segments.length) : null;
    return deliveries.answer?.kind === 'outcome' ? (deliveries.answer.body.facets?.nextStep?.find(({ value }) => value === deliveryStep[each])?.count ?? 0) : null;
  };

  // ── 地址 ──
  const write = (next: Place, at: ScheduleSection = section) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', placeHash(window.location.hash, next, at));
    noted.current();
  };
  const go = (next: Partial<Place>) =>
    leave(() => {
      const to = { ...place, ...next };
      setPlace(to);
      setPicked(null);
      if (to.task === 'uncosted') setKinds((now) => ({ ...now, uncosted: '' }));
      write(to);
    });
  const turn = (next: ScheduleSection) =>
    leave(() => {
      setPicked(null);
      setSection(next);
      write(place, next);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const { section: at, ...to } = transportPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    const link = entryLinkOf(hash);
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    if (link) window.history.replaceState(window.history.state, '', hashWithoutEntryLink(window.location.hash));
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setKinds({});
      if (at) setSection(at);
      const here = link ? { show: showOfLink(link), task: '' as const } : to;
      setPlace(here);
      write(here, at ?? section);
      setPicked(open || null);
      if (link) void follow(link);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const hash = ownHash();
    const open = hashQueryValue(hash, 'open');
    const link = entryLinkOf(hash);
    const at = transportPlaceOf(hash).section;
    if (open || link || lastLook.current !== lookAt(place, at ?? section, search)) setKinds({});
    if (at) setSection(at);
    if (open) setPicked(open);
    if (link) window.history.replaceState(window.history.state, '', hashWithoutEntryLink(window.location.hash));
    const here = link ? { show: showOfLink(link), task: '' as const } : place;
    if (link) setPlace(here);
    write(here, at ?? section);
    if (link) void follow(link);
  }, []);
  useEffect(() => {
    lastLook.current = lookAt(place, section, search);
  }, [place, section, search]);

  // ── 右栏 ──
  const openForm = (next: OpenForm, beside?: string) =>
    leave(() => {
      if (beside) setPicked(beside);
      setForm({ ...next, key: (serial.current += 1) });
    });
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setPicked(next)));
  const said = (title: string, message: string, type: 'success' | 'warning' = 'success') => addToast({ type, title, message, duration: message.length > 40 ? 6_000 : undefined });

  const onSegment = (act: SegmentAct, segment: ActualFulfillmentSegmentRecord) => openForm({ kind: act === 'adopt' ? 'cover' : 'close', segment }, segment.segment);
  const onDelivery = (act: DeliveryAct, row: DeliveryStandingRecord) => {
    if (act === 'dispatch') return openForm({ kind: 'dispatch', seed: { objects: [row.object] } }, row.object);
    if (act === 'again') return openForm({ kind: 'dispatch', again: true, seed: { objects: [row.object], place: row.task?.place, conditions: row.task?.conditions } }, row.object);
    return openForm({ kind: act, row }, row.object);
  };
  /** 别页带着单据送人过来：开对应的那张表单，已知的几格带上。认得的货先读它到哪一步，轮不到这一步的只开它的详情。 */
  const follow = async ({ targetId, values }: EntryLink) => {
    if (targetId === 'handover') {
      if (!may(manualTransportFactDecision)) return said('登不了交接单', '要有「手工登记运输事实」授予的同事来登。', 'warning');
      const [from, to] = [textAt(values.releasedBy), textAt(values.receivedBy)];
      const node = textAt(values.receivingNode);
      return openForm({ kind: 'handover', seed: { numbers: goodsText(listAt(values.objects)), ...(from ? { from: partySide(from) } : {}), ...(node ? { to: nodeSide(node) } : to ? { to: partySide(to) } : {}) } });
    }
    const object = textAt(values.object) || listAt(values.objects)[0] || '';
    if (targetId === 'dispatch-task') {
      if (!may(dispatchTaskDecision)) {
        if (object) setPicked(object);
        return said('建不了派送任务', '要有「派送任务登记」授予的同事来建。', 'warning');
      }
      return openForm({ kind: 'dispatch', seed: { objects: listAt(values.objects), place: textAt(values.place), from: textAt(values.windowFrom), to: textAt(values.windowTo), conditions: textAt(values.conditions) } });
    }
    if (!object) return;
    setPicked(object);
    const answer = await listDeliveryStandings({ filters: { object: [object] } });
    const row = answer.kind === 'outcome' ? answer.body.goods.find((each) => each.object === object) : undefined;
    const wanted = deliverySteps[targetId];
    if (row && wanted?.includes(row.nextStep) && may(manualTransportFactDecision)) openForm({ kind: targetId === 'delivery' ? 'sign' : 'result', row }, object);
  };
  /** 没建成的派送任务，叫系统照现在的资料再建一次。 */
  const reask = async () => {
    if (asking) return;
    setAsking(true);
    const reading = await reaskDispatches(parcelNoOf);
    setAsking(false);
    invalidateAnswers(['operations']);
    said(reading.done ? '问过了' : '没问成', reading.text, reading.done ? 'success' : 'warning');
  };
  const done = (title: string) => (message: string) => {
    guard.settle();
    said(title, message);
  };
  const sheet = { names, onDirty: guard.onDirty, onClose: () => leave(() => undefined) };
  const mayCommission = may(commissionSubmissionDecision);
  const mayRevise = may(commissionRevisionDecision);
  const mayEnter = may(manualTransportFactDecision);
  const newCommission = (seed: CommissionSeed = {}) => openForm({ kind: 'commission', seed });
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    switch (open.kind) {
      case 'handover':
        return <HandoverForm key={open.key} {...sheet} seed={open.seed} onDone={done('登好了')} />;
      case 'dispatch':
        return <DispatchForm key={open.key} {...sheet} seed={open.seed} again={open.again} onDone={done('建好了')} />;
      case 'result':
        return <ResultForm key={open.key} {...sheet} row={open.row} onDone={done('登好了')} />;
      case 'sign':
        return <SignForm key={open.key} {...sheet} row={open.row} onDone={done('登好了')} />;
      case 'confirm':
        return <SettleForm key={open.key} {...sheet} row={open.row} onDone={done('定下来了')} />;
      case 'revoke':
        return <RevokeForm key={open.key} {...sheet} row={open.row} onDone={done('撤销了')} />;
      case 'cover':
        return <CoverForm key={open.key} {...sheet} row={open.segment} may={may} onCommission={mayCommission ? (row) => newCommission(commissionSeedOf(row)) : undefined} onDone={done('定好了')} />;
      case 'release':
        return <ReleaseForm key={open.key} {...sheet} row={open.segment} onDone={done('取消了')} />;
      case 'close':
        return <CloseForm key={open.key} {...sheet} row={open.segment} onDone={done('关了')} />;
      case 'stop':
        return <StopForm key={open.key} {...sheet} row={open.segment} objects={open.objects} onDone={done('记下了')} />;
      case 'commission':
        return <CommissionForm key={open.key} {...sheet} seed={open.seed} onDone={done('登好了')} />;
      case 'revise':
        return <ReviseForm key={open.key} {...sheet} commission={open.commission} onDone={done('换好了')} />;
      case 'void':
        return <VoidCostForm key={open.key} {...sheet} segment={open.segment} head={open.head} onDone={done('作废了')} />;
      case 'recost':
        return <RecostForm key={open.key} {...sheet} segment={open.segment} head={open.head} onDone={done('算好了')} />;
      default:
        return <AnswerForm key={open.key} {...sheet} row={open.row} onDone={done('登好了')} />;
    }
  };
  /** 给没算出成本的那一件换协议版本：照委托现在的样子换，按下去时读一次。 */
  const revise = async (row: Pick<UncostedRecord, 'commission'>, beside: string) => {
    const answer = await readCommissionWorkbench({ commission: row.commission });
    const commission = answer.kind === 'outcome' ? answer.body.commissions.find((each) => each.commission === row.commission) : undefined;
    if (commission) return openForm({ kind: 'revise', commission }, beside);
    said('换不了', answer.kind === 'outcome' ? '没有找到这份委托，请管系统的同事看。' : '这份委托这次没有读到，再按一次。', 'warning');
  };
  const look = { names, may, onClose: () => setPicked(null) };
  const costs = {
    onVoidCost: (segment: string, head: WorkbenchOccurrence) => openForm({ kind: 'void', segment, head }),
    onRecost: (segment: string, head: WorkbenchOccurrence) => openForm({ kind: 'recost', segment, head }),
  };
  /** 没交成的几件后来交成了：双方照原来那张带上。 */
  const handAgain = (row: HandoverSheetRecord, objects: readonly string[]) =>
    openForm({ kind: 'handover', seed: { numbers: goodsText(objects), from: sideOf(row.releasingNodes, row.releasedBy), to: sideOf(row.receivingNodes, row.receivedBy), onward: row.onwardNodes[0] ?? '', action: row.serviceActions[0] ?? '' } });
  const sheetOf = (id: string): ReactNode => {
    if (show === 'segments' || task === 'uncosted')
      return (
        <SegmentSheet
          key={id}
          {...look}
          {...costs}
          id={task === 'uncosted' ? id.split('|')[0] : id}
          quietHours={quietHours}
          onAct={onSegment}
          onRelease={(segment) => openForm({ kind: 'release', segment })}
          onStop={(segment, objects) => openForm({ kind: 'stop', segment, objects })}
        />
      );
    if (show === 'deliveries') return <DeliverySheet key={id} id={id} {...look} onAct={onDelivery} onRevoke={(row) => openForm({ kind: 'revoke', row })} />;
    if (show === 'handovers') return <HandoverSheet key={id} id={id} {...look} onAgain={handAgain} />;
    if (show === 'commissions') return <CommissionSheet key={id} id={id} {...look} {...costs} onRevise={(commission) => openForm({ kind: 'revise', commission })} />;
    if (section === 'bookings') return <BookingSheet key={id} id={id} {...look} onAnswer={(row) => openForm({ kind: 'answer', row })} />;
    if (section === 'documents') return <DocumentSheet key={id} id={id} {...look} />;
    if (section === 'bounces') return <BounceSheet key={id} id={id} {...look} />;
    return <ScheduleSheet key={id} id={id} {...look} />;
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('transport.split.layout', { open: !!side, min: 440 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || ruling || guard.asking, onClose: () => (form ? leave(() => undefined) : setPicked(null)), onHelp: () => setHelping(true) });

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

  const tasks = transportTasks.filter((each) => each === task || (countOf(each) ?? 0) > 0).map((each) => ({ task: each, text: taskText[each].text(countOf(each)), why: taskText[each].why }));
  const unread = autoClosure.state.failed || [closing.answer, unadopted.answer, deliveries.answer, uncosted.answer].some((answer) => answer && answer.kind !== 'outcome' && answer.kind !== 'notGranted');
  const kindOf = (of: string) => ({ kind: kinds[of] ?? '', onKind: (kind: string) => setKinds((now) => ({ ...now, [of]: kind })) });
  const table = { round, search, onSearch: setSearch, picked, onPick: pick, aside: !!side, blind: seesNoCustomer(held), names, may, onMenu };
  const bar = (first: ReactNode) => (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {first}
      {extra}
    </ListBar>
  );
  const whyClose = quietHours ? '别的到时系统自己关；这几段上的货都改判掉了，算不出几时关，要人来关' : autoClosure.state.failed ? '自动关段的规则这次没有读到，里面可能有到时系统自己会关的，刷新再看' : taskText.close.why;
  const why = task ? <span className="type-body text-idpxyz-breadcrumb">{task === 'close' ? whyClose : taskText[task].why}</span> : null;
  const all = () => go({ task: '' });
  const handOver = mayEnter ? () => openForm({ kind: 'handover', seed: {} }) : undefined;
  const commit = mayCommission ? () => newCommission() : undefined;
  const tableOf = (): ReactNode => {
    const key = `${show}/${show === 'schedules' ? section : ''}/${task}/${landing}`;
    if (task === 'uncosted') return <UncostedTable key={key} {...table} {...kindOf('uncosted')} mayRevise={mayRevise} onRevise={(row) => void revise(row, `${row.segment}|${row.object}`)} onAll={all} head={bar(why)} />;
    if (show === 'segments') {
      const rule =
        autoClosure.state.known && (!task || task === 'close') ? (
          <Button type="button" size="sm" variant="outline" className="whitespace-nowrap text-idpxyz-text" title="货都离开满多久，系统自己把段关掉" onClick={() => setRuling(true)}>
            <TimerReset aria-hidden className="mr-1 h-3.5 w-3.5" />
            {quietHours ? `离开满 ${quietHoursText(quietHours)}自动关` : '自动关段没开'}
          </Button>
        ) : null;
      return <SegmentsTable key={key} {...table} {...kindOf('segments')} task={task as SegmentTask | ''} quietHours={quietHours} onAct={onSegment} onAll={all} head={bar(<>{why}{rule}</>)} />;
    }
    if (show === 'deliveries') {
      const ask =
        task === 'dispatch' && may(dispatchReaskDecision) ? (
          <Button type="button" size="sm" variant="outline" className="whitespace-nowrap text-idpxyz-text" disabled={asking} title="资料补齐了的，叫系统现在就再建一次" onClick={() => void reask()}>
            <RefreshCw aria-hidden className="mr-1 h-3.5 w-3.5" />
            {asking ? '正在建…' : '叫系统再建一次'}
          </Button>
        ) : null;
      const dispatch = may(dispatchTaskDecision) ? (
        <Button type="button" size="sm" variant="outline" className="whitespace-nowrap text-idpxyz-text" title="照派送单抄号，建送货的、上门去收的任务" onClick={() => openForm({ kind: 'dispatch', seed: { objects: [] } })}>
          <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
          照派送单建任务
        </Button>
      ) : null;
      return <DeliveriesTable key={key} {...table} task={task as DeliveryTask | ''} onAct={onDelivery} onAll={all} head={bar(<>{why}{ask}{dispatch}</>)} />;
    }
    if (show === 'handovers') return <HandoversTable key={key} {...table} {...kindOf('handovers')} onNew={handOver} head={bar(null)} />;
    if (show === 'commissions') return <CommissionsTable key={key} {...table} onNew={commit} head={bar(null)} />;
    const seg = (
      <span role="group" aria-label="看哪一样" className="bp-seg type-body">
        {sectionLabels.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={section === id} onClick={() => turn(id)}>
            {label}
          </button>
        ))}
      </span>
    );
    if (section === 'bookings') return <BookingsTable key={key} {...table} onAnswer={(row) => openForm({ kind: 'answer', row }, row.booking)} head={bar(seg)} />;
    if (section === 'documents') return <DocumentsTable key={key} {...table} {...kindOf('documents')} head={bar(seg)} />;
    if (section === 'bounces') return <BouncesTable key={key} {...table} head={bar(seg)} />;
    return <SchedulesTable key={key} {...table} head={bar(seg)} />;
  };
  const primary = show === 'commissions' ? (commit ? { label: '登委托', title: '把货委托给承运商运，写明照哪份协议', run: commit } : null) : show !== 'schedules' && handOver ? { label: '登交接单', title: '照双方签过字的交接单，登一次交接', run: handOver } : null;

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<TransportShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => go({ show: next, task: '' })}
          search={{ ref: searchRef, value: search, label: '检索', title: '运单号、包裹号、单号都行', placeholder: transportHints[task === 'uncosted' ? 'uncosted' : show === 'schedules' ? section : show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), invalidateAnswers(['operations']), autoClosure.reload()), busy: closing.fetching || deliveries.fetching || asking }}
        >
          {primary ? (
            <Button type="button" size="sm" className={primaryActionClass} title={primary.title} onClick={primary.run}>
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              {primary.label}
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
      <SegmentAutoClosureDialog open={ruling} onOpenChange={setRuling} state={autoClosure.state} mayWrite={may(segmentClosureDecision)} operatorText={(id) => operatorLabel(id, operators) ?? id} onChanged={() => (autoClosure.reload(), invalidateAnswers(['operations']))} />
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
/** 别页送来登的那一口，各在哪一步才登得了。 */
const deliverySteps: Readonly<Record<string, readonly string[]>> = { 'delivery-attempt': ['RECORD_RESULT', 'REDELIVER'], delivery: ['SIGN'] };
const showOfLink = ({ targetId }: EntryLink): TransportShow => (targetId === 'handover' ? 'handovers' : 'deliveries');
const sideOf = (nodes: readonly string[], parties: readonly string[]): string => (nodes[0] ? nodeSide(nodes[0]) : parties[0] ? partySide(parties[0]) : '');
/** 为这一段补一份委托：承运商与做什么照段上的，发出时间要早于它开始。 */
const roleOf: Readonly<Record<string, string>> = { LINEHAUL: '干线或接驳', FINAL_DELIVERY: '末端派送', OFFSITE_PICKUP: '上门揽收' };
const commissionSeedOf = (row: ActualFulfillmentSegmentRecord): CommissionSeed => ({ provider: carrierOf(row) ?? '', role: roleOf[row.serviceAction] ?? '', before: row.establishedAt });
