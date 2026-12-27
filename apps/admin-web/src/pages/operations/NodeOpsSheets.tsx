import { useState, type ReactNode } from 'react';
import { CalendarClock, PackageOpen, Scale, Truck } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { everyPage } from '../customs/every-page';
import { formatInstant } from '../moment';
import { operatorLabel, operatorOfEvidence } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { deliveryHandoverConfirmationDecision, manualMeasurementDecision } from '../operator-grants';
import { DetailRow } from '../party/detail-primitives';
import { linkClass } from '../party/party-workspace-parts';
import { technicalRows } from '../settlement/ops-ui';
import { lookUpParcelNumbers, parcelNumbersPerRequest } from '../shipment-request/api';
import { Note } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { bagSteps, type BagStep } from './bag-draft';
import { readDeliveryHandoverNote, readDeliveryPreAdvice, type DeliveryHandoverNoteRecord, type DeliveryPreAdviceRecord } from './delivery-scope-api';
import { lateWeighing, listHandlingUnits, sizeText, unitPill, weightPill, weightText, type HandlingUnit } from './handling-units';
import { nodeOpsHash, nodeOpsPage } from './node-ops-address';
import { unitName } from './node-ops-parts';
import { advicePill, bagPill, claimPill, insideOf, namesOfAccounts, notePill, openClaims } from './node-ops-queues';
import { listNodeOperationsRecords, nodeOperationsConditions, type ActualMeasurementRecord, type ConsolidationMemberRecord, type ConsolidationUnitRecord } from './records-api';
import { SheetWaiting } from './SheetWaiting';
import { usePartyNames, useUnitsByTag, type NodeOpsNames } from './use-node-ops-names';

// 送货单、预报、袋子与一次称重的右栏。

interface SheetProps {
  id: string;
  names: NodeOpsNames;
  may: (decision: string) => boolean;
  onClose: () => void;
}
/** 一串货：叫得出的叫名字，点开是它自己的右栏。多的先摆头一批。 */
const shownAtFirst = 20;
function UnitList({ tags, units, label, empty }: { tags: readonly string[]; units: ReadonlyMap<string, HandlingUnit>; label: string; empty: string }) {
  const [all, setAll] = useState(false);
  const numberOf = useParcelNumbers([...units.values()].flatMap((unit) => unit.parcel ?? []));
  const shown = all ? tags : tags.slice(0, shownAtFirst);
  if (!tags.length) return <p className="text-idpxyz-breadcrumb">{empty}</p>;
  return (
    <ul aria-label={label} className="space-y-1.5">
      {shown.map((tag) => {
        const unit = units.get(tag);
        const pill = unit && unitPill(unit);
        return (
          <li key={tag} className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words">
              {unit ? (
                <a className={linkClass} href={nodeOpsHash({ open: tag })}>
                  {unitName(unit, numberOf)}
                </a>
              ) : (
                <span className="font-mono">{tag}</span>
              )}
              {unit?.measurement ? <span className="ml-2 font-mono text-idpxyz-breadcrumb">{weightText(unit.measurement)}</span> : null}
            </span>
            {pill ? <StatusPill label={pill.label} tone={pill.tone} /> : null}
          </li>
        );
      })}
      {tags.length > shown.length ? (
        <li>
          <button type="button" className={linkClass} onClick={() => setAll(true)}>
            还有 {tags.length - shown.length} 件
          </button>
        </li>
      ) : null}
    </ul>
  );
}

// ── 送货单 ──

