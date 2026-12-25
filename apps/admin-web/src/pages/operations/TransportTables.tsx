import type { ReactNode } from 'react';
import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { CatalogueConditions } from '../catalogue-query';
import { formatInstant } from '../moment';
import { deliveryPlaceReferenceWords } from '../shipment-request/manual-dispatch-link';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Numbered } from '../shipment-request/ShipmentTables';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { bookOf, Only, type BookProps } from './book';
import { parcelsNamed } from './handling-units';
import { Act, Moment, Quiet, Since, Standing, TwoLines, type NumberOf } from './node-ops-parts';
import { listTransportFulfillmentRecords, transportFulfillmentConditions, type BookingAnswerBounceRecord, type BookingRequestRecord, type CarrierMasterDocumentRecord, type TransportFulfillmentRegistry, type TransportScheduleRecord } from './records-api';
import { listSegmentRecords, segmentConditions, type ActualFulfillmentSegmentRecord } from './segment-records';
import { transportPage, type DeliveryTask, type ScheduleSection, type SegmentTask } from './transport-address';
import { useCommissionWorkbench } from './use-commission-workbench';
import {
  agreementText,
  amountText,
  bookingPill,
  bounceWhy,
  carrierWords,
  commissionLines,
  commissionLook,
  commissionNo,
  commissionPill,
  coverPill,
  adoptedNo,
  curedByRevision,
  deliverer,
  deliveryLook,
  deliveryNext,
  deliveryPill,
  documentKinds,
  documentLook,
  documentPill,
  mayAnswer,
  segmentKinds,
  segmentLook,
  segmentNote,
  segmentPill,
  segmentStep,
  serviceWord,
  sheetKinds,
  sheetLook,
  sheetNo,
  sheetPill,
  uncostedReasons,
  uncostedWhy,
  type CommissionLine,
  type DeliveryAct,
  type SegmentAct,
  type Step,
} from './transport-queues';
import { listDeliveryStandings, listHandoverSheets, listUncosted, type DeliveryStandingRecord, type HandoverSheetRecord, type UncostedRecord } from './transport-registers';
import type { TransportNames } from './use-transport-names';

// 运输页的几张表：运输段、派送、交接单、委托、没算出成本的，和班次与订舱那几段。点一行开右栏。

export interface TransportTableProps extends BookProps {
  names: TransportNames;
  may: (decision: string) => boolean;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
}
/** 「只看哪一种」选着的那一格，和换一格；归整页记着，从别处点进来时一起清掉。 */
interface Kinds {
  kind: string;
  onKind: (kind: string) => void;
}
const useFound = ({ search, round }: Pick<TransportTableProps, 'search' | 'round'>) => useParcelSearch(useSettledKeyword(search), round);
/** 运单号没认成时，搜不到不等于没有。 */
const unfound = (found: ReturnType<typeof useFound>, text: string) => (found.unread ? '运单号这次没有认成，刷新再搜' : text);
const { usePage, Book } = bookOf({ page: transportPage, prefix: 'transport', endpoint: 'GET /transport-fulfillment-records' });

export const transportHints = {
  segments: '搜运单号、段号、承运商…',
  deliveries: '搜运单号、签收人、派送任务号…',
  handovers: '搜运单号、交接单号、哪一家…',
  commissions: '搜委托号、承运商、运单号…',
  uncosted: '搜运单号、段号、委托号…',
  schedules: '搜班次号、网点编码…',
  bookings: '搜订舱号、委托号、班次号…',
  documents: '搜总单号、承运商…',
  bounces: '搜订舱号、答复号…',
} as const;

