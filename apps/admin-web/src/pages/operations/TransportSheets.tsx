import type { ReactNode } from 'react';
import { CalendarClock, ClipboardCheck, FileText, Handshake, Ship, Truck, Undo2 } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { everyPage } from '../customs/every-page';
import { formatInstant } from '../moment';
import { operatorLabel, operatorOfEvidence } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { commissionRevisionDecision, dispatchTaskDecision, manualTransportFactDecision } from '../operator-grants';
import { DetailRow } from '../party/detail-primitives';
import { linkClass } from '../party/party-workspace-parts';
import { technicalRows } from '../settlement/ops-ui';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Note } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import type { Pill } from './handling-units';
import { listTransportFulfillmentRecords, transportFulfillmentConditions, type BookingRequestRecord, type TransportHandoverRecord } from './records-api';
import { Costs, GoodsList, Unread, type CostActs } from './SegmentSheet';
import { SheetWaiting } from './SheetWaiting';
import { transportHash, transportPage } from './transport-address';
import type { WorkbenchCommission } from './transport-commissions';
import {
  agreementText,
  amountText,
  answerWord,
  attemptWord,
  bookingPill,
  bounceWhy,
  commissionLines,
  commissionNo,
  commissionPill,
  deliveryNext,
  deliveryPill,
  documentPill,
  mayAnswer,
  otherSignings,
  serviceWord,
  sheetNo,
  sheetPill,
  uncostedWhy,
  verdictPill,
  type DeliveryAct,
} from './transport-queues';
import { listDeliveryStandings, listHandoverSheets, type DeliveryStandingRecord, type HandoverSheetRecord } from './transport-registers';
import { bookingNo, bounceKey, documentKey, loadBookings, loadBounces, loadDocuments, loadSchedules, placeText, routeOf, sheetParties, windowOf } from './TransportTables';
import { useCommissionWorkbench } from './use-commission-workbench';
import { useDeliveryMethodNames } from './use-delivery-methods';
import type { TransportNames } from './use-transport-names';

// 派送、交接单、委托、班次、订舱、总单与退回的答复各自的右栏。

