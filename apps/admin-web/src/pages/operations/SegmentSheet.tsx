import { useState, type ReactNode } from 'react';
import { Route } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { serverNow } from '../../query/server-clock';
import type { ApiResult } from '../catalogue-api';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { everyPage } from '../customs/every-page';
import { formatInstant } from '../moment';
import { operatorLabel, operatorOfEvidence } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { occurrenceInvalidationDecision, occurrenceRegistrationDecision, participationTerminationDecision, segmentAdoptionWithdrawalDecision, selfPerformanceWithdrawalDecision } from '../operator-grants';
import { DetailRow } from '../party/detail-primitives';
import { linkClass } from '../party/party-workspace-parts';
import { technicalRows } from '../settlement/ops-ui';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Note } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import type { NumberOf } from './node-ops-parts';
import {
  listSegmentRecords,
  participationCounts,
  segmentConditions,
  type ActualCarrierJudgmentRecord,
  type ActualFulfillmentSegmentRecord,
  type FulfillmentParticipationRecord,
  type SegmentAdoptionGenerationRecord,
} from './segment-records';
import { SheetWaiting } from './SheetWaiting';
import { transportHash, transportPage } from './transport-address';
import type { WorkbenchOccurrence, WorkbenchSegment } from './transport-commissions';
import { adoptedNo, carrierWords, costWords, coverPill, leftWords, segmentNote, segmentPill, segmentStep, serviceWord, uncostedWhy, type SegmentAct } from './transport-queues';
import { listUncosted, type UncostedRecord } from './transport-registers';
import { useCommissionWorkbench } from './use-commission-workbench';
import type { TransportNames } from './use-transport-names';

// 一段运输的右栏：谁运的、货到哪了、供应商成本算到哪了。

export interface CostActs {
  onVoidCost: (segment: string, head: WorkbenchOccurrence) => void;
  onRecost: (segment: string, head: WorkbenchOccurrence) => void;
}
export interface SegmentSheetProps extends CostActs {
  id: string;
  names: TransportNames;
  may: (decision: string) => boolean;
  quietHours?: number;
  onAct: (act: SegmentAct, segment: ActualFulfillmentSegmentRecord) => void;
  onRelease: (segment: ActualFulfillmentSegmentRecord) => void;
  onStop: (segment: ActualFulfillmentSegmentRecord, objects: readonly string[]) => void;
  onClose: () => void;
}

/** 几件货叫什么，点开是它的运单；多的先摆头一批。 */
const shownAtFirst = 20;
interface GoodsListProps {
  objects: readonly string[];
  numberOf: NumberOf;
  /** 名字底下那一行小字。 */
  note?: (object: string) => string;
  aside?: (object: string) => ReactNode;
}
export function GoodsList({ objects, numberOf, note, aside }: GoodsListProps) {
  const [all, setAll] = useState(false);
  const shown = all ? objects : objects.slice(0, shownAtFirst);
  if (!objects.length) return <p className="text-idpxyz-breadcrumb">没有货。</p>;
  return (
    <ul aria-label="货" className="space-y-2">
      {shown.map((object) => (
        <li key={object} className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            <GoodsName object={object} numberOf={numberOf} />
            {note?.(object) ? <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{note(object)}</span> : null}
          </span>
          {aside?.(object)}
        </li>
      ))}
      {objects.length > shown.length ? (
        <li>
          <button type="button" className={linkClass} onClick={() => setAll(true)}>
            还有 {objects.length - shown.length} 件
          </button>
        </li>
      ) : null}
    </ul>
  );
}
export function GoodsName({ object, numberOf }: { object: string; numberOf: NumberOf }) {
  const { documentNumber, shipmentRequestId } = numberOf(object);
  const name = documentNumber ?? parcelNoOf(object);
  return shipmentRequestId ? (
    <a className={`${linkClass} min-w-0 break-all`} href={shipmentDetailHash(shipmentRequestId)} title={`包裹 ${parcelNoOf(object)}`}>
      {name}
    </a>
  ) : (
    <span className="min-w-0 break-all font-mono">{name}</span>
  );
}

