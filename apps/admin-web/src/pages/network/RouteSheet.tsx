import { useState, type ReactNode } from 'react';
import { Route as RouteIcon } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { moduleInfoById } from '../../navigation';
import { useAnswer } from '../../query/answers';
import { StateSlot } from '../../templates/state-slot';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { formatInstant } from '../moment';
import { operatorLabel, operatorOfEvidence } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { transportHash } from '../operations/transport-address';
import { DetailRow } from '../party/detail-primitives';
import { linkClass } from '../party/party-workspace-parts';
import { useServiceProductName } from '../shipment-request/use-service-product-name';
import { priceCardHash } from '../pricing/price-card-address';
import { formatMoney } from '../settlement/money';
import { technicalRows } from '../settlement/ops-ui';
import { Note } from '../shipment-request/shipment-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useRefdataNames } from '../use-refdata-names';
import { listInitialRoutes, listInitialRouteTies, listParcelRouteStandings, listReassessmentsNotJudged, listRerouteSuggestions, listRouteReassessments, type ParcelRouteStanding, type PlannedLegRecord } from './api';
import { notFormedSteps, redrivenOnceFixed, type GuidanceStep } from './initial-route-not-formed';
import { networkHash } from './network-address';
import { notJudgedStep } from './reassessment-not-judged';
import { routePage } from './route-address';
import { eventOf, notJudgedWhole, recordKeys, routeHistoryOf, type RouteRecords } from './route-history';
import { legCostFactsBasisLabels, legCostText, routeCostTotalText } from './route-leg-cost';
import { blockersText, leftWhy, notFormedWhole, recheckNeedsWork, reviewText, routeStep, standingPill, whyOut, type RouteNames, type RouteStep } from './route-standing';
import { versionedCodeText } from './route-selection';

// 路线规划页的右栏：一件包裹现在走哪条路、该做什么、比过哪几条、从头到现在怎么来的。各册点哪一行开的都是它。

const module = moduleInfoById[routePage];
/** 读口按编号的一段对，同一票的 -1 会带出 -10：只留这一件自己的。 */
const own = <Row extends { declaredParcelId: string }>(rows: readonly Row[], parcel: string) => rows.filter((row) => row.declaredParcelId === parcel);

/** 这一件在五册里的记录。哪一册没读到就整份当没读到：少一册的经过会把发生过的事说成没有。 */
async function recordsOf(parcel: string): Promise<ApiResult<RouteRecords>> {
  const ask = { q: parcel, pageSize: 200 };
  const [initial, ties, reassessments, notJudged, suggestions] = await Promise.all([listInitialRoutes(ask), listInitialRouteTies(ask), listRouteReassessments(ask), listReassessmentsNotJudged(ask), listRerouteSuggestions(ask)]);
  if (initial.kind !== 'outcome') return initial;
  if (ties.kind !== 'outcome') return ties;
  if (reassessments.kind !== 'outcome') return reassessments;
  if (notJudged.kind !== 'outcome') return notJudged;
  if (suggestions.kind !== 'outcome') return suggestions;
  return { ...initial, body: { initial: own(initial.body.judgments, parcel), ties: own(ties.body.ties, parcel), reassessments: own(reassessments.body.reassessments, parcel), notJudged: own(notJudged.body.notJudged, parcel), suggestions: own(suggestions.body.suggestions, parcel) } };
}

