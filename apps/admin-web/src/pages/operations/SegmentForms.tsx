import { useMemo, useState } from 'react';
import { CircleStop, Lock, Route, Undo2 } from 'lucide-react';
import { useAnswer } from '../../query/answers';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import { segmentAdoptionDecision, selfPerformanceDeclarationDecision } from '../operator-grants';
import { linkClass } from '../party/party-workspace-parts';
import { Slot } from '../party/PublicationRun';
import { MomentField, momentIssue, ReadAgain, useOnce } from '../shipment-request/label-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Line, Note, Pick, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { listSegmentRecords, segmentConditions, type ActualFulfillmentSegmentRecord } from './segment-records';
import type { ApiResult } from '../catalogue-api';
import { readCommissionWorkbench, type WorkbenchCommission } from './transport-commissions';
import { adoptJob, closeJob, ownJob, releaseJob, stopJob, type CoveredSegment } from './transport-draft';
import { adoptedNo, agreementText, carrierOf, commissionNo, identified, segmentQueue, serviceWord } from './transport-queues';
import type { TransportNames } from './use-transport-names';

// 运输段的几张表单：谁来运的、定错了取消、关段、哪件不运了。

type OwnForm = SheetForm & { names: TransportNames };
type Segment = ActualFulfillmentSegmentRecord;
const segmentName = (row: Segment) => `${formatInstant(row.establishedAt)} 的${serviceWord(row.serviceAction)}（${row.objectCount} 件）`;
const segmentOption = (row: Segment, who: string) => ({ value: row.segment, first: segmentName(row), second: [who, row.segment].filter(Boolean).join(' · ') });
const covered = (row: Segment): CoveredSegment => ({ segment: row.segment, name: segmentName(row), adoption: row.adoption, own: row.selfPerformance });
/** 同一队里的别的段：一次办几段时勾上。 */
function useAlike(row: Segment, filters: Record<string, readonly string[]>, alike: (each: Segment) => boolean): Segment[] {
  const found = useAnswer(['operations', 'segments-alike', row.segment, JSON.stringify(filters)], () => listSegmentRecords(segmentConditions('actual-fulfillment-segment', { filters, sort: 'establishedAt', pageSize: 200 })));
  return useMemo(() => [row, ...(found.answer?.kind === 'outcome' ? found.answer.body.segments.filter((each) => each.segment !== row.segment && alike(each)) : [])], [row, found.answer]);
}

// ── 谁来运的 ──