export function NoteSheet({ onConfirm, ...props }: SheetProps & { onConfirm: (note: DeliveryHandoverNoteRecord) => void }) {
  const { id, names, may, onClose } = props;
  const { answer, retry } = useAnswer(['operations', 'note', id], () => readDeliveryHandoverNote(id));
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const units = useUnitsByTag(body?.members.map((member) => member.unit) ?? []);
  const parties = usePartyNames();
  const operators = useOperatorNames();
  if (!body) return <SheetWaiting page={nodeOpsPage} endpoint="GET /node-operations-records" icon={Truck} id={id} answer={answer} retry={retry} gone="没有这张送货单。" onClose={onClose} />;
  const note = body.handoverNote;
  const pill = notePill(note);
  const open = openClaims(note);
  const mayConfirm = may(deliveryHandoverConfirmationDecision);
  const denied = note.claims.some(({ conclusion }) => conclusion === 'DENIED');
  const tags = [...new Set(body.members.map((member) => member.unit))];
  const waiting = tags.filter((tag) => units.get(tag)?.nextStep === 'IDENTIFY').length;
  const actions: SheetAction[] = open.length && mayConfirm ? [{ label: '去确认', title: '确认这一车货是替这几家客户送的', main: true, run: () => onConfirm(note) }] : [];
  const party = parties.get(note.deliveringParty) ?? note.deliveringParty;
  const claimants = namesOfAccounts(note.claims.map(({ customerAccount }) => customerAccount), names.customer);
  return (
    <Frame icon={Truck} title={note.documentNumber ?? note.noteId} intro={[party, names.place(note.node)].join(' · ')} actions={actions} onClose={onClose}>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        <span className="text-idpxyz-breadcrumb">{note.closed ? '收完了' : '还在收'}</span>
        {open.length && !mayConfirm ? <span className="text-idpxyz-breadcrumb">等有「送站交接确认」授予的同事来确认</span> : null}
      </p>
      {denied ? <Note>有客户说这一车不是他的。这张单不能拿来认货，单上认不出的货要照货上的号补录，或者看过货再定。</Note> : null}
      {open.length ? <p>确认了是替这几家客户送的，单上还没认出来的货，系统会照客户自己编的号再认一次{waiting ? `，现在有 ${waiting} 件等着` : ''}。</p> : null}
      <Part title="替谁送的">
        {note.claims.length ? (
          <ul className="space-y-2">
            {note.claims.map((claim) => {
              const said = claimPill(claim);
              const who = claim.route === 'CUSTOMER_CHANNEL' ? '客户自己说的' : claim.concluder ? `${operatorLabel(operatorOfEvidence(claim.concluder), operators) ?? claim.concluder}确认的` : '';
              const by = claim.deliveringParticipant ? `${parties.get(claim.deliveringParticipant) ?? claim.deliveringParticipant} 送的` : '';
              return (
                <li key={claim.customerAccount} className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block break-words text-idpxyz-text">{claimants.get(claim.customerAccount)}</span>
                    <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{[claim.concludedAt ? formatInstant(claim.concludedAt) : '', who, by, claim.basis ?? ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  <StatusPill label={said.label} tone={said.tone} />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">开单时没有写替谁送。</p>
        )}
      </Part>
      <Part title={`单上的货（${tags.length} 件）`}>
        <UnitList tags={tags} units={units} label="单上的货" empty="还没有收进来的货。" />
      </Part>
      <Part title="单子">
        <dl className="space-y-1.5 type-body">
          <DetailRow label="谁送来的">{party}</DetailRow>
          <DetailRow label="网点">{names.place(note.node)}</DetailRow>
          <DetailRow label="开单时间">{formatInstant(note.openedAt)}</DetailRow>
          {note.closedAt ? <DetailRow label="收完的时间">{formatInstant(note.closedAt)}</DetailRow> : null}
          {note.scopeEstablishedAt ? <DetailRow label="都确认了的时间">{formatInstant(note.scopeEstablishedAt)}</DetailRow> : null}
        </dl>
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '交接单标识', value: note.noteId },
          { label: '交付方引用', value: note.deliveringParty },
          { label: '网点编码', value: note.node },
          { label: '关单事实', value: note.closureFactId },
          ...note.claims.map((claim) => ({ label: '声称的客户', value: [claim.customerAccount, claim.conclusion, claim.route].filter(Boolean).join(' · ') })),
        ])}
      />
    </Frame>
  );
}

// ── 预报 ──

/** 预报里的号到了几件：先把客户自己编的号认成包裹，再看网点收过没有。 */
async function arrivedOf({ customerAccount, customerParcelNumbers }: DeliveryPreAdviceRecord): Promise<ApiResult<{ parcels: Map<string, string>; units: Map<string, HandlingUnit> }>> {
  const parcels = new Map<string, string>();
  const units = new Map<string, HandlingUnit>();
  let last: ApiResult<unknown> | null = null;
  for (let start = 0; start < customerParcelNumbers.length; start += parcelNumbersPerRequest) {
    const found = await lookUpParcelNumbers(customerParcelNumbers.slice(start, start + parcelNumbersPerRequest));
    if (found.kind !== 'outcome') return found;
    last = found;
    // 别家客户也可能编过同一个号：只认这一家的。
    for (const match of found.body.matches) if (match.customerAccountId === customerAccount && match.kind === 'CUSTOMER_PARCEL_NUMBER') parcels.set(match.number, match.parcel);
  }
  const wanted = [...new Set(parcels.values())];
  for (let start = 0; start < wanted.length; start += parcelNumbersPerRequest) {
    const received = await listHandlingUnits({ filters: { parcel: wanted.slice(start, start + parcelNumbersPerRequest) }, pageSize: 200 });
    if (received.kind !== 'outcome') return received;
    last = received;
    for (const unit of received.body.units) if (unit.parcel) units.set(unit.parcel, unit);
  }
  return { kind: 'outcome', status: last?.kind === 'outcome' ? last.status : 200, body: { parcels, units } };
}

export function AdviceSheet({ id, names, onClose }: SheetProps) {
  const { answer, retry } = useAnswer(['operations', 'advice', id], () => readDeliveryPreAdvice(id));
  const advice = answer?.kind === 'outcome' ? answer.body.preAdvice : null;
  if (!advice) return <SheetWaiting page={nodeOpsPage} endpoint="GET /node-operations-records" icon={CalendarClock} id={id} answer={answer} retry={retry} gone="没有这份预报。" onClose={onClose} />;
  return <AdviceBody advice={advice} names={names} onClose={onClose} />;
}
function AdviceBody({ advice, names, onClose }: { advice: DeliveryPreAdviceRecord; names: NodeOpsNames; onClose: () => void }) {
  const [all, setAll] = useState(false);
  const parties = usePartyNames();
  const { answer, retry } = useAnswer(['operations', 'advice-arrived', advice.preAdviceId], () => arrivedOf(advice));
  const found = answer?.kind === 'outcome' ? answer.body : null;
  const numbers = advice.customerParcelNumbers;
  const unitOf = (number: string) => found?.units.get(found.parcels.get(number) ?? '');
  const arrived = numbers.filter((number) => unitOf(number)).length;
  const pill = advicePill(advice, Date.now());
  const shown = all ? numbers : numbers.slice(0, shownAtFirst);
  return (
    <Frame icon={CalendarClock} title={advice.documentNumber ?? advice.preAdviceId} intro={[names.customer(advice.customerAccount), names.place(advice.node)].join(' · ')} actions={[]} onClose={onClose}>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        {found ? <span className="text-idpxyz-breadcrumb">{arrived === numbers.length ? `${numbers.length} 件都到了` : `${numbers.length} 件，到了 ${arrived} 件`}</span> : null}
      </p>
      {advice.withdrawn ? <Note>客户撤回了这份预报，收货时不能再照它认货。</Note> : null}
      <Part title={`报了哪几件（${numbers.length}）`}>
        {answer && answer.kind !== 'outcome' ? (
          <p role="status">
            到了没有，这次没有读到。{' '}
            <button type="button" className={linkClass} onClick={retry}>
              再读一次
            </button>
          </p>
        ) : null}
        <ul aria-label="预报的件" className="space-y-1.5">
          {shown.map((number) => {
            const unit = unitOf(number);
            return (
              <li key={number} className="flex items-start justify-between gap-3">
                <span className="min-w-0 break-all font-mono">{unit ? <a className={linkClass} href={nodeOpsHash({ open: unit.unit })}>{number}</a> : number}</span>
                {found ? <span className="shrink-0 text-idpxyz-breadcrumb">{unit ? '到了' : found.parcels.has(number) ? '还没到' : '还没有运单用这个号'}</span> : null}
              </li>
            );
          })}
          {numbers.length > shown.length ? (
            <li>
              <button type="button" className={linkClass} onClick={() => setAll(true)}>
                还有 {numbers.length - shown.length} 件
              </button>
            </li>
          ) : null}
        </ul>
      </Part>
      <Part title="预报">
        <dl className="space-y-1.5 type-body">
          <DetailRow label="预计什么时候到">{formatInstant(advice.expectedArrivalAt)}</DetailRow>
          <DetailRow label="谁来送">{advice.deliveringParty ? (parties.get(advice.deliveringParty) ?? advice.deliveringParty) : '没说'}</DetailRow>
          <DetailRow label="什么时候报的">{formatInstant(advice.formedAt)}</DetailRow>
          {advice.withdrawnAt ? <DetailRow label="什么时候撤回的">{formatInstant(advice.withdrawnAt)}</DetailRow> : null}
        </dl>
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '预报标识', value: advice.preAdviceId },
          { label: '客户编码', value: advice.customerAccount },
          { label: '网点编码', value: advice.node },
        ])}
      />
    </Frame>
  );
}