export interface RouteSheetProps {
  parcel: string;
  /** 从历次几册点进来的那一次。 */
  record?: string;
  names: RouteNames;
  may: (decision: string) => boolean;
  onAct: (act: NonNullable<RouteStep['act']>, row: ParcelRouteStanding) => void;
  onClose: () => void;
}
export function RouteSheet(props: RouteSheetProps) {
  const { parcel, onClose } = props;
  const { answer, retry } = useAnswer(['network', 'route-standing', parcel], () => listParcelRouteStandings({ filters: { parcel: [parcel] } }));
  const row = answer?.kind === 'outcome' ? answer.body.standings[0] : undefined;
  if (row) return <Body key={parcel} row={row} {...props} />;
  const state = catalogueViewState(answer, 0, retry, { module, endpoint: '', emptyTitle: '', emptyDescription: '' });
  return (
    <Frame icon={RouteIcon} title={parcelNoOf(parcel)} intro="" actions={[]} onClose={onClose}>
      {answer?.kind === 'outcome' ? <p>系统还没替这一件定过路线，或者它的客户不在你能看到的范围里。</p> : state.kind === 'ready' ? null : <StateSlot state={state} />}
    </Frame>
  );
}

function Body({ row, record, names, may, onAct, onClose }: RouteSheetProps & { row: ParcelRouteStanding }) {
  const { plan, candidates = [], notFormed } = row;
  const parcel = row.declaredParcelId;
  const customers = useCustomerNames();
  const productName = useServiceProductName(row.serviceProduct);
  const { documentNumber, cancelled, note } = useParcelNumbers([parcel])(parcel);
  const records = useAnswer(['network', 'route-records', parcel], () => recordsOf(parcel));
  const body = records.answer?.kind === 'outcome' ? records.answer.body : null;
  // 点进来的那一次带着自己的建议或并列就说那一次的，否则说还等着人定的。
  const suggestion = body?.suggestions.find((each) => record === recordKeys.reroute(each.correlationId) || record === recordKeys.recheck(each.correlationId)) ?? body?.suggestions.find((each) => each.state === 'PENDING');
  const tie = body?.ties.find((each) => recordKeys.tie(each) === record) ?? body?.ties.find((each) => each.state === 'PENDING');
  const missed = body?.notJudged.find((each) => recordKeys.missed(each.correlationId) === record);
  const refdata = useRefdataNames();
  const costOf = (candidate: string) => {
    const cost = tie?.tied.find((each) => each.candidate === candidate);
    return cost ? formatMoney(String(cost.amountMinor), cost.currency, cost.currency, refdata) : '';
  };
  const pill = standingPill(row);
  const step = cancelled ? null : routeStep(row, may);
  const act = step?.act;
  const actions: SheetAction[] = step && act && act !== 'see' ? [{ label: step.label, title: step.title, main: true, run: () => onAct(act, row) }] : [];
  const left = leftWhy(plan?.leftBasis, names);
  // 改过路的，头一次定的那条各段还看得到：对账和追问当初为什么这么走都要它。
  const first = body?.initial.find((each) => !!plan && !!each.planVersion && each.planVersion !== plan.version);
  const gone = !!plan && row.standing !== 'PLAN_IN_FORCE' && row.standing !== 'CONCLUDED';
  const outs = candidates.filter((each) => each.outcome !== 'QUALIFIED').map((each) => ({ id: each.id, ...whyOut(each, names) }));
  return (
    <Frame icon={RouteIcon} title={documentNumber ?? parcelNoOf(parcel)} intro={[documentNumber ? `包裹 ${parcelNoOf(parcel)}` : '', customers.get(row.customerAccountId) ?? row.customerAccountId].filter(Boolean).join(' · ')} actions={actions} onClose={onClose}>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        {plan?.rerouted && row.standing === 'PLAN_IN_FORCE' ? <span className="text-idpxyz-breadcrumb">中途改过路</span> : null}
        {step && !act ? <span className="text-idpxyz-breadcrumb">等有「授权改路」授予的同事来定</span> : null}
      </p>
      {cancelled ? <Note>这一件取消了，不用再替它定路线。</Note> : null}
      {row.standing === 'CHOICE_PENDING' ? <p>{notFormed?.tiedCandidates?.length ?? 0} 条线路一样便宜，系统选不出一条。定下来以前，这件货没有路线。</p> : null}
      {row.standing === 'REROUTE_PENDING' && !plan ? <p>头一次比的时候没有一条走得了。后来又比过，{suggestion?.state === 'PENDING' ? `${suggestion.blockers.length} 条` : '几条'}线路一样便宜，系统选不出一条。定下来以前，这件货没有路线。</p> : null}
      {row.standing === 'REROUTE_PENDING' && plan ? (
        <p>
          {left ? `${left}，` : ''}原来的路走不了了。{suggestion?.state === 'PENDING' ? `现在走得了的有 ${suggestion.candidates.filter((each) => each.outcome === 'QUALIFIED').length} 条，系统没有自己改：${blockersText(suggestion.blockers)}。` : ''}
        </p>
      ) : null}
      {row.standing === 'NOT_FORMED' && notFormed ? (
        <Part title="缺什么">
          <p>{notFormedWhole(notFormed.reason)}。</p>
          <Steps steps={notFormedSteps(notFormed, names.line)} />
          {redrivenOnceFixed(notFormed) && !cancelled ? <p className="text-idpxyz-breadcrumb">补好以后，系统会自动再定一次。</p> : null}
        </Part>
      ) : null}
      {row.standing === 'NO_CURRENT_ROUTE' ? (
        <Part title="为什么没有路">
          {plan ? (
            <Steps steps={[{ text: `${[left, '原来的路走不了了'].filter(Boolean).join('，')}。`, to: { label: '去网络与网点', hash: networkHash('lines') } }]} />
          ) : outs.length ? (
            <>
              {row.review ? <p>头一次比的时候：</p> : null}
              <Steps steps={outs.map(({ id, text, to }) => ({ text: `「${names.line(id)}」${text}。`, to }))} />
            </>
          ) : (
            <Steps steps={[{ text: '没有一条线路能拿来比：给这项服务登上线路，再定选线规则。', to: { label: '去网络与网点', hash: networkHash('lines') } }]} />
          )}
          {row.review ? (
            <p>
              最近一次比是 {formatInstant(row.review.reviewedAt)}：{reviewText(row.review.candidateState)}。
            </p>
          ) : null}
          {cancelled ? null : <p className="text-idpxyz-breadcrumb">改好以后，货下一次交接时系统会再比一次，比得出最便宜的一条就自动定下来。</p>}
        </Part>
      ) : null}
      {row.standing === 'PLAN_IN_FORCE' && recheckNeedsWork(row) && row.recheck ? (
        <Note>
          上次复核没判成（{formatInstant(row.recheck.settledAt)}）：{notJudgedWhole(row.recheck.reason)}。原来的路照走。{notJudgedStep(row.recheck)}{' '}
          {row.recheck.reason === 'FREEZE_FORM_UNCONFIGURED' || row.recheck.reason === 'REASSESS_EVIDENCE_NOT_CONFIGURED' ? (
            <a className={linkClass} href={networkHash('lines')}>
              去改选线规则
            </a>
          ) : null}
        </Note>
      ) : null}
      {plan ? (
        <Part title={gone ? '原来走哪条路' : '走哪条路'}>
          <Legs legs={plan.legs} names={names} dim={gone} />
          <dl className="space-y-1.5 type-body">
            {routeCostTotalText(plan.legs) ? (
              <DetailRow label="选路时估的成本">
                {routeCostTotalText(plan.legs)}
                <span className="ml-2 text-idpxyz-breadcrumb">{basisOf(plan.legs)}</span>
              </DetailRow>
            ) : null}
            {row.serviceProduct ? <DetailRow label="服务产品">{productName ?? row.serviceProduct}</DetailRow> : null}
            {plan.selectedLine ? (
              <DetailRow label="线路">
                <a className={linkClass} href={networkHash('lines', plan.selectedLine.split('@')[0])}>
                  {versionedCodeText(plan.selectedLine)}
                </a>
              </DetailRow>
            ) : null}
            <DetailRow label="选线规则">{versionedCodeText(plan.routeStrategy)}</DetailRow>
            <DetailRow label="从什么时候起走">{formatInstant(plan.effectiveFrom)}</DetailRow>
          </dl>
        </Part>
      ) : null}
      {first?.legs?.length ? (
        <Part title="头一次定的那条">
          <Legs legs={first.legs} names={names} dim label="头一次定的各段" />
          {routeCostTotalText(first.legs) ? (
            <p className="type-body text-idpxyz-breadcrumb">
              选路时估的成本 {routeCostTotalText(first.legs)} {basisOf(first.legs)}
            </p>
          ) : null}
        </Part>
      ) : null}
      {suggestion ? <Compared title={suggestion.state === 'PENDING' ? '能换哪几条' : '那次能换哪几条'} names={names} lines={suggestion.candidates.map((each) => ({ id: each.id, said: each.id === suggestion.decision?.candidate ? '改走这一条' : whyOut(each, names).text }))} /> : null}
      {tie && tie.state !== 'PENDING' ? <Compared title="那次一样便宜的" names={names} lines={tie.tied.map(({ candidate }) => ({ id: candidate, said: [costOf(candidate), candidate === tie.decision?.candidate ? '定了这一条' : ''].filter(Boolean).join(' · ') }))} /> : null}
      {candidates.length && (plan || row.standing !== 'NO_CURRENT_ROUTE') ? (
        <Compared
          title={plan ? '定的时候比过哪几条' : '比过哪几条'}
          names={names}
          lines={candidates.map((each) => ({
            id: each.id,
            said: each.id === plan?.selectedLine ? '选了这一条' : notFormed?.tiedCandidates?.includes(each.id) ? ['一样便宜', costOf(each.id)].filter(Boolean).join(' · ') : each.outcome === 'QUALIFIED' ? '走得了，没有选它' : whyOut(each, names).text,
          }))}
        />
      ) : null}
      {missed && !(row.standing === 'PLAN_IN_FORCE' && recheckNeedsWork(row)) ? (
        <Part title="点的这一次">
          <p>
            货 {formatInstant(missed.triggerOccurredAt)} 过了一次交接，系统没能复核：{notJudgedWhole(missed.reason)}。{notJudgedStep(missed)}
          </p>
        </Part>
      ) : null}
      <History records={body} failed={records.answer !== null && records.answer.kind !== 'outcome'} retry={records.retry} record={record} names={names} />
      <p className="flex flex-wrap gap-x-4 gap-y-1">
        <a className={linkClass} href={shipmentDetailHash(row.shipmentRequestId)}>
          看运单{documentNumber ? ` ${documentNumber}` : ''}
        </a>
        <a className={linkClass} href={transportHash({ keyword: parcel })}>
          看这件货的运输段
        </a>
      </p>
      <TechnicalDetails
        rows={technicalRows([
          { label: '包裹标识', value: parcel },
          { label: '运单号', value: note },
          { label: '委托标识', value: row.shipmentRequestId },
          { label: '客户编码', value: row.customerAccountId },
          { label: '受理基线', value: row.acceptanceBaseline },
          { label: '服务目的', value: labelFor(row.servicePurpose) },
          { label: '现状码', value: row.standing },
          { label: '原因码', value: notFormed?.reason },
          { label: '计划版本', value: plan?.version },
          { label: '计划状态', value: plan?.applicability },
          { label: '状态依据', value: plan?.leftBasis },
          { label: '建议所在的复核', value: suggestion?.correlationId },
          { label: '没判成的那次', value: missed && `${missed.correlationId} · 交接 ${missed.triggerOccurredAt}` },
          { label: '那次的原因码', value: missed && [missed.reason, missed.evidenceGap, missed.reassessCondition].filter(Boolean).join(' · ') },
          // 段引用单列一行、原样可复制：末端交接声明计划段时照抄它。
          ...(plan?.legs ?? []).flatMap((leg, index) => [
            { label: `第 ${index + 1} 段引用`, value: leg.reference },
            { label: `第 ${index + 1} 段`, value: `${leg.kind} · ${leg.from} → ${leg.to} · ${leg.responsible} · ${leg.windowBasis}` },
            { label: `第 ${index + 1} 段成本评价`, value: leg.costEvaluation },
          ]),
        ])}
      />
    </Frame>
  );
}

