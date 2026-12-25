import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleHelp, ClipboardCheck, PenLine, Truck, Undo2 } from 'lucide-react';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { everyPage } from '../customs/every-page';
import { formatInstant } from '../moment';
import { listInitialRoutes } from '../network/api';
import { Choice, FormFrame } from '../network/network-fields';
import { inputClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { findShipmentRequestView, lookUpParcelNumbers } from '../shipment-request/api';
import { MomentField, momentIssue } from '../shipment-request/label-fields';
import { manualDispatchTaskPrefillOf } from '../shipment-request/manual-dispatch-link';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Line, Note, Pick, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { goodsNumberReaders } from './handover-goods';
import { HandoverGoodsTools } from './HandoverGoodsTools';
import type { NumberOf } from './node-ops-parts';
import { dispatchIssues, dispatchJob, resultIssues, resultJobs, resultRun, resultText, revokeJob, settleJob, signIssues, signJob, type DispatchDraft, type ResultDraft, type ResultLine, type RevokeDraft, type SettleDraft, type SignDraft } from './transport-draft';
import { attemptOutcomes, type AttemptOutcome } from './transport-queues';
import { listDeliveryStandings, type DeliveryStandingRecord } from './transport-registers';
import { placeText, windowOf } from './TransportTables';
import { useDeliveryMethods } from './use-delivery-methods';
import type { TransportNames } from './use-transport-names';

// 派送的几张表单：建派送任务、登结果与签收、把说不准的定下来、撤销签收。

type OwnForm = SheetForm & { names: TransportNames };
const newId = () => generateReadableId('').slice(1);
const nameWith = (numberOf: NumberOf) => (object: string) => numberOf(object).documentNumber ?? parcelNoOf(object);
const goodsOption = (object: string, numberOf: NumberOf, second = '') => {
  const { documentNumber, cancelled } = numberOf(object);
  return { value: object, first: documentNumber ?? parcelNoOf(object), second: [documentNumber ? `包裹 ${parcelNoOf(object)}` : '', second, cancelled ? '取消了' : ''].filter(Boolean).join(' · '), numbers: [documentNumber ?? '', parcelNoOf(object)].filter(Boolean) };
};

// ── 建派送任务 ──

export interface DispatchSeed {
  objects: readonly string[];
  kind?: DispatchDraft['kind'];
  place?: string;
  from?: string;
  to?: string;
  conditions?: string;
}
type Known = Pick<DispatchDraft, 'place' | 'from' | 'to' | 'conditions'> & { siblings: string[] };
/** 这一票已经定下的：同一票还在走的几件、收件地点、交付条件，和路线最后一段的时间。 */
async function knownOf(object: string): Promise<ApiResult<Known>> {
  const found = await lookUpParcelNumbers([object]);
  if (found.kind !== 'outcome') return found;
  const shipment = found.body.matches[0]?.shipmentRequestId;
  if (!shipment) return { kind: 'outcome', status: 200, body: { place: '', from: '', to: '', conditions: '', siblings: [object] } };
  const [view, routes] = await Promise.all([
    findShipmentRequestView(shipment),
    everyPage(
      (after) => listInitialRoutes({ q: shipment, pageSize: 200 }, after),
      (body) => body.judgments,
    ),
  ]);
  if (view.kind !== 'outcome') return view;
  const { deliveryPlace, commercialResolution, declaredParcels } = view.body.request;
  const all = declaredParcels.filter((parcel) => !parcel.cancelledAt).map((parcel) => parcel.parcelId);
  const standings = await listDeliveryStandings({ filters: { object: all }, pageSize: 200 });
  // 同一票里已经在派、签收了的不摆出来：勾上会多派一次。
  const busy = new Set(standings.kind === 'outcome' ? standings.body.goods.filter((row) => row.nextStep !== 'OPEN_TASK' && row.nextStep !== 'REDELIVER').map((row) => row.object) : []);
  const live = all.filter((parcel) => parcel === object || !busy.has(parcel));
  const { values } = manualDispatchTaskPrefillOf({ deliveryPlace, commercialResolution, liveParcelIds: live, routes: routes.kind === 'outcome' ? routes.body : null });
  const text = (value: string | string[]) => (typeof value === 'string' ? value : '');
  return { kind: 'outcome', status: 200, body: { place: text(values.place), from: text(values.windowFrom), to: text(values.windowTo), conditions: text(values.conditions), siblings: live.length ? live : [object] } };
}
const taskKinds = [
  { value: 'DELIVERY', label: '送到收件人手上' },
  { value: 'PICKUP', label: '上门去收' },
] as const;
/** 建一项任务。`again` 是没送到、另约时间再派；没有带着货来的照单子抄号，送货和上门收货都行。 */
export function DispatchForm({ seed, again, names: _names, ...sheet }: OwnForm & { seed: DispatchSeed; again?: boolean }) {
  const [first] = seed.objects;
  const blank = !seed.objects.length;
  const [draft, setDraft] = useState<DispatchDraft>(() => ({ id: newId(), kind: seed.kind ?? 'DELIVERY', objects: seed.objects, numbers: '', place: seed.place ?? '', from: seed.from ?? '', to: seed.to ?? '', conditions: seed.conditions ?? '' }));
  const touched = useRef(false);
  const write = useShipmentWrite({ unsaved: touched.current, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const known = useAnswer(['operations', 'dispatch-known', first ?? ''], () => knownOf(first), { enabled: !!first });
  const body = known.answer?.kind === 'outcome' ? known.answer.body : null;
  const put = (next: Partial<DispatchDraft>) => {
    write.edited();
    touched.current = true;
    setDraft((now) => ({ ...now, ...next }));
  };
  // 读回来的只补空着的格：带过来的、人已经改过的不动。再派的时间要重约，不带原来的。
  useEffect(() => {
    if (body) setDraft((now) => ({ ...now, place: now.place || body.place, conditions: now.conditions || body.conditions, ...(again ? {} : { from: now.from || body.from, to: now.to || body.to }) }));
  }, [body, again]);
  const choices = useMemo(() => [...new Set([...seed.objects, ...(body?.siblings ?? [])])], [seed.objects, body]);
  const numberOf = useParcelNumbers(choices);
  const issues = dispatchIssues(draft);
  const shown = write.tried ? issues : {};
  const [ownPlace, setOwnPlace] = useState(false);
  const fixed = !ownPlace && !!draft.place && placeText(draft.place) !== draft.place;
  const pickup = draft.kind === 'PICKUP';
  const placeLabel = pickup ? '到哪去收' : '送到哪';
  return (
    <FormFrame
      icon={Truck}
      title={again ? '另约时间再派' : pickup ? '建上门揽收任务' : '建派送任务'}
      intro={draft.objects.length ? `${nameWith(numberOf)(draft.objects[0])}${draft.objects.length > 1 ? ` 等 ${draft.objects.length} 件` : ''}` : blank ? '照派送单建' : ''}
      write={{ ...write, doing: write.doing || '正在建…' }}
      submit="建任务"
      onSubmit={() => void write.write(Object.keys(issues).length > 0, [dispatchJob(draft, goodsNumberReaders)])}
      onClose={sheet.onClose}
    >
      {known.answer && !body ? <Note>这一票的收件地点和路线没有读到，照派送单填。</Note> : null}
      {blank ? (
        <>
          <Slot label="去做什么" must as="div">
            <Choice label="去做什么" options={taskKinds} value={draft.kind} onChange={(kind) => put({ kind })} />
          </Slot>
          <Slot label={pickup ? '收哪几件' : '派哪几件'} must as="div" issue={shown.objects}>
            <textarea
              rows={3}
              aria-label={pickup ? '收哪几件' : '派哪几件'}
              className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ') + ' font-mono'}
              placeholder="运单号、包裹号或客户件号，一行一个，也可以贴一串"
              value={draft.numbers}
              data-wrong={shown.objects ? '' : undefined}
              onChange={(event) => put({ numbers: event.target.value })}
            />
            <HandoverGoodsTools value={draft.numbers} onChange={(numbers) => put({ numbers })} />
          </Slot>
        </>
      ) : null}
      {choices.length > 1 ? <Pick label="派哪几件" many options={choices.map((object) => goodsOption(object, numberOf))} chosen={draft.objects} issue={shown.objects} onChange={(objects) => put({ objects })} /> : null}
      {fixed ? (
        <Slot label={placeLabel} must as="div">
          <p className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
            <span>{placeText(draft.place)}</span>
            <button type="button" className="text-[color:var(--ds-text-link)] hover:underline" onClick={() => (setOwnPlace(true), put({ place: '' }))}>
              送到别处
            </button>
          </p>
        </Slot>
      ) : (
        <Line label={placeLabel} value={draft.place} placeholder="单子上的地址" issue={shown.place} onChange={(place) => put({ place })} />
      )}
      <MomentField label={pickup ? '最早什么时候去收' : '最早什么时候送'} must value={draft.from} issue={shown.from} hint={pickup ? '和寄件人、承运商约好的时间' : '和收件人、承运商约好的时间'} onChange={(from) => put({ from })} />
      <MomentField label={pickup ? '最晚什么时候收走' : '最晚什么时候送到'} must value={draft.to} issue={shown.to} hint={pickup ? undefined : '过了还没有结果，会列进「停在路上」'} onChange={(to) => put({ to })} />
      <Line label="照什么条件交" value={draft.conditions} placeholder={pickup ? '如：当面点清件数' : '如：本人签收；或者合同上写的交付条件'} issue={shown.conditions} hint={body?.conditions && draft.conditions === body.conditions ? '带的是这一票受理时照合同定的那一份' : undefined} onChange={(conditions) => put({ conditions })} />
    </FormFrame>
  );
}

// ── 登结果与签收 ──

/** 签收那三格：几件一起签收的共用一张签收单。 */
function SignFields({ draft, issues, put }: { draft: SignDraft; issues: Partial<Record<'method' | 'recipient', string>>; put: (next: Partial<SignDraft>) => void }) {
  const methods = useDeliveryMethods();
  return (
    <>
      <Line label="谁签收的" value={draft.recipient} placeholder="签收单上签的名字，或者前台、快递柜" issue={issues.recipient} onChange={(recipient) => put({ recipient })} />
      <Slot label="怎么交的" must as="div" issue={issues.method}>
        {methods.length ? (
          <span className="block" data-wrong={issues.method ? '' : undefined}>
            <SearchableSelect options={methods} value={draft.method} ariaLabel="怎么交的" emptyLabel="选一种" onChange={(method) => put({ method })} />
          </span>
        ) : (
          <input aria-label="怎么交的" className={inputClass} placeholder="如：当面交给本人" value={draft.method} data-wrong={issues.method ? '' : undefined} onChange={(event) => put({ method: event.target.value })} />
        )}
      </Slot>
    </>
  );
}

/** 同一辆车送到同一处、还等着结果的几件：一张签收单上的，一起勾。 */
async function sameStop(row: DeliveryStandingRecord): Promise<ApiResult<DeliveryStandingRecord[]>> {
  if (!row.segment) return { kind: 'outcome', status: 200, body: [row] };
  const found = await everyPage(
    (after) => listDeliveryStandings({ filters: { segment: [row.segment!], nextStep: ['RECORD_RESULT', 'REDELIVER'] }, pageSize: 200 }, after),
    (body) => body.goods,
  );
  return found.kind === 'outcome' ? { ...found, body: found.body.filter((each) => each.task && each.task.place === row.task?.place) } : found;
}
export function ResultForm({ row, names, ...sheet }: OwnForm & { row: DeliveryStandingRecord }) {
  const [chosen, setChosen] = useState<string[]>([row.object]);
  const [draft, setDraft] = useState<ResultDraft>(() => ({ id: newId(), by: row.carrier ?? row.handedTo ?? row.attempt?.executedBy ?? '', at: '', slip: '', method: '', recipient: '', lines: {} }));
  const run = useRef(resultRun());
  // 登上的那几件重读以后就不在等结果的里头了：见过的都留着，没全成再按一次时，签收还接得上。
  const seen = useRef(new Map([[row.object, row]]));
  const others = useAnswer(['operations', 'same-stop', row.object], () => sameStop(row));
  const goods = useMemo(() => {
    for (const each of others.answer?.kind === 'outcome' ? others.answer.body : []) if (!seen.current.has(each.object)) seen.current.set(each.object, each);
    return [...seen.current.values()];
  }, [others.answer]);
  const numberOf = useParcelNumbers(goods.map((each) => each.object));
  const nameOf = nameWith(numberOf);
  const picked = goods.filter((each) => chosen.includes(each.object));
  const objects = picked.map((each) => each.object);
  const write = useShipmentWrite({ unsaved: !!(draft.slip || draft.recipient || draft.method || Object.keys(draft.lines).length), unit: '笔', domain: 'operations', onDirty: sheet.onDirty, onDone: (_, results) => sheet.onDone(resultText(draft, objects), results) });
  const put = (next: Partial<ResultDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...next }));
  };
  const lineOf = (object: string): ResultLine => draft.lines[object] ?? { outcome: 'DELIVERED', why: '' };
  const putLine = (object: string, next: Partial<ResultLine>) => put({ lines: { ...draft.lines, [object]: { ...lineOf(object), ...next } } });
  const { lines: unexplained, ...issues } = resultIssues(draft, objects);
  const late = momentIssue(draft.at, Date.now());
  const shown = write.tried ? issues : {};
  const signs = objects.some((object) => lineOf(object).outcome === 'DELIVERED');
  return (
    <FormFrame
      icon={ClipboardCheck}
      title="登派送结果"
      intro={row.task ? windowOf(row.task.windowFrom, row.task.windowTo) : ''}
      write={{ ...write, doing: write.doing || '正在登…' }}
      submit={signs ? '登结果和签收' : '登结果'}
      onSubmit={() => void write.write(Object.keys(issues).length > 0 || unexplained.size > 0 || !!late, resultJobs(picked, draft, run.current, nameOf))}
      onClose={sheet.onClose}
    >
      {goods.length > 1 ? (
        <Pick label="签收单上有哪几件" many options={goods.map((each) => goodsOption(each.object, numberOf))} chosen={chosen} issue={shown.objects} onChange={(next) => (write.edited(), setChosen(next))} />
      ) : null}
      <Slot label="送到了没有" must as="div">
        <ul className="space-y-2.5">
          {objects.map((object) => {
            const { outcome, why } = lineOf(object);
            const wrong = write.tried && unexplained.has(object);
            return (
              <li key={object} className="space-y-1.5">
                {objects.length > 1 ? <span className="block font-mono type-body text-idpxyz-text">{nameOf(object)}</span> : null}
                <Choice label={`${nameOf(object)} 送到了没有`} options={attemptOutcomes} value={outcome} onChange={(next: AttemptOutcome) => putLine(object, { outcome: next })} />
                {outcome === 'DELIVERED' ? null : (
                  <>
                    <input aria-label={`${nameOf(object)} 没送到的原因`} className={inputClass} placeholder={outcome === 'NO_ONE_TO_RECEIVE' ? '如：没人在家，留了条' : outcome === 'WRONG_ADDRESS' ? '如：门牌号不存在' : '如：外箱破了不肯收'} value={why} data-wrong={wrong ? '' : undefined} onChange={(event) => putLine(object, { why: event.target.value })} />
                    {wrong ? <span className="block type-caption text-idpxyz-danger">写一句为什么没送到</span> : null}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </Slot>
      <Slot label="谁去派的" must as="div" issue={shown.by}>
        <span className="block" data-wrong={shown.by ? '' : undefined}>
          <SearchableSelect options={names.carriers} value={draft.by} ariaLabel="谁去派的" emptyLabel="选承运商" onChange={(by) => put({ by })} />
        </span>
      </Slot>
      {signs ? <SignFields draft={draft} issues={shown} put={put} /> : null}
      <Line label={signs ? '签收单号' : '派送单号'} value={draft.slip} placeholder="单上印的编号" issue={shown.slip} onChange={(slip) => put({ slip })} />
      <MomentField label={signs ? '签收的时间' : '去送的时间'} value={draft.at} issue={late} hint="空着就按现在" onChange={(at) => put({ at })} />
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 只差签收的：派送结果已经是妥投。 */
export function SignForm({ row, names: _names, ...sheet }: OwnForm & { row: DeliveryStandingRecord }) {
  const [draft, setDraft] = useState<SignDraft>({ method: '', recipient: '', slip: row.attempt?.manualEntry?.original ?? '' });
  const write = useShipmentWrite({ unsaved: !!(draft.method || draft.recipient), domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const numberOf = useParcelNumbers([row.object]);
  const nameOf = nameWith(numberOf);
  const put = (next: Partial<SignDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...next }));
  };
  const issues = signIssues(draft);
  const shown = write.tried ? issues : {};
  return (
    <FormFrame
      icon={PenLine}
      title="登签收"
      intro={nameOf(row.object)}
      write={{ ...write, doing: write.doing || '正在登…' }}
      submit="登签收"
      onSubmit={() => void write.write(Object.keys(issues).length > 0, [signJob(row.attempt!.attempt, row.object, draft, nameOf)])}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">{`${formatInstant(row.attempt!.occurredAt)} 妥投了，签收时间就按它。`}</p>
      <SignFields draft={draft} issues={shown} put={put} />
      <Line label="签收单号" value={draft.slip} placeholder="单上印的编号" issue={shown.slip} onChange={(slip) => put({ slip })} />
    </FormFrame>
  );
}

/** 承运商报来的结果说不准：问清楚以后定。 */
export function SettleForm({ row, names, ...sheet }: OwnForm & { row: DeliveryStandingRecord }) {
  const attempt = row.attempt!;
  const [draft, setDraft] = useState<SettleDraft>({ outcome: '' as AttemptOutcome, why: '', source: '', at: '' });
  const write = useShipmentWrite({ unsaved: !!(draft.outcome || draft.why || draft.source), domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const numberOf = useParcelNumbers([row.object]);
  const put = (next: Partial<SettleDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...next }));
  };
  const late = momentIssue(draft.at, Date.now());
  const issues = {
    ...(draft.outcome ? {} : { outcome: '选到底怎样' }),
    ...(draft.outcome && draft.outcome !== 'DELIVERED' && !draft.why.trim() ? { why: '写一句为什么没送到' } : {}),
    ...(draft.source.trim() ? {} : { source: '填凭什么定的' }),
  };
  const shown: { outcome?: string; why?: string; source?: string } = write.tried ? issues : {};
  return (
    <FormFrame
      icon={CircleHelp}
      title="把结果定下来"
      intro={nameWith(numberOf)(row.object)}
      write={{ ...write, doing: write.doing || '正在定…' }}
      submit="定下来"
      onSubmit={() => void write.write(Object.keys(issues).length > 0 || !!late, [settleJob(row, draft)])}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">{`${names.who(attempt.executedBy)} ${formatInstant(attempt.occurredAt)} 去送过，${attempt.basis ? `说的是：${attempt.basis}` : '结果说不准'}。`}</p>
      <Slot label="到底怎样" must as="div" issue={shown.outcome}>
        <Choice label="到底怎样" options={attemptOutcomes} value={draft.outcome} wrong={!!shown.outcome} onChange={(outcome: AttemptOutcome) => put({ outcome })} />
      </Slot>
      {draft.outcome && draft.outcome !== 'DELIVERED' ? <Line label="为什么没送到" value={draft.why} placeholder="如：没人在家" issue={shown.why} onChange={(why) => put({ why })} /> : null}
      <Line label="凭什么定的" value={draft.source} placeholder="如：承运商发来的签收照片、邮件编号" issue={shown.source} onChange={(source) => put({ source })} />
      <MomentField label="实际的时间" value={draft.at} issue={late} hint={`空着就按 ${formatInstant(attempt.occurredAt)}`} onChange={(at) => put({ at })} />
    </FormFrame>
  );
}

export function RevokeForm({ row, names: _names, ...sheet }: OwnForm & { row: DeliveryStandingRecord }) {
  const delivery = row.delivery!;
  const [draft, setDraft] = useState<RevokeDraft>({ reason: '', slip: '', at: '' });
  const write = useShipmentWrite({ unsaved: !!(draft.reason || draft.slip), domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const numberOf = useParcelNumbers([row.object]);
  const put = (next: Partial<RevokeDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...next }));
  };
  const issues = { ...(draft.reason.trim() ? {} : { reason: '写一句为什么撤销' }), ...(draft.slip.trim() ? {} : { slip: '填凭哪份单据' }) };
  const shown: { reason?: string; slip?: string } = write.tried ? issues : {};
  const late = momentIssue(draft.at, Date.now()) ?? (draft.at && Date.parse(draft.at) < Date.parse(delivery.occurredAt) ? '不能早于签收的时间' : undefined);
  return (
    <FormFrame
      icon={Undo2}
      title="撤销签收"
      intro={nameWith(numberOf)(row.object)}
      write={{ ...write, doing: write.doing || '正在撤…' }}
      submit="撤销签收"
      onSubmit={() => void write.write(Object.keys(issues).length > 0 || !!late, [revokeJob(delivery, draft)])}
      onClose={sheet.onClose}
    >
      <Note>{`${formatInstant(delivery.occurredAt)} 由 ${delivery.recipient} 签收的这一份撤下来，客户那边也看不到了，确认过的运费照规则冲回。撤了不能恢复，货要再派一次、重新签收。`}</Note>
      <Line label="为什么撤销" value={draft.reason} placeholder="如：签错了门牌，收件人没有收到" issue={shown.reason} onChange={(reason) => put({ reason })} />
      <Line label="凭哪份单据" value={draft.slip} placeholder="如：承运商的更正说明、客户来函的编号" issue={shown.slip} onChange={(slip) => put({ slip })} />
      <MomentField label="从什么时候起不算数" value={draft.at} issue={late} onChange={(at) => put({ at })} />
      <Hint>签收单登错字、换了签收人的，也先撤销，再照对的登一次。</Hint>
    </FormFrame>
  );
}