// ── 袋子 ──

interface BagRecords {
  bag?: ConsolidationUnitRecord;
  moves: ConsolidationMemberRecord[];
  weights: ActualMeasurementRecord[];
}
/** 装进、取出这个袋子的每一笔。 */
export const movesOf = (id: string): Promise<ApiResult<ConsolidationMemberRecord[]>> =>
  everyPage(
    (after) => listNodeOperationsRecords(nodeOperationsConditions('consolidation-member', { q: id, pageSize: 200 }), after),
    (body) => body.members,
  );
async function bagOf(id: string): Promise<ApiResult<BagRecords>> {
  const ask = { q: id, pageSize: 200 };
  const [bags, moves, weights] = await Promise.all([
    listNodeOperationsRecords(nodeOperationsConditions('consolidation-unit', ask)),
    movesOf(id),
    listNodeOperationsRecords(nodeOperationsConditions('measurement', ask)),
  ]);
  if (bags.kind !== 'outcome') return bags;
  if (moves.kind !== 'outcome') return moves;
  if (weights.kind !== 'outcome') return weights;
  return { ...bags, body: { bag: bags.body.units.find((bag) => bag.unitId === id), moves: moves.body, weights: weights.body.measurements.filter((row) => row.objectKind === 'CONSOLIDATION_UNIT' && row.objectId === id) } };
}
export function BagSheet({ id, may, onStep, onWeigh, onClose }: SheetProps & { onStep: (step: BagStep, bag: ConsolidationUnitRecord) => void; onWeigh: (bag: ConsolidationUnitRecord) => void }) {
  const { answer, retry } = useAnswer(['operations', 'bag', id], () => bagOf(id));
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const inside = body ? insideOf(id, body.moves) : [];
  const units = useUnitsByTag(inside.map((move) => move.member));
  const bag = body?.bag;
  if (!body || !bag) return <SheetWaiting page={nodeOpsPage} endpoint="GET /node-operations-records" icon={PackageOpen} id={id} answer={answer} retry={retry} gone="没有这个袋子。" onClose={onClose} />;
  const pill = bagPill(bag);
  const mayWeigh = may(manualMeasurementDecision);
  const late = bag.phase === 'CLOSED';
  const weighed = body.weights.filter((row) => !row.voided).sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  const out = body.moves.filter((move) => move.unitId === id && move.action === 'REMOVE_MEMBER').length;
  const slips = [...new Set(body.moves.filter((move) => move.unitId === id).flatMap((move) => move.originalDocument ?? []))];
  const steps = bagSteps(bag, may);
  const takeOut = steps.find(({ step }) => step === 'takeOut');
  // 还在装的先装、先封；封好了没称过的，轮到称重。
  const weighFirst = !late && !weighed.length && (bag.phase === 'SEALED' || !steps.length);
  const weigh: SheetAction[] = mayWeigh ? [{ label: late ? lateWeighing.label : weighed.length ? '再称一次' : '称重', title: late ? lateWeighing.title : '登这一袋的毛重和长宽高', main: weighFirst, run: () => onWeigh(bag) }] : [];
  const others = steps.filter((each) => each !== takeOut).map(({ step, label, title }, at): SheetAction => ({ label, title, main: bag.phase === 'OPEN' && at === 0, run: () => onStep(step, bag) }));
  return (
    <Frame icon={PackageOpen} title={bag.unitId} intro={bag.asset && bag.asset !== bag.unitId ? `用的 ${bag.asset}` : ''} actions={weighFirst ? [...weigh, ...others] : [...others, ...weigh]} onClose={onClose}>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        <span className="text-idpxyz-breadcrumb">里面 {bag.memberCount} 件</span>
      </p>
      <Part title="里面的货">
        <UnitList tags={inside.map((move) => move.member)} units={units} label="袋子里的货" empty={bag.phase === 'CLOSED' ? '拆完了，里面没有货了。' : '还没有装进货。'} />
        {out ? <p className="text-idpxyz-breadcrumb">取出来过 {out} 次。</p> : null}
        {takeOut ? (
          <button type="button" className={linkClass} title={takeOut.title} onClick={() => onStep('takeOut', bag)}>
            取几件出来
          </button>
        ) : null}
      </Part>
      <Part title="袋子">
        <dl className="space-y-1.5 type-body">
          <DetailRow label="谁开的">{bag.openedBy}</DetailRow>
          <DetailRow label="封条">{bag.latestSeal ? <span className="font-mono">{bag.latestSeal}</span> : '没封过'}</DetailRow>
          {bag.latestSealedAt ? <DetailRow label="封好的时间">{[formatInstant(bag.latestSealedAt), bag.latestSealPerformedBy ? `${bag.latestSealPerformedBy} 封的` : '', bag.sealCount > 1 ? `封过 ${bag.sealCount} 次` : ''].filter(Boolean).join(' · ')}</DetailRow> : null}
          {slips.length ? <DetailRow label="装袋单">{slips.slice(0, 3).join('、') + (slips.length > 3 ? ` 等 ${slips.length} 张` : '')}</DetailRow> : null}
          {bag.closedAt ? <DetailRow label="拆完的时间">{formatInstant(bag.closedAt)}</DetailRow> : null}
          <DetailRow label="重量尺寸">
            {weighed.length ? (
              <>
                <span className="font-mono">
                  {weightText(weighed[0])} · {sizeText(weighed[0])}
                </span>{' '}
                <a className={linkClass} href={nodeOpsHash({ show: 'weights', open: weighed[0].sourceId })}>
                  看这次称重
                </a>
              </>
            ) : (
              '还没有作数的称重'
            )}
          </DetailRow>
        </dl>
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '开袋的来源标识', value: bag.openedSourceId },
          { label: '封袋的来源标识', value: bag.latestSealSourceId },
        ])}
      />
    </Frame>
  );
}