type Way = 'commission' | 'own';
/** 挑得了的委托：最近发出的一批，和多半是它在运的那一家更早的。 */
async function offersFor(provider: string | undefined): Promise<ApiResult<WorkbenchCommission[]>> {
  const reads = await Promise.all([readCommissionWorkbench(), ...(provider ? [readCommissionWorkbench({ q: provider })] : [])]);
  const found = new Map<string, WorkbenchCommission>();
  for (const read of reads) {
    if (read.kind !== 'outcome') return read;
    for (const each of read.body.commissions) found.set(each.commission, each);
  }
  return { kind: 'outcome', status: 200, body: [...found.values()] };
}
export function CoverForm({ row, names, may, onCommission, ...sheet }: OwnForm & { row: Segment; may: (decision: string) => boolean; onCommission?: (row: Segment) => void }) {
  const ways: readonly { value: Way; label: string }[] = [
    ...(may(segmentAdoptionDecision) ? [{ value: 'commission' as const, label: '委托承运商运的' }] : []),
    ...(may(selfPerformanceDeclarationDecision) ? [{ value: 'own' as const, label: '本公司自己运的' }] : []),
  ];
  const own = row.carrier?.subjectKind === 'OPERATING_LEGAL_ENTITY';
  const [way, setWay] = useState<Way>(() => (ways.length === 1 ? ways[0].value : own ? 'own' : 'commission'));
  const [commission, setCommission] = useState('');
  const [basis, setBasis] = useState('');
  const [chosen, setChosen] = useState<string[]>([row.segment]);
  const carrier = identified(row);
  const likely = carrierOf(row);
  const workbench = useOnce(() => offersFor(likely));
  const alike = useAlike(row, segmentQueue('adopt', false), (each) => !!likely && carrierOf(each) === likely);
  const write = useShipmentWrite({ unsaved: !!(commission || basis), unit: '段', domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const starts = Date.parse(row.establishedAt);
  // 委托要没取消；认出来了承运商的只收这一家的，没认出来的把交接单上那家的排在前面。货开始运比委托发出还早的定不上，照样摆出来说
  // 清楚为什么。
  const offers = (workbench.body ?? []).filter((each) => !each.cancelled && (!carrier || each.provider === carrier)).sort((one, other) => Number(other.provider === likely) - Number(one.provider === likely));
  const picked = offers.find((each) => each.commission === commission);
  const wanted = way === 'commission' ? commission : basis.trim();
  const jobs = alike.filter((each) => chosen.includes(each.segment)).map((each) => (way === 'commission' ? adoptJob(covered(each), commission, picked?.provider ?? '') : ownJob(covered(each), basis)));
  return (
    <FormFrame
      icon={Route}
      title="谁来运的"
      intro={segmentName(row)}
      write={{ ...write, doing: write.doing || '正在定…' }}
      submit="定下来"
      onSubmit={() => void write.write(!wanted || !chosen.length, jobs)}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">{carrier ? `承运商是 ${names.who(carrier)}。` : likely ? `照交接单，货交给了 ${names.who(likely)}。实际是谁运的，照实定。` : '这一段的承运商还说不准，照实际是谁运的定。'}</p>
      {ways.length > 1 ? (
        <Slot label="是谁运的" must as="div">
          <Choice label="是谁运的" options={ways} value={way} onChange={(next) => (write.edited(), setWay(next))} />
        </Slot>
      ) : null}
      {way === 'own' ? (
        <Line label="凭什么这么定" value={basis} placeholder="如：公司自己的车，派车单 0713" issue={write.tried && !basis.trim() ? '写一句凭什么' : undefined} hint="本公司自己运的不等供应商成本；定错了可以取消重新定" onChange={(value) => (write.edited(), setBasis(value))} />
      ) : workbench.failed ? (
        <ReadAgain what="委托" retry={workbench.retry} />
      ) : !workbench.body ? null : offers.length ? (
        <Pick
          label="照哪份委托"
          options={offers.map((each) => {
            const tooLate = Date.parse(each.submittedAt) > starts;
            return { value: each.commission, first: `${commissionNo(each)} · ${names.who(each.provider)}`, second: [agreementText(each), `${formatInstant(each.submittedAt)} 发出`, `${each.members.length} 件`, tooLate ? '货开始运的时候还没发出，定不上' : ''].filter(Boolean).join(' · '), disabled: tooLate };
          })}
          chosen={commission ? [commission] : []}
          issue={write.tried && !commission ? '选一份委托' : undefined}
          onChange={([next]) => (write.edited(), setCommission(next))}
        />
      ) : (
        <Note>{carrier ? `还没有委托过 ${names.who(carrier)}。` : '还没有委托过承运商。'}先登一份委托，再回来定。</Note>
      )}
      {way === 'commission' && workbench.body && onCommission ? (
        <button type="button" className={linkClass} onClick={() => onCommission(row)}>
          没有合适的，登一份委托
        </button>
      ) : null}
      {alike.length > 1 ? <Pick label="同一家没定的，一起定" many unit="段" options={alike.map((each) => segmentOption(each, ''))} chosen={chosen} issue={write.tried && !chosen.length ? '至少勾一段' : undefined} onChange={(next) => (write.edited(), setChosen(next))} /> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 定错了：取消以后回到没定谁来运。 */
export function ReleaseForm({ row, names, ...sheet }: OwnForm & { row: Segment }) {
  const write = useShipmentWrite({ unsaved: false, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const own = row.adoptionStanding === 'SELF_PERFORMED';
  const cover = own ? ({ own: true, generation: row.selfPerformance!.generation } as const) : { commission: row.adoption!.commission, generation: row.adoption!.generation };
  return (
    <FormFrame icon={Undo2} title="定错了，取消" intro={segmentName(row)} write={{ ...write, doing: write.doing || '正在取消…' }} submit="取消，重新定" onSubmit={() => void write.write(false, [releaseJob(row.segment, cover)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">{own ? '这一段现在定的是本公司自己运。' : `这一段现在定的是照委托 ${adoptedNo(row)}，由 ${names.who(row.adoption!.provider)} 运。`}取消以后，回到“没定谁来运”，要重新定一次。</p>
      {own ? null : <p className="type-body text-idpxyz-breadcrumb">照这份委托已经算出供应商成本的，取消不了，要先把那几笔成本作废。</p>}
    </FormFrame>
  );
}

// ── 关段与不运了 ──

export function CloseForm({ row, names, ...sheet }: OwnForm & { row: Segment }) {
  const [chosen, setChosen] = useState<string[]>([row.segment]);
  const [at, setAt] = useState('');
  const alike = useAlike(row, { standing: ['AWAITING_CLOSURE'] }, () => true);
  const write = useShipmentWrite({ unsaved: !!at || chosen.length > 1, unit: '段', domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const late = momentIssue(at, Date.now());
  const picked = alike.filter((each) => chosen.includes(each.segment));
  return (
    <FormFrame
      icon={Lock}
      title="关段"
      intro={segmentName(row)}
      write={{ ...write, doing: write.doing || '正在关…' }}
      submit={picked.length > 1 ? `关掉这 ${picked.length} 段` : '关段'}
      onSubmit={() => void write.write(!picked.length || !!late, picked.map((each) => ({ ...closeJob(each.segment, at), name: segmentName(each) })))}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">货都离开了。关掉以后不能再有货上来，也不能重开；还有货要接着上来的先别关。</p>
      {alike.length > 1 ? (
        <Pick label="别的等关的，一起关" many unit="段" options={alike.map((each) => segmentOption(each, names.who(carrierOf(each) ?? '')))} chosen={chosen} issue={write.tried && !chosen.length ? '至少勾一段' : undefined} onChange={(next) => (write.edited(), setChosen(next))} />
      ) : null}
      <MomentField label="关的时间" value={at} issue={late} onChange={(value) => (write.edited(), setAt(value))} />
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 货不再往下运了：从这一段上记走，交接与签收会自己记，不走这里。 */
export function StopForm({ row, objects, names: _names, ...sheet }: OwnForm & { row: Segment; objects: readonly string[] }) {
  const [chosen, setChosen] = useState<string[]>([...objects]);
  const [basis, setBasis] = useState('');
  const [at, setAt] = useState('');
  const write = useShipmentWrite({ unsaved: !!(basis || at), domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const numberOf = useParcelNumbers(objects);
  const nameOf = (object: string) => numberOf(object).documentNumber ?? parcelNoOf(object);
  const late = momentIssue(at, Date.now()) ?? (at && Date.parse(at) < Date.parse(row.establishedAt) ? '不能早于这一段开始的时间' : undefined);
  return (
    <FormFrame
      icon={CircleStop}
      title="不往下运了"
      intro={objects.length === 1 ? nameOf(objects[0]) : segmentName(row)}
      write={{ ...write, doing: write.doing || '正在记…' }}
      submit="记下来"
      onSubmit={() => void write.write(!basis.trim() || !chosen.length || !!late, chosen.map((object) => stopJob(row.segment, object, basis, at, nameOf)))}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">丢了、毁了、决定不送了的才用。转给别家的登交接单，送到了的登签收，系统会自己把它从这一段上记走。</p>
      {objects.length > 1 ? <Pick label="哪几件" many options={objects.map((object) => ({ value: object, first: nameOf(object), second: `包裹 ${parcelNoOf(object)}`, numbers: [nameOf(object), parcelNoOf(object)] }))} chosen={chosen} issue={write.tried && !chosen.length ? '至少勾一件' : undefined} onChange={(next) => (write.edited(), setChosen(next))} /> : null}
      <Line label="凭什么不运了" value={basis} placeholder="处置决定或者来函的编号" issue={write.tried && !basis.trim() ? '填凭哪份决定' : undefined} onChange={(value) => (write.edited(), setBasis(value))} />
      <MomentField label="从什么时候起" value={at} issue={late} onChange={(value) => (write.edited(), setAt(value))} />
      <Results results={write.results} />
    </FormFrame>
  );
}
