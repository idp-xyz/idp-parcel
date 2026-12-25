import { useState, type ReactNode } from 'react';
import { Package } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { moduleInfoById } from '../../navigation';
import { useAnswer } from '../../query/answers';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { StateSlot } from '../../templates/state-slot';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { formatInstant } from '../moment';
import { operatorLabel, operatorOfEvidence } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { DetailRow } from '../party/detail-primitives';
import { linkClass } from '../party/party-workspace-parts';
import { technicalRows } from '../settlement/ops-ui';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Note } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { asAsked, candidatesOf, headOf, listHandlingUnits, markOf, serviceNote, sizeText, unitActs, unitAdvice, unitPill, unitStep, weightText, whereText, whyUnknown, type AskedNow, type HandlingUnit, type UnitAct } from './handling-units';
import { nodeOpsHash, nodeOpsPage } from './node-ops-address';
import { unitName, type NumberOf } from './node-ops-parts';
import { listNodeOperationsRecords, nodeOperationsConditions } from './records-api';
import { unitHistoryOf, type UnitRecords } from './unit-history';
import type { NodeOpsNames } from './use-node-ops-names';

// 收到的一件货的右栏：是谁的、怎么认不出来、该做什么、称过没有、在哪、从收货到现在的经过。

const module = moduleInfoById[nodeOpsPage];

/** 这一件在四册里的记录。哪一册没读到就整份当没读到：少一册的经过会把发生过的事说成没有。 */
async function recordsOf(unit: string): Promise<ApiResult<UnitRecords>> {
  const ask = { q: unit, pageSize: 200 };
  const [receptions, measurements, moves, transitions] = await Promise.all([
    listNodeOperationsRecords(nodeOperationsConditions('reception', ask)),
    listNodeOperationsRecords(nodeOperationsConditions('measurement', ask)),
    listNodeOperationsRecords(nodeOperationsConditions('consolidation-member', ask)),
    listNodeOperationsRecords(nodeOperationsConditions('physical-control', ask)),
  ]);
  if (receptions.kind !== 'outcome') return receptions;
  if (measurements.kind !== 'outcome') return measurements;
  if (moves.kind !== 'outcome') return moves;
  if (transitions.kind !== 'outcome') return transitions;
  return {
    ...receptions,
    body: {
      // 读口按标签的一段对，短的会带出长的：只留这一件自己的。
      receptions: receptions.body.receptions.filter((row) => row.unit === unit),
      measurements: measurements.body.measurements.filter((row) => row.objectKind === 'HANDLING_UNIT' && row.objectId === unit),
      moves: moves.body.members.filter((row) => row.member === unit),
      transitions: transitions.body.transitions.filter((row) => row.unit === unit),
    },
  };
}

export interface UnitSheetProps {
  tag: string;
  names: NodeOpsNames;
  may: (decision: string) => boolean;
  /** 刚才再核对过一次、还是没认出来时问到的。 */
  asked?: AskedNow;
  onAct: (act: UnitAct, unit: HandlingUnit) => void;
  onClose: () => void;
}
export function UnitSheet(props: UnitSheetProps) {
  const { tag, onClose } = props;
  const { answer, retry } = useAnswer(['operations', 'unit', tag], () => listHandlingUnits({ filters: { unit: [tag] } }));
  const unit = answer?.kind === 'outcome' ? answer.body.units[0] : undefined;
  if (unit) return <Body key={tag} unit={unit} {...props} />;
  const state = catalogueViewState(answer, 0, retry, { module, endpoint: 'GET /node-handling-units', emptyTitle: '', emptyDescription: '' });
  return (
    <Frame icon={Package} title={tag} intro="" actions={[]} onClose={onClose}>
      {answer?.kind === 'outcome' ? <p>网点没有收过这件货，或者它的客户不在你能看到的范围里。</p> : state.kind === 'ready' ? null : <StateSlot state={state} />}
    </Frame>
  );
}