// ── 一次称重 ──

export function WeightSheet({ id, names, may, onVoid, onClose }: SheetProps & { onVoid: (measurement: ActualMeasurementRecord) => void }) {
  const { answer, retry } = useAnswer(['operations', 'weight', id], () => listNodeOperationsRecords(nodeOperationsConditions('measurement', { q: id, pageSize: 200 })));
  const row = answer?.kind === 'outcome' ? answer.body.measurements.find((each) => each.sourceId === id) : undefined;
  const isUnit = row?.objectKind === 'HANDLING_UNIT';
  const units = useUnitsByTag(row && isUnit ? [row.objectId] : []);
  const unit = row && units.get(row.objectId);
  const numberOf = useParcelNumbers(unit?.parcel ? [unit.parcel] : []);
  const operators = useOperatorNames();
  if (!row) return <SheetWaiting page={nodeOpsPage} endpoint="GET /node-operations-records" icon={Scale} id={id} answer={answer} retry={retry} gone="没有这一次称重。" onClose={onClose} />;
  const pill = weightPill(row);
  const actions: SheetAction[] = !row.voided && may(manualMeasurementDecision) ? [{ label: '作废这一次', title: '称错了、量错了的作废掉，再称一次', run: () => onVoid(row) }] : [];
  const enteredBy = (evidence: string | undefined): ReactNode => (evidence ? operatorLabel(operatorOfEvidence(evidence), operators) : null);
  return (
    <Frame icon={Scale} title={`${weightText(row)}`} intro={unit ? unitName(unit, numberOf) : row.objectId} actions={actions} onClose={onClose}>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        <a className={linkClass} href={isUnit ? nodeOpsHash({ open: row.objectId }) : nodeOpsHash({ show: 'bags', open: row.objectId })}>
          {isUnit ? '看这件货' : '看这个袋子'}
        </a>
      </p>
      {row.voided ? (
        <Part title="为什么作废">
          <p className="break-words">{row.voiding?.reason ?? '没有读到理由。'}</p>
          {row.voiding ? <p className="text-idpxyz-breadcrumb">{[formatInstant(row.voiding.recordedAt), `${row.voiding.performedBy} 作废的`, row.voiding.enteredBy ? `${enteredBy(row.voiding.enteredBy)}登的` : ''].filter(Boolean).join(' · ')}</p> : null}
        </Part>
      ) : null}
      <Part title="称出来的">
        <dl className="space-y-1.5 type-body">
          <DetailRow label="毛重">
            <span className="font-mono">{weightText(row)}</span>
          </DetailRow>
          <DetailRow label="长×宽×高">
            <span className="font-mono">{sizeText(row)}</span>
          </DetailRow>
          <DetailRow label="在哪称的">{names.place(row.location)}</DetailRow>
          <DetailRow label="谁称的">{row.performedBy}</DetailRow>
          <DetailRow label="什么时候称的">{formatInstant(row.occurredAt)}</DetailRow>
          <DetailRow label="怎么来的">{row.enteredBy ? [`${enteredBy(row.enteredBy)}手工登的`, row.originalDocument ? `称量单 ${row.originalDocument}` : ''].filter(Boolean).join('，') : '称重量方的设备报来的'}</DetailRow>
          <DetailRow label="什么时候记下的">{formatInstant(row.recordedAt)}</DetailRow>
        </dl>
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '来源标识', value: row.sourceId },
          { label: '称的对象', value: `${row.objectKind} · ${row.objectId}` },
          { label: '所依作业', value: row.basis },
        ])}
      />
    </Frame>
  );
}