const Next = <Row, What extends string>({ step, row, onAct }: { step: Step<What> | null; row: Row; onAct: (act: What, row: Row) => void }) => {
  if (!step) return null;
  const act = step.act;
  return act ? <Act label={step.label} title={step.title} run={() => onAct(act, row)} /> : <Quiet title={step.title}>{step.label}</Quiet>;
};
const stepsOf = <Row, What extends string>(step: Step<What> | null, row: Row, onAct: (act: What, row: Row) => void) => {
  const act = step?.act;
  return step && act ? [{ label: step.label, run: () => onAct(act, row) }] : [];
};
const Name = ({ children }: { children: ReactNode }) => <span className="line-clamp-2 max-w-[14rem] break-words text-idpxyz-textBright">{children}</span>;
const Count = ({ children }: { children: ReactNode }) => <span className="font-mono">{children}</span>;
/** 一件货：运单号在上，包裹号在下；还没读到运单号的只有包裹号。 */
export function Goods({ object, numberOf }: { object: string; numberOf: NumberOf }) {
  const { documentNumber, note } = numberOf(object);
  const own = parcelNoOf(object);
  return <Numbered first={documentNumber ?? own} title={[object, note].filter(Boolean).join('\n')} second={documentNumber ? <>包裹 <span className="font-mono">{own}</span></> : note || undefined} />;
}
const goodsMenu = (object: string, numberOf: NumberOf) => {
  const { documentNumber, shipmentRequestId } = numberOf(object);
  return { shipment: shipmentRequestId, copies: [...(documentNumber ? [{ label: '运单号', value: documentNumber }] : []), { label: '包裹号', value: parcelNoOf(object) }] };
};
/** 收件地点存的是一份引用时说是哪一版，写的是地址就照写。 */
export const placeText = (place: string) => deliveryPlaceReferenceWords(place) ?? place;
/** 送货的时间只看到分；头尾同一天的不重复写日子。 */
export function windowOf(from: string, to: string): string {
  const [first, last] = [formatInstant(from, { precision: 'minute' }), formatInstant(to, { precision: 'minute' })];
  const day = formatInstant(to, { precision: 'day' });
  return `${first} 到 ${first.startsWith(day) ? last.slice(day.length + 1) : last}`;
}
const toMinute = (instant: string) => formatInstant(instant, { precision: 'minute' });

// ── 运输段 ──