function Body({ unit, names, may, asked, onAct, onClose }: UnitSheetProps & { unit: HandlingUnit }) {
  const head = headOf(unit);
  const said = asked ? asAsked(unit, asked) : unit;
  const candidates = candidatesOf(said);
  const numberOf = useParcelNumbers([...candidates, ...(unit.parcel ? [unit.parcel] : [])]);
  const records = useAnswer(['operations', 'unit-records', unit.unit], () => recordsOf(unit.unit));
  const pill = unitPill(unit);
  const step = unitStep(unit, may);
  const acts = unitActs(unit, may);
  // 认出来又称过的，再称一次就不是正事了：不抢着亮。
  const actions: SheetAction[] = acts.map(({ act, label, title }, index) => ({ label, title, main: index === 0 && unit.nextStep !== 'NONE' && (act !== 'weigh' || unit.nextStep === 'WEIGH'), run: () => onAct(act, unit) }));
  const cell = unit.parcel ? numberOf(unit.parcel) : undefined;
  const mark = markOf(head);
  const open = unit.nextStep === 'DESIGNATE' || unit.nextStep === 'IDENTIFY';
  const { measurement } = unit;
  return (
    <Frame
      icon={Package}
      title={unitName(unit, numberOf)}
      intro={[cell?.documentNumber && unit.parcel ? `包裹 ${parcelNoOf(unit.parcel)}` : '', cell?.customerAccountId ? names.customer(cell.customerAccountId) : '', names.place(unit.control.node)].filter(Boolean).join(' · ')}
      actions={actions.reverse()}
      onClose={onClose}
    >
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        <span className="text-idpxyz-breadcrumb">{whereText(unit)}</span>
        {step && !step.act ? <span className="text-idpxyz-breadcrumb">{step.title}</span> : null}
      </p>
      {serviceNote(unit) ? <Note>{serviceNote(unit)}，先别往下送，问清楚再办。</Note> : null}
      {cell?.cancelled ? <Note>这一件的运单取消了。</Note> : null}
      {open ? (
        <Part title="为什么没认出来">
          <p className="break-words">{whyUnknown(said)}。</p>
          {asked ? <p className="text-idpxyz-breadcrumb">刚才再核对过一次，现在差的是这个。</p> : null}
          <ul className="space-y-1.5">
            {unitAdvice(said).map(({ text, to }) => (
              <li key={text} className="break-words">
                {text}{' '}
                {to ? (
                  <a className={linkClass} href={to.hash}>
                    {to.label}
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {open && candidates.length ? (
        <Part title="号码对上的">
          <Candidates parcels={candidates} numberOf={numberOf} names={names} />
        </Part>
      ) : null}
      <Part title="货">
        <dl className="space-y-1.5 type-body">
          {unit.parcel ? (
            <DetailRow label="包裹号">
              <span className="font-mono">{parcelNoOf(unit.parcel)}</span>
            </DetailRow>
          ) : null}
          <DetailRow label="货上的号">
            {mark ? (
              <>
                <span className="break-all font-mono">{mark}</span>
                {head?.markSupplement && head.externalMark ? <span className="ml-2 text-idpxyz-breadcrumb">收货时扫到的是 {head.externalMark}</span> : head?.markSupplement ? <span className="ml-2 text-idpxyz-breadcrumb">后来补录的</span> : null}
              </>
            ) : head?.sourcePreserved === false ? (
              '收货时没有留下来'
            ) : (
              '没有扫到'
            )}
          </DetailRow>
          <DetailRow label="内部标签">
            <span className="break-all font-mono">{unit.unit}</span>
          </DetailRow>
          <DetailRow label="谁送来的">{head?.deliveredBy ?? '—'}</DetailRow>
          <DetailRow label="收货时间">{formatInstant(unit.receivedAt)}</DetailRow>
          {head?.originalDocument ? <DetailRow label="收货单号">{head.originalDocument}</DetailRow> : null}
          <DetailRow label="重量尺寸">
            {measurement ? (
              <>
                <span className="font-mono">
                  {weightText(measurement)} · {sizeText(measurement)}
                </span>{' '}
                <a className={linkClass} href={nodeOpsHash({ show: 'weights', open: measurement.sourceId })}>
                  看这次称重
                </a>
              </>
            ) : (
              '还没有作数的称重'
            )}
          </DetailRow>
          {unit.containedIn ? (
            <DetailRow label="装在">
              <a className={linkClass} href={nodeOpsHash({ show: 'bags', open: unit.containedIn })}>
                {unit.containedIn}
              </a>
            </DetailRow>
          ) : null}
          {unit.control.releasedAt ? <DetailRow label="交出去的时间">{formatInstant(unit.control.releasedAt)}</DetailRow> : null}
        </dl>
      </Part>
      <History records={records.answer?.kind === 'outcome' ? records.answer.body : null} failed={records.answer !== null && records.answer.kind !== 'outcome'} retry={records.retry} names={names} numberOf={numberOf} />
      {cell?.shipmentRequestId && unit.parcel ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1">
          <a className={linkClass} href={shipmentDetailHash(cell.shipmentRequestId)}>
            看运单{cell.documentNumber ? ` ${cell.documentNumber}` : ''}
          </a>
          <a className={linkClass} href={hashWithQueryValue('#/route-plans', 'parcel', unit.parcel)}>
            看走哪条路
          </a>
          <a className={linkClass} href={hashWithQueryValue('#/transport-segments', ADDRESS_KEYWORD_PARAM, unit.parcel)}>
            看这件货的运输段
          </a>
        </p>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '包裹标识', value: unit.parcel },
          { label: '网点编码', value: unit.control.node },
          { label: '下一步', value: unit.nextStep },
          { label: '控制来源', value: labelFor(unit.control.kind) },
          { label: '交出的依据', value: unit.control.releasedBy },
          ...unit.heads.flatMap((each, index) => {
            const at = unit.heads.length > 1 ? `第 ${index + 1} 次收货的` : '';
            return [
              { label: `${at}来源标识`, value: each.sourceId },
              { label: `${at}判断版本`, value: each.judgmentVersion },
              { label: `${at}身份核对`, value: each.identityCheck },
              { label: `${at}冲突来由`, value: each.identityConflict ? (each.identityConflictCause ?? '没有记') : undefined },
              { label: `${at}送货范围`, value: [each.deliveryScopeCheck, each.deliveryScopeUnverifiedReason, each.deliveryScopeInapplicability].filter(Boolean).join(' · ') },
              { label: `${at}出示的单据`, value: each.deliveryScopeBasis && `${each.deliveryScopeBasis.kind} · ${each.deliveryScopeBasis.id}` },
              { label: `${at}归入的送货单`, value: each.assignedHandoverNote },
              { label: `${at}服务标记`, value: each.serviceMarkers.join('、') },
            ];
          }),
        ])}
      />
    </Frame>
  );
}

const Candidates = ({ parcels, numberOf, names }: { parcels: readonly string[]; numberOf: NumberOf; names: NodeOpsNames }) => (
  <ul className="space-y-1.5">
    {parcels.map((parcel) => {
      const { documentNumber, shipmentRequestId, customerAccountId, cancelled } = numberOf(parcel);
      return (
        <li key={parcel}>
          <span className="block break-words text-idpxyz-text">
            {shipmentRequestId ? (
              <a className={linkClass} href={shipmentDetailHash(shipmentRequestId)}>
                {documentNumber ?? parcelNoOf(parcel)}
              </a>
            ) : (
              <span className="font-mono">{parcelNoOf(parcel)}</span>
            )}
          </span>
          <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{[documentNumber ? `包裹 ${parcelNoOf(parcel)}` : '', customerAccountId ? names.customer(customerAccountId) : '', cancelled ? '取消了' : ''].filter(Boolean).join(' · ')}</span>
        </li>
      );
    })}
  </ul>
);

/** 先摆最近这几条，其余的点开再摆。 */
const shownAtFirst = 6;
function History({ records, failed, retry, names, numberOf }: { records: UnitRecords | null; failed: boolean; retry: () => void; names: NodeOpsNames; numberOf: NumberOf }) {
  const [all, setAll] = useState(false);
  const operators = useOperatorNames();
  const events = records ? unitHistoryOf(records, { place: names.place, parcel: (parcel) => numberOf(parcel).documentNumber ?? parcelNoOf(parcel) }) : [];
  const shown = all ? events : events.slice(0, shownAtFirst);
  let content: ReactNode;
  if (failed)
    content = (
      <p role="status">
        经过没有读到。{' '}
        <button type="button" className={linkClass} onClick={retry}>
          再读一次
        </button>
      </p>
    );
  else if (!records) content = <p className="text-idpxyz-breadcrumb">正在读……</p>;
  else
    content = (
      <ol aria-label="这件货的经过" className="space-y-2">
        {shown.map((event) => (
          <li key={event.key}>
            <span className="block break-words text-idpxyz-text">{event.text}</span>
            <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">
              {[formatInstant(event.at), event.note ?? '', event.by ? `${operatorLabel(operatorOfEvidence(event.by), operators) ?? event.by}登的` : ''].filter(Boolean).join(' · ')}
            </span>
          </li>
        ))}
        {events.length > shown.length ? (
          <li>
            <button type="button" className={linkClass} onClick={() => setAll(true)}>
              再早的 {events.length - shown.length} 条
            </button>
          </li>
        ) : null}
      </ol>
    );
  return <Part title="经过">{content}</Part>;
}