function basisOf(legs: readonly PlannedLegRecord[]): string {
  const bases = [...new Set(legs.flatMap((leg) => leg.costFactsBasis ?? []))];
  return bases.length === 1 ? (legCostFactsBasisLabels[bases[0]] ?? '') : '';
}
const Compared = ({ title, lines, names }: { title: string; lines: readonly { id: string; said: string }[]; names: RouteNames }) => (
  <Part title={title}>
    <ul className="space-y-1.5">
      {lines.map(({ id, said }) => (
        <li key={id}>
          <span className="block break-words text-idpxyz-text">{names.line(id)}</span>
          <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{[versionedCodeText(id), said].filter(Boolean).join(' · ')}</span>
        </li>
      ))}
    </ul>
  </Part>
);
const Steps = ({ steps }: { steps: readonly GuidanceStep[] }) => (
  <ul className="space-y-1.5">
    {steps.map(({ text, to }) => (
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
);

/** 一段一行：从哪到哪、什么时候走什么时候到、估的多少钱。最后一段派到门上，没有到达网点。 */
function Legs({ legs, names, dim, label = '路上各段' }: { legs: readonly PlannedLegRecord[]; names: RouteNames; dim: boolean; label?: string }) {
  return (
    <ol aria-label={label} className={`border-l-2 border-idpxyz-border ${dim ? 'opacity-70' : ''}`}>
      {legs.map((leg) => {
        const cost = legCostText(leg);
        return (
          <li key={leg.reference} className="relative pb-3 pl-4 last:pb-0">
            <span aria-hidden className="absolute -left-[5px] top-1.5 h-2 w-2 rounded-full bg-[color:var(--ds-status-info-fg)]" />
            <span className="block break-words text-idpxyz-textBright">
              {names.place(leg.from)} → {leg.kind === 'DELIVERY' ? '送到收件人' : names.place(leg.to)}
            </span>
            <span className="block type-caption leading-5 text-idpxyz-breadcrumb">
              {formatInstant(leg.earliest)} 到 {formatInstant(leg.latest)}
            </span>
            {cost && leg.costPlan ? (
              <a className={`block break-words type-caption leading-5 ${linkClass}`} href={priceCardHash(leg.costPlan.split('/')[0])}>
                {cost}
              </a>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** 先摆最近这几条，其余的点开再摆；从历次几册点进来的那一次一定摆着。 */
const shownAtFirst = 6;
function History({ records, failed, retry, record, names }: { records: RouteRecords | null; failed: boolean; retry: () => void; record?: string; names: RouteNames }) {
  const [all, setAll] = useState(false);
  const operators = useOperatorNames();
  const events = records ? routeHistoryOf(records, names).reverse() : [];
  const at = eventOf(events, record);
  const shown = all ? events : events.slice(0, Math.max(shownAtFirst, at + 1));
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
  else if (!events.length) content = <p className="text-idpxyz-breadcrumb">还没有定过，也没有复核过。</p>;
  else
    content = (
      <ol aria-label="路线的经过" className="space-y-2">
        {shown.map((event, index) => (
          <li key={event.key} aria-current={index === at ? 'true' : undefined} className={index === at ? 'rounded-lg border border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)] px-3 py-2' : ''}>
            <span className="block break-words text-idpxyz-text">{event.text}</span>
            <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">
              {[formatInstant(event.at), event.by ? `${operatorLabel(operatorOfEvidence(event.by), operators) ?? event.by}定的` : '', event.note ?? ''].filter(Boolean).join(' · ')}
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