interface SheetProps {
  id: string;
  names: TransportNames;
  may: (decision: string) => boolean;
  onClose: () => void;
}
const waiting = { page: transportPage, endpoint: 'GET /transport-fulfillment-records' } as const;
export const Head = ({ pill, children }: { pill: Pill; children?: ReactNode }) => (
  <p className="flex flex-wrap items-center gap-2">
    <StatusPill label={pill.label} tone={pill.tone} />
    {children ? <span className="text-idpxyz-breadcrumb">{children}</span> : null}
  </p>
);
export const Facts = ({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) => (
  <dl className="space-y-1.5 type-body">
    {rows.map(([label, value]) =>
      value ? (
        <DetailRow key={label} label={label}>
          {value}
        </DetailRow>
      ) : null,
    )}
  </dl>
);
export function useWho() {
  const operators = useOperatorNames();
  return (evidence: string | undefined) => (evidence ? (operatorLabel(operatorOfEvidence(evidence), operators) ?? evidence) : '');
}

// ── 派送 ──

const loadSigned = (object: string) => listTransportFulfillmentRecords(transportFulfillmentConditions('effective-delivery', { q: object, pageSize: 200 }));
export function DeliverySheet({ id, names, may, onAct, onRevoke, onClose }: SheetProps & { onAct: (act: DeliveryAct, row: DeliveryStandingRecord) => void; onRevoke: (row: DeliveryStandingRecord) => void }) {
  const { answer, retry } = useAnswer(['operations', 'delivery', id], () => listDeliveryStandings({ filters: { object: [id] } }));
  const row = answer?.kind === 'outcome' ? answer.body.goods.find((each) => each.object === id) : undefined;
  const signed = useAnswer(['operations', 'delivery-signed', id], () => loadSigned(id));
  const numberOf = useParcelNumbers([id]);
  const methods = useDeliveryMethodNames();
  const who = useWho();
  const cell = numberOf(id);
  const title = cell.documentNumber ?? parcelNoOf(id);
  if (!row) return <SheetWaiting {...waiting} icon={Truck} id={title} answer={answer} retry={retry} gone="这件货没有进过派送，或者不在你能看到的范围里。" onClose={onClose} />;
  const { pill, note } = deliveryPill(row);
  const step = deliveryNext(row, may);
  const act = step?.act;
  const { task, attempt, delivery } = row;
  const before = signed.answer?.kind === 'outcome' ? otherSignings(signed.answer.body.deliveries, id, delivery) : [];
  // 没送到的多半是同一项任务上改天再送：先摆照新的签收单再登一次，要另约时间的才建新的一项。
  const again = act === 'again' || (row.nextStep === 'REDELIVER' && !act);
  const actions: SheetAction[] = [
    ...(delivery && !delivery.revocation && may(manualTransportFactDecision) ? [{ label: '撤销签收', title: '签错了、其实没收到的，撤销掉再派', run: () => onRevoke(row) }] : []),
    ...(again && may(dispatchTaskDecision) ? [{ label: '另约时间再派', title: '建一项新的派送任务', run: () => onAct('again', row) }] : []),
    ...(again && task && may(manualTransportFactDecision) ? [{ label: '又派了一次，登结果', title: '还是照这项派送任务，又送了一次', main: true, run: () => onAct('result', row) }] : []),
    ...(step && act && act !== 'again' ? [{ label: step.label, title: step.title, main: true, run: () => onAct(act, row) }] : []),
  ];
  return (
    <Frame icon={Truck} title={title} intro={[cell.documentNumber ? `包裹 ${parcelNoOf(id)}` : '', cell.customerAccountId ? names.customer(cell.customerAccountId) : ''].filter(Boolean).join(' · ')} actions={actions} onClose={onClose}>
      <Head pill={pill}>{note}</Head>
      {step && !act ? <p className="text-idpxyz-breadcrumb">{step.title}。</p> : null}
      {cell.cancelled ? <Note>这一件的运单取消了，先别派。</Note> : null}
      {row.pending ? <Note>{`系统从 ${formatInstant(row.pending.firstAnsweredAt)} 起在等资料，${formatInstant(row.pending.lastAskedAt)} 又问过一次。资料补齐了系统自己会建；等不及的照派送单手工建。`}</Note> : null}
      {delivery ? (
        <Part title="签收">
          <Facts
            rows={[
              ['签收人', delivery.recipient],
              ['怎么交的', methods.get(delivery.method) ?? delivery.method],
              ['签收时间', formatInstant(delivery.occurredAt)],
              ['签收地点', placeText(delivery.place)],
              ['签收单号', delivery.proof],
              ['登记的人', delivery.manualEntry ? `${who(delivery.manualEntry.enteredBy)}${delivery.manualEntry.original === delivery.proof ? '' : `，照「${delivery.manualEntry.original}」`}` : ''],
              ['撤销', delivery.revocation ? `${formatInstant(delivery.revocation.revokedAt)}，${delivery.revocation.reason}` : ''],
              ['撤销的人', who(delivery.revocation?.revokedBy)],
            ]}
          />
        </Part>
      ) : null}
      {before.length || (signed.answer && signed.answer.kind !== 'outcome') ? (
        <Part title="以前签收过">
          {before.length ? (
            <ul className="space-y-1.5">
              {before.map((each) => (
                <li key={`${each.attempt}@${each.version}`} className="break-words">
                  {`${formatInstant(each.occurredAt)}，${each.recipient} 签收`}
                  <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{[each.proof, each.revocation ? `${formatInstant(each.revocation.revokedAt)} 撤销了：${each.revocation.reason}` : '没有撤销'].join(' · ')}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Unread retry={signed.retry} />
          )}
        </Part>
      ) : null}
      {attempt ? (
        <Part title={row.attempts > 1 ? `最近一次派送（派过 ${row.attempts} 次）` : '派送结果'}>
          <Facts
            rows={[
              ['结果', [attemptWord(attempt), attempt.basis ?? ''].filter(Boolean).join('，')],
              ['谁去派的', names.who(attempt.executedBy)],
              ['时间', formatInstant(attempt.occurredAt)],
              ['单据', attempt.manualEntry?.original ?? attempt.evidence],
              ['登记的人', who(attempt.manualEntry?.enteredBy)],
              ['定下来的人', who(attempt.confirmedBy)],
            ]}
          />
        </Part>
      ) : null}
      {task ? (
        <Part title={row.nextStep === 'OPEN_TASK' ? '以前的派送任务' : '派送任务'}>
          <Facts
            rows={[
              ['送到哪', placeText(task.place)],
              ['什么时候送', windowOf(task.windowFrom, task.windowTo)],
              ['建任务的时间', formatInstant(task.openedAt)],
            ]}
          />
        </Part>
      ) : null}
      {row.segment ? (
        <Part title="谁在派">
          <p>
            {row.carrier || row.handedTo ? `${names.who(row.carrier ?? row.handedTo ?? '')} · ` : ''}
            <a className={linkClass} href={transportHash({ open: row.segment })}>
              看这一段运输
            </a>
          </p>
        </Part>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '包裹标识', value: row.object },
          { label: '派送任务', value: task?.task },
          { label: '收件地点引用', value: task?.place },
          { label: '交付条件', value: task?.conditions },
          { label: '派送尝试', value: attempt?.attempt },
          { label: '签收', value: delivery ? `${delivery.attempt} · ${delivery.version}` : undefined },
          { label: '交付方式引用', value: delivery?.method },
          { label: '海关放行', value: delivery?.gateReading },
        ])}
      />
    </Frame>
  );
}

// ── 交接单 ──

const loadHandovers = (scope: string) =>
  everyPage(
    (after) => listTransportFulfillmentRecords(transportFulfillmentConditions('transport-handover', { filters: { scope: [scope] }, pageSize: 200 }), after),
    (body) => body.handovers,
  );
/** 更正过的只说最后那一版。 */
export function currentHandovers(rows: readonly TransportHandoverRecord[]): TransportHandoverRecord[] {
  const corrected = new Set(rows.flatMap((row) => (row.correctsVersion ? [`${row.object}|${row.correctsVersion}`] : [])));
  return rows.filter((row) => !corrected.has(`${row.object}|${row.version}`));
}
export function HandoverSheet({ id, names, may, onAgain, onClose }: SheetProps & { onAgain: (sheet: HandoverSheetRecord, objects: readonly string[]) => void }) {
  const { answer, retry } = useAnswer(['operations', 'handover-sheet', id], () => listHandoverSheets({ filters: { scope: [id] } }));
  const goods = useAnswer(['operations', 'handover-goods', id], () => loadHandovers(id));
  const row = answer?.kind === 'outcome' ? answer.body.sheets.find((each) => each.scope === id) : undefined;
  const rows = new Map(currentHandovers(goods.answer?.kind === 'outcome' ? goods.answer.body : []).map((each) => [each.object, each]));
  const numberOf = useParcelNumbers([...rows.keys()]);
  const who = useWho();
  if (!row) return <SheetWaiting {...waiting} icon={Handshake} id={id} answer={answer} retry={retry} gone="没有这张交接单，或者上面的货不在你能看到的范围里。" onClose={onClose} />;
  const { from, to } = sheetParties(row, names.who);
  const failed = [...rows.values()].filter(({ verdict }) => verdict !== 'HANDED_OVER').map(({ object }) => object);
  const actions: SheetAction[] = failed.length && may(manualTransportFactDecision) ? [{ label: '交成了，再登一张', title: '没交成的几件后来交出去了，照新的交接单登', main: true, run: () => onAgain(row, failed) }] : [];
  return (
    <Frame icon={Handshake} title={sheetNo(row)} intro={`${from} 交给 ${to}`} actions={actions} onClose={onClose}>
      <Head pill={sheetPill(row)}>{`${row.objects} 件 · ${formatInstant(row.judgedAt)}`}</Head>
      <Part title={`货（${row.objects} 件）`}>
        {goods.answer && goods.answer.kind !== 'outcome' ? (
          <Unread retry={goods.retry} />
        ) : goods.answer ? (
          <GoodsList
            objects={[...rows.keys()]}
            numberOf={numberOf}
            note={(object) => rows.get(object)?.basis ?? ''}
            aside={(object) => {
              const pill = verdictPill(rows.get(object)?.verdict ?? '');
              return <StatusPill label={pill.label} tone={pill.tone} />;
            }}
          />
        ) : null}
      </Part>
      <Part title="单子">
        <Facts
          rows={[
            ['谁交的', from],
            ['交给谁', to],
            ['做什么', row.serviceActions.map(serviceWord).join('、')],
            ['接着送到', row.onwardNodes.map(names.place).join('、')],
            ['交接时间', formatInstant(row.judgedAt)],
            ['登记的人', row.enteredBy.length ? row.enteredBy.map(who).join('、') : '作业设备报来的'],
          ]}
        />
        {row.segments.map((segment) => (
          <p key={segment}>
            <a className={linkClass} href={transportHash({ open: segment })}>
              看这一段运输
            </a>
          </p>
        ))}
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '交接范围', value: row.scope },
          { label: '交出方', value: row.releasedBy.join('、') },
          { label: '接收方', value: row.receivedBy.join('、') },
          { label: '运输段', value: row.segments.join('、') },
          { label: '原件编号', value: row.originals.join('、') },
        ])}
      />
    </Frame>
  );
}