export function SegmentsTable({ task, quietHours, kind, onKind, onAct, onAll, names, may, ...table }: TransportTableProps & Kinds & { task: SegmentTask | ''; quietHours?: number; onAct: (act: SegmentAct, segment: ActualFulfillmentSegmentRecord) => void; onAll: () => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`transport.sort.segments.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const page = usePage(`segments.${task || 'all'}`, segmentLook(found, names.parties, { task, kind: task ? '' : kind, sort: sort.dir === 1 ? 'establishedAt' : undefined, closesByItself: !!quietHours }), loadSegments, (body) => body.segments);
  const now = Date.now();
  const columns: WorkbenchColumn<ActualFulfillmentSegmentRecord>[] = [
    { key: 'segment', header: '运输段', render: (row) => <Numbered first={row.segment} title={row.segment} second={serviceWord(row.serviceAction)} /> },
    {
      key: 'carrier',
      header: '承运商',
      minListWidth: 560,
      render: (row) => {
        const { name, unsure } = carrierWords(row, names.who);
        return unsure ? <TwoLines title={unsure} first={row.handedTo ? name : <Quiet>{name}</Quiet>} second={row.handedTo ? '照交接单' : unsure} /> : <Name>{name}</Name>;
      },
    },
    { key: 'standing', header: '现在怎样', render: (row) => <Standing pill={segmentPill(row)} note={segmentNote(row, { quietHours, now, at: toMinute })} /> },
    { key: 'cover', header: '谁来运的', minListWidth: 700, render: (row) => <Standing pill={coverPill(row)} note={adoptedNo(row) || undefined} /> },
    { key: 'at', header: '开始时间', sortKey: 'at', minListWidth: 460, hideWhenDetailOpen: !task, render: (row) => <Moment at={row.establishedAt} /> },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Next step={segmentStep(row, may, task, quietHours)} row={row} onAct={onAct} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={transportHints.segments}
      keyOf={(row) => row.segment}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onKind('')}
      narrowed={!!kind && !task}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的运输段')}
      empty={
        task === 'adopt'
          ? { title: '都定好谁来运了', text: '每一段是委托承运商还是本公司自己运，都说清楚了。', action: { label: '看全部运输段', onClick: onAll } }
          : task === 'close'
            ? { title: '没有等关的段', text: '货都离开了、还没关的段会列在这里。', action: { label: '看全部运输段', onClick: onAll } }
            : { title: '还没有运输段', text: '货交给承运商，照交接单登一次交接，就从那时候起算一段。' }
      }
      extra={task ? null : <Only label="只看哪一种" all="全部运输段" options={segmentKinds} value={kind} onChange={onKind} />}
      menuOf={(row) => ({ steps: stepsOf(segmentStep(row, may, task, quietHours), row, onAct), copies: [{ label: '段号', value: row.segment }, ...(adoptedNo(row) ? [{ label: '委托号', value: adoptedNo(row) }] : [])] })}
    />
  );
}
const loadSegments = (conditions: CatalogueConditions, after: string | null) => listSegmentRecords(segmentConditions('actual-fulfillment-segment', conditions), after);

// ── 派送 ──

export function DeliveriesTable({ task, onAct, onAll, names, may, ...table }: TransportTableProps & { task: DeliveryTask | ''; onAct: (act: DeliveryAct, row: DeliveryStandingRecord) => void; onAll: () => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`transport.sort.deliveries.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const look = deliveryLook(found, { task, sort: task ? (sort.dir === 1 ? 'waitingSince' : '-waitingSince') : sort.dir === 1 ? 'updatedAt' : undefined });
  const page = usePage(`deliveries.${task || 'all'}`, look, listDeliveryStandings, (body) => body.goods);
  const numberOf = useParcelNumbers(page.rows.map((row) => row.object));
  const now = Date.now();
  const columns: WorkbenchColumn<DeliveryStandingRecord>[] = [
    { key: 'goods', header: '哪件货', render: (row) => <Goods object={row.object} numberOf={numberOf} /> },
    {
      key: 'carrier',
      header: '谁在派',
      minListWidth: 700,
      render: (row) => {
        const who = deliverer(row);
        return who ? <Name>{names.who(who)}</Name> : <Quiet>还没定</Quiet>;
      },
    },
    {
      key: 'place',
      header: '什么时候送到哪',
      minListWidth: 860,
      render: ({ task: at }) => (at ? <TwoLines title={at.place} first={<span className="whitespace-nowrap font-mono text-idpxyz-breadcrumb">{windowOf(at.windowFrom, at.windowTo)}</span>} second={<span className="line-clamp-1">{placeText(at.place)}</span>} /> : <Quiet>—</Quiet>),
    },
    {
      key: 'standing',
      header: '到哪一步',
      render: (row) => {
        const { pill, note } = deliveryPill(row);
        return <Standing pill={pill} note={note} />;
      },
    },
    { key: 'at', header: task ? '等了' : '最近动过', sortKey: 'at', width: task ? '104px' : undefined, minListWidth: 460, hideWhenDetailOpen: !task, render: (row) => (task ? <Since at={row.waitingSince} now={now} /> : <Moment at={row.updatedAt} />) },
    { key: 'next', header: '怎么办', width: '126px', render: (row) => <Next step={deliveryNext(row, may)} row={row} onAct={onAct} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={transportHints.deliveries}
      keyOf={(row) => row.object}
      columns={columns}
      sort={sort}
      onSort={setSort}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的货')}
      empty={
        task
          ? { title: '这一队没有了', text: '要人动手的都办完了；派送过的货都在全部里。', action: { label: '看全部派送', onClick: onAll } }
          : { title: '还没有派送过', text: '货交给派送的承运商以后，系统照路线建派送任务；等承运商送完，照签收单登结果。' }
      }
      menuOf={(row) => ({ ...goodsMenu(row.object, numberOf), steps: stepsOf(deliveryNext(row, may), row, onAct) })}
    />
  );
}

// ── 交接单 ──

const several = (ids: readonly string[], who: (id: string) => string) => (ids.length > 1 ? `${who(ids[0])} 等 ${ids.length} 家` : ids.length ? who(ids[0]) : '没写');
export const sheetParties = (row: Pick<HandoverSheetRecord, 'releasedBy' | 'receivedBy'>, who: (id: string) => string) => ({ from: several(row.releasedBy, who), to: several(row.receivedBy, who) });
export function HandoversTable({ onNew, kind, onKind, names, may: _may, ...table }: TransportTableProps & Kinds & { onNew?: () => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>('transport.sort.handovers', { key: 'at', dir: -1 });
  const found = useFound(table);
  const page = usePage('handovers', sheetLook(found, names.parties, { kind, sort: sort.dir === 1 ? 'judgedAt' : undefined }), listHandoverSheets, (body) => body.sheets);
  const columns: WorkbenchColumn<HandoverSheetRecord>[] = [
    { key: 'sheet', header: '交接单', render: (row) => <Numbered first={sheetNo(row)} title={row.scope} second={row.serviceActions.length ? row.serviceActions.map(serviceWord).join('、') : undefined} /> },
    {
      key: 'parties',
      header: '谁交给谁',
      render: (row) => {
        const { from, to } = sheetParties(row, names.who);
        return <TwoLines first={from} second={`交给 ${to}`} />;
      },
    },
    { key: 'count', header: '几件', minListWidth: 520, render: (row) => <Count>{row.objects}</Count> },
    { key: 'standing', header: '交接成了没有', render: (row) => <Standing pill={sheetPill(row)} /> },
    { key: 'onward', header: '接着送到', minListWidth: 860, render: (row) => (row.onwardNodes.length ? <Name>{row.onwardNodes.map(names.place).join('、')}</Name> : <Quiet>—</Quiet>) },
    { key: 'at', header: '交接时间', sortKey: 'at', minListWidth: 460, hideWhenDetailOpen: true, render: (row) => <Moment at={row.judgedAt} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={transportHints.handovers}
      keyOf={(row) => row.scope}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onKind('')}
      noMatch={unfound(found, '没有匹配的交接单')}
      empty={{ title: '还没有交接过', text: '货从网点交给承运商，或者两家之间转手，照交接单登一次；作业设备报来的也在这里。', action: onNew ? { label: '登交接单', onClick: onNew } : undefined }}
      extra={<Only label="只看哪一种" all="全部交接单" options={sheetKinds} value={kind} onChange={onKind} />}
      menuOf={(row) => ({ steps: [], copies: [{ label: '交接单号', value: sheetNo(row) }] })}
    />
  );
}

// ── 委托 ──

/** 最近发出的一批；更早的搜得到。还有没列出来的，头上说一句。 */
export function CommissionsTable({ onNew, names, may: _may, ...table }: TransportTableProps & { onNew?: () => void }) {
  const found = useFound(table);
  const read = useCommissionWorkbench(commissionLook(found, names.parties));
  const body = read.answer?.kind === 'outcome' ? read.answer.body : null;
  const rows = commissionLines(body?.commissions ?? [], body?.segments ?? []);
  const columns: WorkbenchColumn<CommissionLine>[] = [
    { key: 'commission', header: '委托', render: (row) => <Numbered first={commissionNo(row)} title={row.commission} /> },
    { key: 'provider', header: '委托给', render: (row) => <Name>{names.who(row.provider)}</Name> },
    { key: 'agreement', header: '照哪份协议', minListWidth: 700, render: (row) => <span className="line-clamp-2 max-w-[16rem] break-words">{agreementText(row)}</span> },
    { key: 'count', header: '几件', minListWidth: 520, render: (row) => <Count>{row.members.length}</Count> },
    { key: 'standing', header: '用上了没有', render: (row) => <Standing pill={commissionPill(row)} /> },
    { key: 'at', header: '发出时间', minListWidth: 460, hideWhenDetailOpen: true, render: (row) => <Moment at={row.submittedAt} /> },
  ];
  return (
    <Book
      {...table}
      page={{ name: 'commissions', conditions: {}, answer: read.answer, retry: read.retry, rows }}
      hint={transportHints.commissions}
      keyOf={(row) => row.commission}
      columns={columns}
      narrowed={!!found.term}
      noMatch={unfound(found, '没有匹配的委托')}
      empty={{ title: '还没有委托过承运商', text: '把货交给承运商运，先登一份委托，写明照哪份供应商协议；运完了系统照它算供应商成本。', action: onNew ? { label: '登委托', onClick: onNew } : undefined }}
      extra={body && body.commissionTotal > body.commissions.length ? <span className="type-body text-idpxyz-breadcrumb">{`共 ${body.commissionTotal} 份，这里是最近发出的 ${body.commissions.length} 份，更早的搜得到`}</span> : null}
      menuOf={(row) => ({ steps: [], copies: [{ label: '委托号', value: commissionNo(row) }] })}
    />
  );
}

/** 运完了没算出供应商成本的，一件一行；点开的是它那一段。 */
export const uncostedKey = ({ segment, object }: Pick<UncostedRecord, 'segment' | 'object'>) => `${segment}|${object}`;
export function UncostedTable({ mayRevise, kind, onKind, onRevise, onAll, names: _names, may: _may, ...table }: TransportTableProps & Kinds & { mayRevise: boolean; onRevise: (row: UncostedRecord) => void; onAll: () => void }) {
  const found = useFound(table);
  // 这一册按货只收得了一件：认到一件就搜它，认到几件的照字面搜。
  const named = parcelsNamed(found);
  const q = named.length === 1 ? named[0] : found.term;
  const page = usePage('uncosted', { ...(q ? { q } : {}), filters: { reason: kind ? [kind] : [] } }, listUncosted, (body) => body.unformed);
  const numberOf = useParcelNumbers(page.rows.map((row) => row.object));
  const now = Date.now();
  const mayFix = (row: UncostedRecord) => mayRevise && curedByRevision(row.reason);
  const columns: WorkbenchColumn<UncostedRecord>[] = [
    { key: 'goods', header: '哪件货', render: (row) => <Goods object={row.object} numberOf={numberOf} /> },
    { key: 'why', header: '为什么没算出来', render: (row) => <TwoLines first={uncostedWhy(row.reason)} second={[row.agreementObject, row.agreementVersion].filter(Boolean).join(' ') || undefined} /> },
    { key: 'commission', header: '委托', minListWidth: 620, render: (row) => <span className="font-mono">{row.commissionDocumentNumber ?? row.commission}</span> },
    { key: 'at', header: '等了', width: '104px', minListWidth: 460, render: (row) => <Since at={row.endedAt} now={now} /> },
    { key: 'next', header: '怎么办', width: '126px', render: (row) => (mayFix(row) ? <Act label="换协议版本" title="给委托换一版协议，系统照新的一版再算一次" run={() => onRevise(row)} /> : <Quiet>{curedByRevision(row.reason) ? '等同事换协议' : '请管系统的同事看'}</Quiet>) },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={transportHints.uncosted}
      keyOf={uncostedKey}
      columns={columns}
      onClear={() => onKind('')}
      narrowed={!!kind}
      queue
      noMatch={unfound(found, '这一队里没有匹配的')}
      empty={{ title: '供应商成本都算出来了', text: '运完了、照委托算不出成本的，会列在这里。', action: { label: '看全部委托', onClick: onAll } }}
      extra={<Only label="只看哪一种原因" all="全部原因" options={uncostedReasons} value={kind} onChange={onKind} />}
      menuOf={(row) => ({ ...goodsMenu(row.object, numberOf), steps: mayFix(row) ? [{ label: '换协议版本', run: () => onRevise(row) }] : [] })}
    />
  );
}

// ── 班次与订舱 ──

const book =
  <Registry extends TransportFulfillmentRegistry>(registry: Registry) =>
  (conditions: CatalogueConditions, after: string | null) =>
    listTransportFulfillmentRecords(transportFulfillmentConditions(registry, conditions), after);
export const loadSchedules = book('transport-schedule');
export const loadBookings = book('booking-request');
export const loadDocuments = book('carrier-master-document');
export const loadBounces = book('booking-answer-bounce');
const plain = (term: string, filters: Record<string, readonly string[]> = {}): CatalogueConditions => ({ ...(term ? { q: term } : {}), filters });

export const routeOf = (row: Pick<TransportScheduleRecord, 'fromNode' | 'toNode' | 'direction'>, names: Pick<TransportNames, 'place'>) => (row.fromNode || row.toNode ? `${names.place(row.fromNode)} → ${names.place(row.toNode)}` : (row.direction ?? '—'));
export function SchedulesTable({ names, may: _may, ...table }: TransportTableProps) {
  const page = usePage('schedules', plain(useSettledKeyword(table.search)), loadSchedules, (body) => body.schedules);
  const columns: WorkbenchColumn<TransportScheduleRecord>[] = [
    { key: 'schedule', header: '班次', render: (row) => <Numbered first={row.scheduleId} title={row.scheduleId} second={row.template ? '照周期安排排的' : undefined} /> },
    { key: 'route', header: '从哪到哪', render: (row) => <span className="line-clamp-2 max-w-[18rem] break-words">{routeOf(row, names)}</span> },
    { key: 'departs', header: '出发', minListWidth: 460, render: (row) => <Moment at={row.departsAt} /> },
    { key: 'arrives', header: '到达', minListWidth: 640, hideWhenDetailOpen: true, render: (row) => (row.arrivesAt ? <Moment at={row.arrivesAt} /> : <Quiet>—</Quiet>) },
  ];
  return <Book {...table} page={page} hint={transportHints.schedules} keyOf={(row) => row.scheduleId} columns={columns} noMatch="没有匹配的班次" empty={{ title: '还没有班次', text: '承运商的接口报来、管系统的同事照班表登的班次，都在这里看。' }} menuOf={(row) => ({ steps: [], copies: [{ label: '班次号', value: row.scheduleId }] })} />;
}

export const bookingNo = (row: Pick<BookingRequestRecord, 'booking' | 'documentNumber'>) => row.documentNumber ?? row.booking;
export function BookingsTable({ onAnswer, names: _names, may, ...table }: TransportTableProps & { onAnswer: (row: BookingRequestRecord) => void }) {
  const page = usePage('bookings', plain(useSettledKeyword(table.search)), loadBookings, (body) => body.bookings);
  const columns: WorkbenchColumn<BookingRequestRecord>[] = [
    { key: 'booking', header: '订舱', render: (row) => <Numbered first={bookingNo(row)} title={row.booking} second={`班次 ${row.schedule}`} /> },
    { key: 'amount', header: '订多少', minListWidth: 520, render: (row) => <span className="whitespace-nowrap font-mono">{amountText(row.quantity, row.unit)}</span> },
    { key: 'standing', header: '订到了没有', render: (row) => <Standing pill={bookingPill(row)} note={row.currentAnswer?.quantity !== undefined ? `订到 ${amountText(row.currentAnswer.quantity, row.unit)}` : (row.currentAnswer?.basis ?? undefined)} /> },
    { key: 'commission', header: '委托', minListWidth: 760, render: (row) => <span className="font-mono">{row.commissionDocumentNumber ?? row.commission}</span> },
    { key: 'at', header: '订舱时间', minListWidth: 460, hideWhenDetailOpen: true, render: (row) => <Moment at={row.requestedAt} /> },
    { key: 'next', header: '怎么办', width: '104px', render: (row) => (mayAnswer(row, may) ? <Act label="登答复" title="承运商用邮件、电话答的，照着登进来" run={() => onAnswer(row)} /> : null) },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={transportHints.bookings}
      keyOf={(row) => row.booking}
      columns={columns}
      noMatch="没有匹配的订舱"
      empty={{ title: '还没有订过舱', text: '照委托向承运商订舱以后记在这里，承运商的答复跟在每一笔后面。' }}
      menuOf={(row) => ({ steps: mayAnswer(row, may) ? [{ label: '登答复', run: () => onAnswer(row) }] : [], copies: [{ label: '订舱号', value: bookingNo(row) }] })}
    />
  );
}

export const documentKey = ({ document, version }: Pick<CarrierMasterDocumentRecord, 'document' | 'version'>) => `${document}@${version}`;
export function DocumentsTable({ kind, onKind, names, may: _may, ...table }: TransportTableProps & Kinds) {
  const page = usePage('documents', documentLook(useSettledKeyword(table.search), kind), loadDocuments, (body) => body.masterDocuments);
  const columns: WorkbenchColumn<CarrierMasterDocumentRecord>[] = [
    { key: 'document', header: '总单', render: (row) => <Numbered first={row.document} title={row.document} second={`版本 ${row.version}`} /> },
    { key: 'issuer', header: '谁开的', minListWidth: 560, render: (row) => <Name>{names.who(row.issuer)}</Name> },
    { key: 'standing', header: '还有效吗', render: (row) => <Standing pill={documentPill(row)} /> },
    { key: 'count', header: '上面几件', minListWidth: 520, render: (row) => <Count>{row.associationCount}</Count> },
    { key: 'at', header: '登记时间', minListWidth: 460, hideWhenDetailOpen: true, render: (row) => <Moment at={row.recordedAt} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={transportHints.documents}
      keyOf={documentKey}
      columns={columns}
      onClear={() => onKind('')}
      noMatch="没有匹配的总单"
      empty={{ title: '还没有总单', text: '承运商开的航空主单、海运提单，报过来以后记在这里。' }}
      extra={<Only label="只看哪一种" all="全部总单" options={documentKinds} value={kind} onChange={onKind} />}
      menuOf={(row) => ({ steps: [], copies: [{ label: '总单号', value: row.document }] })}
    />
  );
}

export const bounceKey = ({ source, booking, answer }: Pick<BookingAnswerBounceRecord, 'source' | 'booking' | 'answer'>) => `${source}|${booking}|${answer}`;
export function BouncesTable({ names, may: _may, ...table }: TransportTableProps) {
  const page = usePage('bounces', plain(useSettledKeyword(table.search)), loadBounces, (body) => body.bounces);
  const columns: WorkbenchColumn<BookingAnswerBounceRecord>[] = [
    { key: 'answer', header: '答复', render: (row) => <Numbered first={row.answer} title={row.answer} second={`答的是订舱 ${row.booking}`} /> },
    { key: 'source', header: '哪家报来的', minListWidth: 560, render: (row) => <Name>{names.who(row.source)}</Name> },
    { key: 'why', header: '为什么退回', render: (row) => bounceWhy(row.basis) },
    { key: 'count', header: '几次', minListWidth: 520, render: (row) => <Count>{row.count}</Count> },
    { key: 'at', header: '最近一次', minListWidth: 460, render: (row) => <Moment at={row.lastBouncedAt} /> },
  ];
  return <Book {...table} page={page} hint={transportHints.bounces} keyOf={bounceKey} columns={columns} noMatch="没有匹配的" empty={{ title: '没有退回过', text: '承运商的接口报来的订舱答复，系统认不出是哪一笔、或者不是委托的那一家报的，会退回去、记在这里。' }} menuOf={(row) => ({ steps: [], copies: [{ label: '订舱号', value: row.booking }, { label: '答复号', value: row.answer }] })} />;
}
export const sectionLabels: readonly { id: ScheduleSection; label: string }[] = [
  { id: 'schedules', label: '班次' },
  { id: 'bookings', label: '订舱' },
  { id: 'documents', label: '总单' },
  { id: 'bounces', label: '退回的答复' },
];