/** 右栏里的一块没有读到。 */
export const Unread = ({ retry }: { retry: () => void }) => (
  <p>
    这次没有读到。
    <button type="button" className={linkClass} onClick={retry}>
      再读一次
    </button>
  </p>
);

/** 一段上算出来的几笔供应商成本：算错了的作废，作废了的重算。 */
export function Costs({ segment, may, onVoidCost, onRecost }: CostActs & { segment: WorkbenchSegment; may: (decision: string) => boolean }) {
  if (!segment.heads?.length) return null;
  return (
    <ul aria-label="供应商成本" className="space-y-2">
      {segment.heads.map((head) => (
        <li key={head.occurrence} className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            <span className={`block break-words ${head.invalidated ? 'text-idpxyz-breadcrumb line-through' : ''}`}>{`${head.objects.length} 件 · 照 ${head.agreement} 算的`}</span>
          </span>
          {head.invalidated ? (
            may(occurrenceRegistrationDecision) ? (
              <button type="button" className={linkClass} title="照现在的协议再算一次" onClick={() => onRecost(segment.segment, head)}>
                重算
              </button>
            ) : (
              <StatusPill label="作废了" tone="muted" />
            )
          ) : may(occurrenceInvalidationDecision) ? (
            <button type="button" className={linkClass} title="算错了的作废掉，结算那边跟着冲掉" onClick={() => onVoidCost(segment.segment, head)}>
              作废
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

interface SegmentStory {
  goods: FulfillmentParticipationRecord[];
  judgments: ActualCarrierJudgmentRecord[];
  adoptions: SegmentAdoptionGenerationRecord[];
  uncosted: UncostedRecord[];
}
async function storyOf(segment: string): Promise<ApiResult<SegmentStory>> {
  const filters = { segment: [segment] };
  const [goods, judgments, adoptions, uncosted] = await Promise.all([
    everyPage(
      (after) => listSegmentRecords(segmentConditions('fulfillment-participation', { filters, pageSize: 200 }), after),
      (body) => body.participations,
    ),
    everyPage(
      (after) => listSegmentRecords(segmentConditions('actual-carrier-judgment', { filters, pageSize: 200 }), after),
      (body) => body.judgments,
    ),
    everyPage(
      (after) => listSegmentRecords(segmentConditions('segment-commission-adoption', { filters, pageSize: 200 }), after),
      (body) => body.adoptions,
    ),
    everyPage(
      (after) => listUncosted({ q: segment, pageSize: 200 }, after),
      (body) => body.unformed,
    ),
  ]);
  if (goods.kind !== 'outcome') return goods;
  if (judgments.kind !== 'outcome') return judgments;
  if (adoptions.kind !== 'outcome') return adoptions;
  if (uncosted.kind !== 'outcome') return uncosted;
  return { kind: 'outcome', status: goods.status, body: { goods: goods.body, judgments: judgments.body, adoptions: adoptions.body, uncosted: uncosted.body.filter((row) => row.segment === segment) } };
}
/** 一件货在这一段上的几时上来、几时离开。 */
const stay = (record: FulfillmentParticipationRecord) =>
  record.endedAt ? `${formatInstant(record.enteredAt)} 上来，${formatInstant(record.endedAt)} ${leftWords[record.endKind ?? ''] ?? '离开了'}` : `${formatInstant(record.enteredAt)} 上来，还在路上`;

export function SegmentSheet(props: SegmentSheetProps) {
  const { id, onClose } = props;
  const { answer, retry } = useAnswer(['operations', 'segment', id], () => listSegmentRecords(segmentConditions('actual-fulfillment-segment', { filters: { segment: [id] } })));
  const row = answer?.kind === 'outcome' ? answer.body.segments.find((each) => each.segment === id) : undefined;
  if (row) return <Body key={id} row={row} {...props} />;
  return <SheetWaiting page={transportPage} endpoint="GET /transport-fulfillment-records" icon={Route} id={id} answer={answer} retry={retry} gone="没有这一段，或者上面的货不在你能看到的范围里。" onClose={onClose} />;
}

function Body({ row, names, may, quietHours, onAct, onRelease, onStop, onVoidCost, onRecost, onClose }: SegmentSheetProps & { row: ActualFulfillmentSegmentRecord }) {
  const story = useAnswer(['operations', 'segment-story', row.segment], () => storyOf(row.segment));
  const workbench = useCommissionWorkbench({ segment: row.segment });
  const operators = useOperatorNames();
  const told = story.answer?.kind === 'outcome' ? story.answer.body : null;
  const goods = (told?.goods ?? []).filter(participationCounts);
  const voided = (told?.goods ?? []).filter((record) => record.state === 'VOIDED').length;
  const numberOf = useParcelNumbers(goods.map((record) => record.object));
  const pill = segmentPill(row);
  const cover = coverPill(row);
  const step = segmentStep(row, may, '', quietHours);
  const { name, unsure } = carrierWords(row, names.who);
  const note = segmentNote(row, { quietHours, now: serverNow().getTime(), at: (instant) => formatInstant(instant, { precision: 'minute' }) });
  const found = workbench.answer?.kind === 'outcome' ? workbench.answer.body.segments.find((each) => each.segment === row.segment) : undefined;
  const reasons = [...new Set((told?.uncosted ?? []).map((each) => each.reason))];
  const mayRelease = (row.adoptionStanding === 'ADOPTED' && may(segmentAdoptionWithdrawalDecision)) || (row.adoptionStanding === 'SELF_PERFORMED' && may(selfPerformanceWithdrawalDecision));
  const by = (evidence: string | undefined) => (evidence ? (operatorLabel(operatorOfEvidence(evidence), operators) ?? '') : '');
  const act = step?.act;
  // 主要的那一件不是关段的（先要定谁来运、或者到时系统自己关），照样关得了，跟在后面。
  const close = row.standing === 'AWAITING_CLOSURE' && act !== 'close' ? segmentStep(row, may, 'close') : null;
  const actions: SheetAction[] = [
    ...(close?.act ? [{ label: close.label, title: close.title, run: () => onAct('close', row) }] : []),
    ...(step && act ? [{ label: step.label, title: step.title, main: true, run: () => onAct(act, row) }] : []),
  ];
  // 同一件货离开过又回来的，说的是最后那一回。
  const last = new Map(goods.map((record) => [record.object, record]));
  const inControl = [...last.values()].filter((record) => record.state === 'IN_CONTROL').map((record) => record.object);
  const mayStop = may(participationTerminationDecision);
  const past = (told?.adoptions ?? []).filter((each) => each.withdrawal);
  return (
    <Frame icon={Route} title={row.segment} intro={[serviceWord(row.serviceAction), name].join(' · ')} actions={actions} onClose={onClose}>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        <span className="text-idpxyz-breadcrumb">{note}</span>
        {step && !act ? <span className="text-idpxyz-breadcrumb">{step.title}</span> : null}
      </p>
      {unsure ? <Note>{row.handedTo ? `照交接单，货交给了 ${name}；实际是哪家承运还没认定：${unsure}。` : `承运商说不准：${unsure}。`}</Note> : null}
      <Part title="谁来运的">
        <p className="flex flex-wrap items-center gap-2">
          <StatusPill label={cover.label} tone={cover.tone} />
          {row.adoptionStanding === 'ADOPTED' && row.adoption ? (
            <a className={linkClass} href={transportHash({ show: 'commissions', open: row.adoption.commission })}>
              委托 {adoptedNo(row)}
            </a>
          ) : null}
          {mayRelease ? (
            <button type="button" className={linkClass} title="定错了的取消掉，重新定" onClick={() => onRelease(row)}>
              定错了
            </button>
          ) : null}
        </p>
        {row.adoptionStanding === 'SELF_PERFORMED' && row.selfPerformance ? <p className="break-words text-idpxyz-breadcrumb">{[row.selfPerformance.basis, by(row.selfPerformance.declaredBy), formatInstant(row.selfPerformance.recordedAt)].filter(Boolean).join(' · ')}</p> : null}
        {past.length ? (
          <ul className="space-y-1 type-caption leading-5 text-idpxyz-breadcrumb">
            {past.map((each) => (
              <li key={each.generation} className="break-words">{`定过委托 ${each.commissionDocumentNumber ?? each.commission}，${each.withdrawal ? `${formatInstant(each.withdrawal.recordedAt)} 取消了` : ''}`}</li>
            ))}
          </ul>
        ) : null}
      </Part>
      <Part title="供应商成本">
        {reasons.map((reason) => (
          <Note key={reason}>{`没算出来：${uncostedWhy(reason)}。`}</Note>
        ))}
        {workbench.answer && !found && row.adoptionStanding === 'ADOPTED' ? <Unread retry={workbench.retry} /> : reasons.length ? null : <p>{costWords(row, found)}</p>}
        {found ? <Costs segment={found} may={may} onVoidCost={onVoidCost} onRecost={onRecost} /> : null}
      </Part>
      <Part title={`货（${row.objectCount} 件）`}>
        {story.answer && !told ? (
          <Unread retry={story.retry} />
        ) : told ? (
          <GoodsList
            objects={[...last.keys()]}
            numberOf={numberOf}
            note={(object) => stay(last.get(object)!)}
            aside={(object) =>
              mayStop && last.get(object)?.state === 'IN_CONTROL' ? (
                <button type="button" className={`${linkClass} shrink-0`} title="这件货不往下运了，从这一段上记走" onClick={() => onStop(row, [object])}>
                  不运了
                </button>
              ) : null
            }
          />
        ) : null}
        {voided ? <p className="text-idpxyz-breadcrumb">另有 {voided} 件的记录改判掉了，不算在里面。</p> : null}
        {inControl.length > 1 && mayStop ? (
          <button type="button" className={linkClass} onClick={() => onStop(row, inControl)}>
            还在路上的 {inControl.length} 件都不运了
          </button>
        ) : null}
      </Part>
      <Part title="这一段">
        <dl className="space-y-1.5 type-body">
          <DetailRow label="做什么">{serviceWord(row.serviceAction)}</DetailRow>
          <DetailRow label="承运商">{name}</DetailRow>
          <DetailRow label="开始时间">{formatInstant(row.establishedAt)}</DetailRow>
          {row.awaitingClosureSince ? <DetailRow label="货都离开的时间">{formatInstant(row.awaitingClosureSince)}</DetailRow> : null}
          {row.closedAt ? <DetailRow label="关的时间">{`${formatInstant(row.closedAt)}${row.closedByRule ? '，自动关的' : by(row.closedBy) ? `，${by(row.closedBy)}` : ''}`}</DetailRow> : null}
        </dl>
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '运输段标识', value: row.segment },
          { label: '承运商引用', value: row.carrier?.subject },
          { label: '采用的委托', value: row.adoption ? `${row.adoption.commission} · 第 ${row.adoption.generation} 代` : undefined },
          { label: '自营声明', value: row.selfPerformance ? `第 ${row.selfPerformance.generation} 代 · ${row.selfPerformance.basis}` : undefined },
          ...(told?.judgments ?? []).map((judgment) => ({ label: `承运商判断第 ${judgment.version} 版`, value: [judgment.subject ?? judgment.pendingReason, formatInstant(judgment.formedAt)].filter(Boolean).join(' · ') })),
          ...(found?.heads ?? []).map((head) => ({ label: '供应商成本', value: `${head.occurrence} · ${head.version}` })),
        ])}
      />
    </Frame>
  );
}