// ── 委托 ──

export function CommissionSheet({ id, names, may, onRevise, onVoidCost, onRecost, onClose }: SheetProps & CostActs & { onRevise: (commission: WorkbenchCommission) => void }) {
  const { answer, retry } = useCommissionWorkbench({ commission: id });
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const row = body ? commissionLines(body.commissions, body.segments).find((each) => each.commission === id) : undefined;
  const numberOf = useParcelNumbers(row?.members ?? []);
  if (!row) return <SheetWaiting page={transportPage} endpoint="GET /transport-fulfillment-commission-workbench" icon={ClipboardCheck} id={id} answer={answer} retry={retry} gone="没有这份委托，或者上面的货不在你能看到的范围里。" onClose={onClose} />;
  const actions: SheetAction[] = !row.cancelled && may(commissionRevisionDecision) ? [{ label: '换协议版本', title: '价格改了、写错了的，从某个时候起照协议的另一版算', main: row.segments.some(({ unformed }) => unformed), run: () => onRevise(row) }] : [];
  return (
    <Frame icon={ClipboardCheck} title={commissionNo(row)} intro={names.who(row.provider)} actions={actions} onClose={onClose}>
      <Head pill={commissionPill(row)}>{`${row.members.length} 件`}</Head>
      {!row.cancelled && !row.segments.length ? <p className="text-idpxyz-breadcrumb">货交给它以后，到「运输段」把那一段定成照这份委托运，才算得出供应商成本。</p> : null}
      {row.segments.length ? (
        <Part title="照这份委托运的">
          <ul className="space-y-3">
            {row.segments.map((segment) => (
              <li key={segment.segment} className="space-y-1.5">
                <a className={`${linkClass} break-all`} href={transportHash({ open: segment.segment })}>
                  {[serviceWord(segment.serviceAction), segment.startedAt ? formatInstant(segment.startedAt) : '', `${segment.objects.length} 件`].filter(Boolean).join(' · ')}
                </a>
                {segment.unformed ? <Note>{`供应商成本没算出来：${uncostedWhy(segment.unformed)}。`}</Note> : null}
                <Costs segment={segment} may={may} onVoidCost={onVoidCost} onRecost={onRecost} />
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <Part title="委托">
        <Facts
          rows={[
            ['委托给', names.who(row.provider)],
            ['照哪份协议', agreementText(row)],
            ['换过版本', row.revision && row.revisedFrom ? `原来是 ${row.agreementVersion ?? ''}，${formatInstant(row.revisedFrom)} 起照现在的` : ''],
            ['发出时间', formatInstant(row.submittedAt)],
            ['货开始运', row.startedAt ? formatInstant(row.startedAt) : '还没有'],
          ]}
        />
      </Part>
      <Part title={`委托它运的货（${row.members.length} 件）`}>
        <GoodsList objects={row.members} numberOf={numberOf} />
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '委托标识', value: row.commission },
          { label: '承运商引用', value: row.provider },
          { label: '协议对象', value: row.agreementObject },
          { label: '运输段', value: row.segments.map(({ segment }) => segment).join('、') },
        ])}
      />
    </Frame>
  );
}

// ── 班次与订舱 ──

const loadPools = (schedule: string) => listTransportFulfillmentRecords(transportFulfillmentConditions('capacity-pool', { q: schedule, pageSize: 200 }));
export function ScheduleSheet({ id, names, onClose }: SheetProps) {
  const { answer, retry } = useAnswer(['operations', 'schedule', id], () => loadSchedules({ q: id, pageSize: 200 }, null));
  const pools = useAnswer(['operations', 'schedule-pools', id], () => loadPools(id));
  const booked = useAnswer(['operations', 'schedule-bookings', id], () => loadBookings({ q: id, pageSize: 200 }, null));
  const row = answer?.kind === 'outcome' ? answer.body.schedules.find((each) => each.scheduleId === id) : undefined;
  if (!row) return <SheetWaiting {...waiting} icon={CalendarClock} id={id} answer={answer} retry={retry} gone="没有这一班，或者它改过期、换了编号。" onClose={onClose} />;
  const room = pools.answer?.kind === 'outcome' ? pools.answer.body.pools.filter((pool) => pool.schedule === id) : null;
  const bookings = booked.answer?.kind === 'outcome' ? booked.answer.body.bookings.filter((booking) => booking.schedule === id) : null;
  return (
    <Frame icon={CalendarClock} title={id} intro={routeOf(row, names)} actions={[]} onClose={onClose}>
      <Facts
        rows={[
          ['从哪到哪', routeOf(row, names)],
          ['出发', formatInstant(row.departsAt)],
          ['到达', row.arrivesAt ? formatInstant(row.arrivesAt) : ''],
          ['怎么来的', row.template ? '照线路的周期安排排的' : ''],
        ]}
      />
      <Part title="舱位">
        {room?.length ? (
          <ul className="space-y-1.5">
            {room.map((pool) => (
              <li key={pool.poolId}>{`一共 ${amountText(pool.capacity, pool.unit)}，订走 ${pool.reserved}，装上 ${pool.consumed}${Number(pool.released) ? `，退回 ${pool.released}` : ''}`}</li>
            ))}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">{room ? '没有登过这一班有多少舱位。' : pools.answer ? '这次没有读到，刷新再看。' : ''}</p>
        )}
      </Part>
      <Part title="订了这一班的">
        {bookings?.length ? (
          <ul className="space-y-1.5">
            {bookings.map((booking) => {
              const pill = bookingPill(booking);
              return (
                <li key={booking.booking} className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <a className={`${linkClass} break-all`} href={transportHash({ show: 'bookings', open: booking.booking })}>
                      {bookingNo(booking)}
                    </a>
                    <span className="ml-2 font-mono text-idpxyz-breadcrumb">{amountText(booking.quantity, booking.unit)}</span>
                  </span>
                  <StatusPill label={pill.label} tone={pill.tone} />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">{bookings ? '还没有。' : booked.answer ? '这次没有读到，刷新再看。' : ''}</p>
        )}
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '班次标识', value: row.scheduleId },
          { label: '班次版本', value: row.version === undefined ? undefined : String(row.version) },
          { label: '运输连接', value: row.connection },
          { label: '周期安排', value: row.template ? `${row.template} · 第 ${row.templateVersion ?? '?'} 版 · ${row.runningDate ?? ''}` : undefined },
          { label: '来源', value: row.origin },
        ])}
      />
    </Frame>
  );
}

export function BookingSheet({ id, may, onAnswer, onClose }: SheetProps & { onAnswer: (row: BookingRequestRecord) => void }) {
  const { answer, retry } = useAnswer(['operations', 'booking', id], () => loadBookings({ q: id, pageSize: 200 }, null));
  const row = answer?.kind === 'outcome' ? answer.body.bookings.find((each) => each.booking === id) : undefined;
  const who = useWho();
  if (!row) return <SheetWaiting {...waiting} icon={Ship} id={id} answer={answer} retry={retry} gone="没有这一笔订舱。" onClose={onClose} />;
  const actions: SheetAction[] = mayAnswer(row, may) ? [{ label: '登答复', title: '承运商用邮件、电话答的，照着登进来', main: true, run: () => onAnswer(row) }] : [];
  return (
    <Frame icon={Ship} title={bookingNo(row)} intro={amountText(row.quantity, row.unit)} actions={actions} onClose={onClose}>
      <Head pill={bookingPill(row)}>{row.cancelledAt ? formatInstant(row.cancelledAt) : undefined}</Head>
      <Part title="承运商怎么答的">
        {row.answers.length ? (
          <ul className="space-y-2">
            {row.answers.map((each) => (
              <li key={each.answer}>
                <span className="block break-words">{[answerWord(each), each.quantity === undefined ? '' : amountText(each.quantity, row.unit), each.basis ?? ''].filter(Boolean).join('，')}</span>
                <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{[formatInstant(each.decidedAt), each.manualEntry ? `${who(each.manualEntry.enteredBy)} 照「${each.manualEntry.original}」登的` : '承运商的接口报来的'].join(' · ')}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">还没有答复。</p>
        )}
      </Part>
      <Part title="订舱">
        <Facts
          rows={[
            ['订多少', amountText(row.quantity, row.unit)],
            [
              '班次',
              <a key="schedule" className={`${linkClass} break-all`} href={transportHash({ show: 'schedules', open: row.schedule })}>
                {row.schedule}
              </a>,
            ],
            [
              '委托',
              <a key="commission" className={`${linkClass} break-all`} href={transportHash({ show: 'commissions', open: row.commission })}>
                {row.commissionDocumentNumber ?? row.commission}
              </a>,
            ],
            ['订舱时间', formatInstant(row.requestedAt)],
            ['订舱的人', who(row.submittedBy)],
            ['取消的人', who(row.cancelledBy)],
          ]}
        />
      </Part>
      <TechnicalDetails rows={technicalRows([{ label: '订舱标识', value: row.booking }, { label: '委托标识', value: row.commission }, ...row.answers.map((each) => ({ label: '答复', value: `${each.answer} · ${each.outcome}` }))])} />
    </Frame>
  );
}

export function DocumentSheet({ id, names, onClose }: SheetProps) {
  const [document] = [id.slice(0, id.lastIndexOf('@'))];
  const { answer, retry } = useAnswer(['operations', 'master-document', document], () => loadDocuments({ q: document, pageSize: 200 }, null));
  const versions = answer?.kind === 'outcome' ? answer.body.masterDocuments : [];
  const row = versions.find((each) => documentKey(each) === id);
  if (!row) return <SheetWaiting {...waiting} icon={FileText} id={document} answer={answer} retry={retry} gone="没有这张总单。" onClose={onClose} />;
  return (
    <Frame icon={FileText} title={row.document} intro={names.who(row.issuer)} actions={[]} onClose={onClose}>
      <Head pill={documentPill(row)}>{row.revised ? `版本 ${row.version}，后来又改过，照新的一版` : `版本 ${row.version}`}</Head>
      <Facts
        rows={[
          ['谁开的', names.who(row.issuer)],
          ['管哪一段', row.scope],
          ['上面几件', row.associationCount],
          ['委托', row.commission ? (row.commissionDocumentNumber ?? row.commission) : ''],
          ['订舱', row.booking ? (row.bookingDocumentNumber ?? row.booking) : ''],
          ['换掉了', row.supersedes ?? ''],
          ['换成了', row.replacedBy ?? ''],
          ['登记时间', formatInstant(row.recordedAt)],
        ]}
      />
      <TechnicalDetails rows={technicalRows([{ label: '总单标识', value: `${row.document} · ${row.version}` }, { label: '签发方引用', value: row.issuer }, { label: '委托标识', value: row.commission }, { label: '订舱标识', value: row.booking }])} />
    </Frame>
  );
}

export function BounceSheet({ id, names, onClose }: SheetProps) {
  const answered = id.slice(id.lastIndexOf('|') + 1);
  const { answer, retry } = useAnswer(['operations', 'booking-bounce', answered], () => loadBounces({ q: answered, pageSize: 200 }, null));
  const row = answer?.kind === 'outcome' ? answer.body.bounces.find((each) => bounceKey(each) === id) : undefined;
  if (!row) return <SheetWaiting {...waiting} icon={Undo2} id={answered} answer={answer} retry={retry} gone="没有这一条。" onClose={onClose} />;
  return (
    <Frame icon={Undo2} title={row.answer} intro={names.who(row.source)} actions={[]} onClose={onClose}>
      <Note>{`系统没有收下：${bounceWhy(row.basis)}。`}</Note>
      <p className="text-idpxyz-breadcrumb">请承运商核对订舱号再报一次；确实答的是这一笔的，到「订舱」里照答复手工登。</p>
      <Facts
        rows={[
          ['答的是哪个订舱', row.booking],
          ['哪家报来的', names.who(row.source)],
          ['头一次', formatInstant(row.firstBouncedAt)],
          ['最近一次', formatInstant(row.lastBouncedAt)],
          ['退回几次', row.count],
        ]}
      />
      <TechnicalDetails rows={technicalRows([{ label: '来源', value: row.source }, { label: '答复', value: row.answer }, { label: '订舱', value: row.booking }, { label: '依据', value: row.basis }])} />
    </Frame>
  );
}
