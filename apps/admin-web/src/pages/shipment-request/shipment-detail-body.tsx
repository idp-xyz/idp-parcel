import { useCallback, useState, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { TechnicalDetails, type TechnicalRow } from '../../components/TechnicalDetails';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { documentTypeWords } from '../../vocabulary/document-numbering';
import { objectNouns } from '../../vocabulary/objects';
import { labelFor } from '../../vocabulary/status';
import { formatInstant } from '../moment';
import { placeLabel } from '../network/place-names';
import { versionedCodeText } from '../network/route-selection';
import { usePlaceNames } from '../network/use-place-names';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { offsiteNamesOf, useWorkScopeNames } from '../operator-access/use-work-scope-names';
import { useNameDirectory } from '../party/RefLink';
import { refHash } from '../party/ref-links';
import { countryLabel, currencyMinorScale } from '../refdata-names';
import type { CustomerChargeRecord } from '../settlement/api';
import { feeItemLabel } from '../settlement/ops-refs';
import { useRefdataNames } from '../use-refdata-names';
import type { ShipmentRequestDetail } from './api';
import { nowViewOf, parcelFactLine } from './detail-now';
import { contentCategoryDisplayOf, foldedRowsOf, goodsLineRowsOf } from './goods-view';
import { majorUnitMoney } from './major-unit-money';
import { chargesInForce, chargeTotalOf, currentRouteOf, exceptionAlertOf, historyItemsOf, type ParcelJourney } from './parcel-journey';
import {
  participationCounts,
  participationLine,
  planActualRowsOf,
  segmentHash,
  unplannedLabels,
} from '../operations/segment-records';
import { PreAcceptanceFinancialControl } from './PreAcceptanceFinancialControl';
import { documentNumberAbsenceNoteOf } from './ref-no';
import { deliveryPlaceReferenceWords, manualDispatchGuideOf, manualDispatchTaskHash, manualDispatchTaskPrefillOf } from './manual-dispatch-link';
import { rejectionReasonsOf } from './rejection-reasons';
import { ParcelNo } from './refs';
import { parcelStopLineOf } from './post-intake-disposition';
import { parcelNoOf } from './ref-no';
import {
  JourneyAlert,
  JourneyHistory,
  JourneyNow,
  JourneyParty,
  JourneyProgress,
  JourneyStops,
  ParcelHeading,
  SectionTitle,
  type HistoryItem,
} from './ShipmentJourney';
import {
  dispatchGapGuides,
  dispatchGapSentence,
  handoverPartyLabel,
  nowStandingOf,
  placeGapsOf,
  placeLinesOf,
  progressSteps,
  shortInstant,
  type HolderFact,
} from './shipment-journey';
import type { CustomsCaseSummary, ShipmentJourneyData } from './use-shipment-journey';
import { useFeeItemNames } from '../settlement/use-fee-item-names';

// 运单详情的正文。从上到下：卡点提示（有才出）、进度、现在与行程、寄收、单据（关务、包裹、费用、异常、记录各一行摘要，
// 点开看细）、技术详情。宽的时候现在与行程在左、寄收与单据在右，放进运单列表的右栏时叠成一栏。同一件事只出现一次。
//
// 寄收只摆快照里客户报了的格，没报的不补。费用那一行的摘要是结算答回来的客户费用与占用，读回之前是空的。
//
// 取消了的件不算在进度、现在与行程里：那几处只数还在走的件，取消的在行程里各说一句、在包裹那一行标出来。各件都取消了就照
// 「不会再有货」办，和没受理就结束的票同一种说法。谁取消的、是不是运营代录、凭的哪份原件在「记录」里。

const releaseWords: Record<string, string> = { FULL: '整票放行', PARTIAL: '部分放行', CONDITIONAL: '附条件放行' };
const directionWords: Record<string, string> = { EXPORT: '出口', IMPORT: '进口' };

export function ShipmentDetailBody({
  view,
  journey,
  perParcel,
  now,
}: {
  view: ShipmentRequestDetail;
  /** 在途事实由外面读一次、与标题区的动作共用，这里不再各读一遍。 */
  journey: ShipmentJourneyData;
  perParcel: readonly ParcelJourney[];
  now: Date;
}) {
  const [hold, setHold] = useState<string | null>(null);
  const onHold = useCallback((phrase: string | null) => setHold(phrase), []);
  const places = usePlaceNames();
  const refdata = useRefdataNames();
  const parties = useNameDirectory().parties;
  const offsites = offsiteNamesOf(useWorkScopeNames());
  const nameOf = (id: string) => handoverPartyLabel(id, places, offsites, parties);

  const accepted = view.state === 'ACCEPTED';
  const live = perParcel.filter((item) => item.cancelledAt === undefined);
  const cancelledCount = perParcel.length - live.length;
  const allCancelled = accepted && perParcel.length > 0 && live.length === 0;
  // 没受理就结束了的票、各件都取消了的票不会再有货、路线与费用：各节说它结束了，不说「受理之后才有」「还没收寄」。
  const ended =
    view.state === 'REJECTED' || view.state === 'WITHDRAWN'
      ? `运单${labelFor(view.state)}`
      : allCancelled
        ? perParcel.length === 1
          ? '包裹已取消'
          : `${perParcel.length} 件都已取消`
        : undefined;
  const pending = nowViewOf(view.state, view.acceptanceTask);
  const parcelIds = view.declaredParcels.map((parcel) => parcel.parcelId);
  const charges = journey.charges ? chargesInForce(journey.charges.rows) : [];
  const chargeTotal = chargeTotalOf(charges);
  const scaleOf = (currency: string) => currencyMinorScale(currency, refdata);
  const chargeSummary = chargeTotal
    ? `客户费用 ${majorUnitMoney(chargeTotal.minor, chargeTotal.currency, scaleOf(chargeTotal.currency))}${chargeTotal.stage ? `（${labelFor(chargeTotal.stage)}）` : ''}`
    : charges.length > 0
      ? `客户费用 ${charges.length} 笔`
      : '';
  const missing = [...new Set(live.flatMap((item) => item.missing))];
  // 派送缺交付条件这类卡住时，给一条照派送单手工建任务的路：只在已受理、还有在走的件时给。
  const manualDispatch =
    accepted && live.length > 0
      ? manualDispatchTaskPrefillOf({
          deliveryPlace: view.deliveryPlace,
          commercialResolution: view.commercialResolution,
          liveParcelIds: live.map((item) => item.parcelId),
          routes: journey.routes?.rows ?? null,
        })
      : undefined;
  const holders = holderFactsOf(live, nameOf);
  const arrivals = live.flatMap((item) => (item.finalArrival ? [item.finalArrival] : [])).sort((left, right) => left.at.localeCompare(right.at));
  const arrival = arrivals[arrivals.length - 1];
  const country = (code: string) => countryLabel(code, refdata);
  const exceptionAlert = journey.exceptions ? exceptionAlertOf(journey.exceptions.cases, journey.exceptions.signals) : undefined;
  const openCases = (journey.exceptions?.cases ?? []).some((item) => !item.closedAt);
  const rejectionReasons = rejectionReasonsOf(view.decision);
  // 收寄后客户要停的各件：去向由货物处置页定，详情顶上说一句，不然退运或拦下的货在这里看起来照常在走。
  const stopLines = view.declaredParcels.flatMap((parcel) => {
    const line = parcelStopLineOf(parcel, shortInstant);
    return line ? [{ parcelId: parcel.parcelId, line }] : [];
  });

  const steps = progressSteps({
    requestState: view.state,
    decidedAt: view.decision?.decidedAt,
    parcelCount: live.length,
    intakeAt: live.flatMap((item) => (item.intakeAt ? [item.intakeAt] : [])),
    releasedAt: live.flatMap((item) => (item.releasedAt ? [item.releasedAt] : [])),
    movingParcels: live.filter((item) => item.handovers.length > 0).length,
    holderName: holders.length === 1 ? holders[0].name : undefined,
    dispatchBlocked: live.filter((item) => item.missing.length > 0).length,
    allCancelled,
    awaitingRelease: (journey.customs?.cases ?? []).some((item) => item.release === undefined),
    reading: journey.tracking === null || journey.facts === null,
    deliveredAt: live.flatMap((item) => (item.deliveredAt ? [item.deliveredAt] : [])),
  });

  return (
    <div className="flex flex-col gap-4 px-4 py-4 type-body">
      {rejectionReasons.length > 0 ? (
        <JourneyAlert
          title="这一票为什么被拒"
          guides={rejectionReasons.map((text, index) => ({ code: `rejection-${index}`, text, onServiceProduct: false }))}
        />
      ) : null}
      {missing.length > 0 ? (
        <JourneyAlert
          title={dispatchGapSentence(missing)}
          guides={[
            ...dispatchGapGuides(missing),
            ...(manualDispatch
              ? [{ code: 'manual-dispatch', text: manualDispatchGuideOf(manualDispatch, view.deliveryPlace), onServiceProduct: false }]
              : []),
          ]}
          serviceProductHref={view.requestedServiceProduct ? refHash('service-product', view.requestedServiceProduct) : undefined}
          action={manualDispatch ? { href: manualDispatchTaskHash(manualDispatch), label: '手工建派送任务' } : undefined}
        />
      ) : pending ? (
        <JourneyAlert title={pending.sentence} guides={[]} resume={pending.resume} />
      ) : null}
      {stopLines.length > 0 ? (
        <JourneyAlert
          title={stopLines.length === 1 && view.declaredParcels.length === 1 ? stopLines[0].line : `${stopLines.length} 件客户要停`}
          guides={
            stopLines.length === 1 && view.declaredParcels.length === 1
              ? []
              : stopLines.map((item) => ({ code: item.parcelId, text: `${parcelNoOf(item.parcelId)}：${item.line}`, onServiceProduct: false }))
          }
          action={{ href: '#/post-intake-disposition', label: '去货物处置' }}
        />
      ) : null}
      {exceptionAlert ? (
        <JourneyAlert
          title={exceptionAlert.title}
          guides={exceptionAlert.reasons.length > 0 ? [{ code: 'signals', text: `信号：${exceptionAlert.reasons.join('、')}`, onServiceProduct: false }] : []}
          action={
            exceptionAlert.target === 'cases'
              ? { href: hashWithQueryValue('#/exception-cases', ADDRESS_KEYWORD_PARAM, exceptionAlert.keyword), label: '去异常案件' }
              : { href: hashWithQueryValue('#/exception-triage', ADDRESS_KEYWORD_PARAM, exceptionAlert.keyword), label: '去异常处理' }
          }
        />
      ) : null}

      <JourneyProgress steps={steps} />

      <div className="grid grid-cols-[repeat(auto-fit,minmax(320px,1fr))] items-start gap-x-6 gap-y-4">
        <div className="flex min-w-0 flex-col gap-4">
          <section>
            <SectionTitle>现在</SectionTitle>
            <JourneyNow
              loading={journey.loading}
              accepted={accepted}
              standing={nowStandingOf({
                loading: journey.loading,
                accepted,
                holders,
                signed: live.flatMap((item) => (item.deliveredAt ? [{ at: item.deliveredAt, ...item.delivery }] : [])),
                parcelCount: live.length,
                unreceived: live.filter((item) => item.intakeAt === undefined && item.handovers.length === 0 && !item.deliveredAt).length,
                cancelled: cancelledCount,
                ended,
              })}
              eta={accepted ? (journey.eta?.rows ?? []) : []}
              etaFailed={journey.eta?.failed ?? false}
              arrival={arrival ? { at: arrival.at, placeName: placeLabel(places, arrival.node) } : undefined}
              now={now}
            />
          </section>
          <section>
            <SectionTitle>行程</SectionTitle>
            <RouteSection journey={journey} perParcel={perParcel} nameOf={nameOf} now={now} accepted={accepted} ended={ended} />
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <section>
            <SectionTitle>寄收</SectionTitle>
            <JourneyParty
              origin={{ lines: placeLinesOf(view.origin, country), gaps: [] }}
              destination={{ lines: placeLinesOf(view.destination, country), gaps: placeGapsOf(view.destination) }}
            />
          </section>
          <section>
            <SectionTitle>单据</SectionTitle>
            <div className="flex flex-col gap-2">
              <Fold name="关务" summary={customsSummaryOf(journey.customs)}>
                <CustomsDetail customs={journey.customs} />
              </Fold>
              <Fold name={objectNouns.parcel} summary={parcelSummaryOf(view)}>
                <div className="flex flex-col gap-3">
                  <Parcels view={view} />
                  <Goods view={view} />
                </div>
              </Fold>
              <Fold name="费用" summary={[chargeSummary, hold ?? ''].filter((part) => part !== '').join(' · ')} open>
                <div className="flex flex-col gap-3">
                  <CustomerCharges charges={journey.charges} inForce={charges} scaleOf={scaleOf} accepted={accepted} ended={ended} />
                  <div>
                    <p className="mb-1 type-caption text-idpxyz-textMuted">受理前估价与占用</p>
                    <PreAcceptanceFinancialControl view={view} onHold={onHold} />
                  </div>
                </div>
              </Fold>
              <Fold name="运输段" summary={segmentSummaryOf(journey.participations, ended)}>
                <SegmentComparison journey={journey} parcels={live} nameOf={nameOf} ended={ended} />
              </Fold>
              <Fold name="异常" summary={exceptionSummaryOf(journey.exceptions)} open={openCases}>
                <ExceptionDetail exceptions={journey.exceptions} />
              </Fold>
              <HistoryFold view={view} journey={journey} nameOf={nameOf} />
            </div>
          </section>
        </div>
      </div>

      <TechnicalDetails rows={technicalRowsOf(view)} />
    </div>
  );
}

/** 各件货此刻在谁手里，同一处的并成一行；只有一件、或各件同在一处时带接手时刻。 */
function holderFactsOf(perParcel: readonly ParcelJourney[], nameOf: (id: string) => string): HolderFact[] {
  const groups = new Map<string, { parcels: number; since: string }>();
  for (const item of perParcel) {
    if (!item.holder) continue;
    const group = groups.get(item.holder.who);
    if (group) {
      group.parcels += 1;
      if (item.holder.at > group.since) group.since = item.holder.at;
    } else {
      groups.set(item.holder.who, { parcels: 1, since: item.holder.at });
    }
  }
  return [...groups.entries()].map(([who, group]) => ({
    name: nameOf(who),
    parcels: group.parcels,
    ...(groups.size === 1 ? { since: group.since } : {}),
  }));
}

function RouteSection({
  journey,
  perParcel,
  nameOf,
  now,
  accepted,
  ended,
}: {
  journey: ShipmentJourneyData;
  perParcel: readonly ParcelJourney[];
  nameOf: (id: string) => string;
  now: Date;
  accepted: boolean;
  ended?: string;
}) {
  if (ended) return <p className="text-idpxyz-textMuted">{ended}，没有行程。</p>;
  const reading = journey.routes === null || journey.facts === null;
  return (
    <div className="flex flex-col gap-3">
      {reading ? <p className="text-idpxyz-textMuted">正在读行程…</p> : null}
      {journey.routes?.failed ? <p className="text-idpxyz-textMuted">路线这次没读到，下面只按交接的先后排。</p> : null}
      {journey.facts?.failed ? <p className="text-idpxyz-textMuted">班次或交接这次没读全。</p> : null}
      {journey.routes?.truncated || journey.facts?.truncated ? <p className="text-idpxyz-textMuted">这一页之外可能还有同一件的记录。</p> : null}
      {reading
        ? null
        : perParcel.map((item) => (
            <div key={item.parcelId}>
              {perParcel.length > 1 ? <ParcelHeading parcelId={item.parcelId} /> : null}
              {item.cancelledAt ? (
                <p className="text-idpxyz-textMuted">这一件已取消（{shortInstant(item.cancelledAt)}），没有行程。</p>
              ) : item.stops.length > 0 ? (
                <>
                  {/* 同一票里各件可以走不同的线路（按产品圈、按成本比），所以逐件说，不在票头说一句。 */}
                  {item.selectedLine ? <p className="text-idpxyz-textMuted">走线路 {versionedCodeText(item.selectedLine)}</p> : null}
                  <JourneyStops stops={item.stops} nameOf={nameOf} now={now} />
                </>
              ) : (
                <p>
                  {item.routeConclusion && item.routeConclusion !== 'ROUTE_FORMED'
                    ? labelFor(item.routeConclusion)
                    : accepted
                      ? '还没有定路线。'
                      : '受理之后才定路线。'}
                </p>
              )}
            </div>
          ))}
    </div>
  );
}

/** 单据里的一行：收起时名称后面就是结论，点开看细。内容一直挂着，收起也照常读数。 */
function Fold({ name, summary, open, children }: { name: string; summary: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="rounded border border-idpxyz-border" open={open}>
      {/* 不排成弹性盒：那会把浏览器自带的展开三角去掉，看不出这一行点得开。 */}
      <summary className="cursor-pointer select-none px-3 py-2 marker:text-idpxyz-textMuted">
        <span className="mr-3 font-medium text-idpxyz-textBright">{name}</span>
        <span className="type-caption text-idpxyz-textMuted">{summary}</span>
      </summary>
      <div className="px-3 pb-3">{children}</div>
    </details>
  );
}

function segmentSummaryOf(participations: ShipmentJourneyData['participations'], ended?: string): string {
  if (ended) return ended;
  if (participations === null) return '正在读…';
  const segments = new Set(participations.rows.filter(participationCounts).map((row) => row.segment));
  if (segments.size === 0) return participations.failed ? '这次没读全' : '还没有运输段';
  return `走过 ${segments.size} 段${participations.failed ? '（这次没读全）' : ''}`;
}

/**
 * 计划段与运输段对照：左边是路线判断里按计划排的各段，右边是货真的进出过的运输段，按参与上声明的计划段引用全等对上；对不上的
 * 运输段各成一行「计划外」。集包运输时段上记的是袋，袋里的各件没有自己的参与，那一件就答没有运输段记录，不去猜它在哪个袋里。
 */
function SegmentComparison({
  journey,
  parcels,
  nameOf,
  ended,
}: {
  journey: ShipmentJourneyData;
  parcels: readonly ParcelJourney[];
  nameOf: (id: string) => string;
  ended?: string;
}) {
  if (ended) return <p className="text-idpxyz-textMuted">{ended}，没有运输段。</p>;
  const participations = journey.participations;
  if (participations === null || journey.routes === null) return <p className="text-idpxyz-textMuted">正在读…</p>;
  return (
    <div className="flex flex-col gap-3">
      {participations.failed ? <p className="text-idpxyz-textMuted">运输段这次没读到，点刷新再读。</p> : null}
      {participations.truncated ? <p className="text-idpxyz-textMuted">这几件的运输段记录超过一页，只对了前 200 条。</p> : null}
      {parcels.map((parcel) => {
        const own = participations.rows.filter((row) => row.object === parcel.parcelId);
        const rows = planActualRowsOf(currentRouteOf(parcel.parcelId, journey.routes?.rows ?? [])?.legs, own);
        return (
          <div key={parcel.parcelId} className="flex flex-col gap-1">
            {parcels.length > 1 ? <ParcelHeading parcelId={parcel.parcelId} /> : null}
            {own.length === 0 ? (
              <p className="text-idpxyz-textMuted">这一件还没有自己的运输段记录。货装在袋里（集运单元）运输时，段上记的是袋，不是袋里的各件。</p>
            ) : null}
            {rows.length > 0 ? (
              <table className="w-full border-collapse text-left type-caption leading-5">
                <thead className="border-b border-idpxyz-border text-idpxyz-breadcrumb">
                  <tr>
                    <th scope="col" className="py-1 pr-3 font-medium">计划段</th>
                    <th scope="col" className="py-1 font-medium">运输段</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.key} className="border-b border-idpxyz-border last:border-0">
                      <td className="py-1 pr-3 align-top">
                        {row.leg ? `${nameOf(row.leg.from)} → ${row.leg.kind === 'DELIVERY' ? '末端派送' : nameOf(row.leg.to)}` : <span className="text-idpxyz-textMuted">{unplannedLabels[row.unplanned ?? 'NO_PLANNED_LEG']}</span>}
                      </td>
                      <td className="py-1 align-top">
                        {row.participations.length === 0 ? (
                          <span className="text-idpxyz-textMuted">还没进段</span>
                        ) : (
                          row.participations.map((record) => (
                            <span key={`${record.segment}/${record.entryBasis}`} className="block">
                              <a className="font-mono text-idpxyz-link hover:underline" href={segmentHash(record.segment)}>
                                {record.segment}
                              </a>{' '}
                              {participationLine(record, shortInstant)}
                            </span>
                          ))
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : own.length > 0 ? null : (
              <p className="text-idpxyz-textMuted">也还没有计划段。</p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function customsLineOf(item: CustomsCaseSummary): string {
  const direction = directionWords[item.direction] ?? item.direction;
  return `${direction} · ${item.release ? (releaseWords[item.release] ?? item.release) : '还没有放行结果'}`;
}

function customsSummaryOf(customs: ShipmentJourneyData['customs']): string {
  if (customs === null) return '正在读…';
  if (customs.cases.length === 0) return customs.failed ? '这次没读全' : '还没有清关案件';
  const more = customs.cases.length > 1 ? `，共 ${customs.cases.length} 张` : '';
  return `${customsLineOf(customs.cases[0])}${more}${customs.failed ? '（没读全）' : ''}`;
}

function CustomsDetail({ customs }: { customs: ShipmentJourneyData['customs'] }) {
  if (customs === null) return null;
  if (customs.cases.length === 0) {
    return <p className="text-idpxyz-textMuted">{customs.failed ? '关务这次没读全。' : '这一票还没有清关案件。'}</p>;
  }
  return (
    <div className="flex flex-col gap-1">
      {customs.cases.map((item) => (
        <p key={item.number}>
          清关单{' '}
          <a
            href={hashWithQueryValue('#/customs-cases', ADDRESS_KEYWORD_PARAM, item.number)}
            className="font-mono text-idpxyz-accent hover:underline focus-visible:underline"
          >
            {item.number}
          </a>
          <span className="ml-2 text-idpxyz-textMuted">{customsLineOf(item)}</span>
        </p>
      ))}
    </div>
  );
}

/**
 * 这一票已经形成的客户费用：预估、暂估、已确认各是哪一步，出没出账。被后一代预估替代的不列。金额是结算金额，按币种目录的
 * 小数位写成主单位。受理时冻结的那一笔不在这里，在下面的受理前估价与占用里。
 */
function CustomerCharges({
  charges,
  inForce,
  scaleOf,
  accepted,
  ended,
}: {
  charges: ShipmentJourneyData['charges'];
  inForce: readonly CustomerChargeRecord[];
  scaleOf: (currency: string) => number | undefined;
  accepted: boolean;
  ended?: string;
}) {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const title = <p className="mb-1 type-caption text-idpxyz-textMuted">客户费用</p>;
  if (charges === null) {
    return (
      <div>
        {title}
        <p className="text-idpxyz-textMuted">正在读…</p>
      </div>
    );
  }
  return (
    <div>
      {title}
      {charges.failed ? <p className="text-idpxyz-textMuted">客户费用这次没读到。</p> : null}
      {!charges.failed && inForce.length === 0 ? (
        <p className="text-idpxyz-textMuted">
          {ended ? `${ended}，不形成费用。` : accepted ? '还没有形成费用；到计费时点才形成。' : '受理之后、到计费时点才形成费用。'}
        </p>
      ) : null}
      {inForce.map((charge) => (
        <p key={charge.charge} className="flex flex-wrap items-baseline gap-x-2">
          <span>{feeItemLabel(charge.feeItem)}</span>
          <span className="tabular-nums">{majorUnitMoney(charge.settlementAmount, charge.settlementCurrency, scaleOf(charge.settlementCurrency))}</span>
          <span className="type-caption text-idpxyz-textMuted">
            {labelFor(charge.stage)}
            {charge.billedOn ? ` · 已出账 ${charge.billedOn}` : ''}
          </span>
          <a
            href={hashWithQueryValue('#/charges-billing', ADDRESS_KEYWORD_PARAM, charge.charge)}
            className="type-caption text-idpxyz-accent hover:underline focus-visible:underline"
          >
            看这一笔
          </a>
        </p>
      ))}
      {charges.truncated ? <p className="type-caption text-idpxyz-textMuted">这一页之外可能还有费用。</p> : null}
    </div>
  );
}

function exceptionSummaryOf(exceptions: ShipmentJourneyData['exceptions']): string {
  if (exceptions === null) return '正在读…';
  const open = exceptions.cases.filter((item) => !item.closedAt).length;
  const parts = [
    ...(open > 0 ? [`${open} 件案件在办`] : []),
    ...(exceptions.cases.length > open ? [`${exceptions.cases.length - open} 件已关闭`] : []),
    ...(exceptions.signals.length > 0 ? [`${exceptions.signals.length} 条信号在发作`] : []),
  ];
  if (parts.length === 0) return exceptions.failed ? '这次没读全' : '没有异常案件';
  return `${parts.join(' · ')}${exceptions.failed ? '（没读全）' : ''}`;
}

function ExceptionDetail({ exceptions }: { exceptions: ShipmentJourneyData['exceptions'] }) {
  if (exceptions === null) return null;
  if (exceptions.cases.length === 0 && exceptions.signals.length === 0) {
    return <p className="text-idpxyz-textMuted">{exceptions.failed ? '异常这次没读全。' : '这一票没有异常案件，也没有在发作的信号。'}</p>;
  }
  return (
    <div className="flex flex-col gap-1">
      {exceptions.cases.map((item) => (
        <p key={item.caseId} className="flex flex-wrap items-baseline gap-x-2">
          <a
            href={hashWithQueryValue('#/exception-cases', ADDRESS_KEYWORD_PARAM, item.documentNumber ?? item.caseId)}
            className="font-mono text-idpxyz-accent hover:underline focus-visible:underline"
          >
            {item.documentNumber ?? item.caseId}
          </a>
          <span>{labelFor(item.phase)}</span>
          <span className="type-caption text-idpxyz-textMuted">
            {item.responsibleTeam} · {shortInstant(item.establishedAt)} 建立
            {item.closedAt ? ` · ${shortInstant(item.closedAt)} 关闭` : ''}
          </span>
        </p>
      ))}
      {exceptions.signals.map((item) => (
        <p key={item.episodeId} className="flex flex-wrap items-baseline gap-x-2">
          <span>信号 {labelFor(item.kind, 'exception-signal')}</span>
          <span className="type-caption text-idpxyz-textMuted">
            {shortInstant(item.startedAt)} 起 · 命中 {item.hits} 次 · {item.triage ? labelFor(item.triage.outcome) : '还没分诊'}
          </span>
          {/* 分诊已经给了去向的信号没有要人去复核的事；只有还没分诊、或停在人工复核的才带过去。 */}
          {item.triage === undefined || item.triage.outcome === 'MANUAL_REVIEW' ? (
            <a
              href={hashWithQueryValue('#/exception-triage', ADDRESS_KEYWORD_PARAM, item.parcel)}
              className="type-caption text-idpxyz-accent hover:underline focus-visible:underline"
            >
              去异常处理
            </a>
          ) : null}
        </p>
      ))}
    </div>
  );
}

function parcelSummaryOf(view: ShipmentRequestDetail): string {
  const cancelled = view.declaredParcels.filter((parcel) => parcel.cancelledAt).length;
  const count = `${view.declaredParcels.length} 件${cancelled > 0 ? `（${cancelled} 件已取消）` : ''}`;
  const goods = view.goods ? `货物 ${goodsLineRowsOf(view.goods).length} 行` : view.goodsStanding === 'UNDETERMINED' ? '货物待复核' : '货物没申报';
  const only = view.declaredParcels.length === 1 ? view.declaredParcels[0] : undefined;
  const size = only
    ? [
        only.declaredWeightValue ? `${only.declaredWeightValue} ${only.declaredWeightUnit ?? ''}`.trim() : '',
        only.dimensions ? `${only.dimensions.length} × ${only.dimensions.width} × ${only.dimensions.height} ${only.dimensions.unit}` : '',
      ].filter((part) => part !== '')
    : [];
  return [count, ...size, goods].join(' · ');
}

function HistoryFold({ view, journey, nameOf }: { view: ShipmentRequestDetail; journey: ShipmentJourneyData; nameOf: (id: string) => string }) {
  // 代录人在留痕里是「发行方#sub」：登了姓名的写姓名，没登的写 sub 那一截。
  const operators = useOperatorNames();
  const items: HistoryItem[] = historyItemsOf(journey.facts?.handovers ?? [], journey.tracking ?? [], nameOf, {
    cancelled: view.declaredParcels.flatMap((parcel) => (parcel.cancelledAt ? [{ parcelId: parcel.parcelId, at: parcel.cancelledAt }] : [])),
    onBehalf: view.onBehalf ?? [],
    operatorOf: (operator) => operatorLabel(operator, operators) ?? operator,
  });
  const failed = (journey.tracking ?? []).some((item) => item.failed) || (journey.facts?.failed ?? false);
  const reading = journey.tracking === null || journey.facts === null;
  return (
    <Fold name="记录" summary={reading ? '正在读…' : `${items.length} 条${failed ? '（没读全）' : ''}`}>
      {items.length > 0 ? <JourneyHistory items={items} /> : <p className="text-idpxyz-textMuted">还没有记录。</p>}
    </Fold>
  );
}

function Parcels({ view }: { view: ShipmentRequestDetail }) {
  const [expanded, setExpanded] = useState(false);
  const { shown, hidden } = foldedRowsOf(view.declaredParcels, expanded);
  return (
    <div className="flex flex-col gap-3">
      {view.platformShipment ? (
        <p>
          {view.platformShipment.platform} <span className="font-mono">{view.platformShipment.shipmentId}</span>
        </p>
      ) : null}
      {shown.map((parcel) => (
        <div key={parcel.parcelId}>
          <p className="flex flex-wrap items-center gap-x-2">
            <ParcelNo parcelId={parcel.parcelId} />
            {parcel.cancelledAt ? <span className="type-caption text-idpxyz-textMuted">已取消 · {shortInstant(parcel.cancelledAt)}</span> : null}
          </p>
          {parcelStopLineOf(parcel, shortInstant) ? <p className="text-idpxyz-text">{parcelStopLineOf(parcel, shortInstant)}</p> : null}
          <p>{parcelFactLine(parcel)}</p>
        </div>
      ))}
      {hidden > 0 && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(true)}>
          展开其余 {hidden} 件
        </Button>
      )}
      {expanded && foldedRowsOf(view.declaredParcels, false).hidden > 0 && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(false)}>
          收起
        </Button>
      )}
    </div>
  );
}

function Goods({ view }: { view: ShipmentRequestDetail }) {
  const title = <p className="type-caption text-idpxyz-textMuted">{objectNouns.goodsDetails}</p>;
  if (view.goodsStanding === 'UNDETERMINED') {
    return (
      <div>
        {title}
        <p>待复核</p>
      </div>
    );
  }
  if (!view.goods) {
    return (
      <div>
        {title}
        <p className="text-idpxyz-textMuted">{view.goodsStanding === 'ON_ADOPTED_VERSION' ? '已清空' : '没申报'}</p>
      </div>
    );
  }
  const category = contentCategoryDisplayOf(view.goods);
  return (
    <div>
      {title}
      {category.text ? <p>{category.text}</p> : null}
      {goodsLineRowsOf(view.goods).map((row) => (
        <p key={row.line}>
          {row.description} · {row.quantity}
          {row.lineValue !== '—' ? ` · ${row.lineValue} ${row.currency}` : ''}
        </p>
      ))}
    </div>
  );
}

function technicalRowsOf(view: ShipmentRequestDetail): TechnicalRow[] {
  const absenceNote = documentNumberAbsenceNoteOf(view);
  return [
    ...(absenceNote ? [{ label: documentTypeWords.SHIPMENT.numberName, value: absenceNote }] : []),
    { label: '委托标识', value: view.shipmentRequestId },
    { label: '客户账户编码', value: view.customerAccountId },
    { label: '提交批次', value: view.batchId },
    { label: '提交主体', value: view.source },
    { label: '来源请求键', value: view.sourceRequestKey },
    { label: '当前提交版本', value: view.submissionVersionId },
    { label: '提交时间', value: formatInstant(view.submittedAt) },
    { label: '客户系统发出时间', value: formatInstant(view.occurredAt) },
    { label: '系统接收时间', value: formatInstant(view.receivedAt) },
    { label: '最近处理原因码', value: view.acceptanceTask.lastAttemptReason ?? '' },
    { label: '结算未形成原因码', value: view.acceptanceTask.lastAttemptSettlementReason ?? '' },
    { label: '最近处理续办方', value: view.acceptanceTask.lastAttemptResumePath ?? '' },
    { label: '续办引用', value: view.acceptanceTask.lastAttemptContinuation ?? '' },
    { label: '决定标识', value: view.decision?.decisionId ?? '' },
    { label: '决定时间', value: view.decision ? formatInstant(view.decision.decidedAt) : '' },
    ...(view.priorVersionCount > 0 ? [{ label: '修改过几次', value: String(view.priorVersionCount) }] : []),
    { label: '商业解析回指', value: view.commercialResolution ?? '' },
    { label: '商业范围', value: view.commercialScope ?? '' },
    {
      label: '收件地点引用',
      value: view.deliveryPlace
        ? `${deliveryPlaceReferenceWords(view.deliveryPlace) ?? '收件地点'}：${view.deliveryPlace}`
        : '',
    },
  ];
}
