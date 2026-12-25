import { useEffect, useRef, useState } from 'react';
import { listCustomsCases, listExternalResults, listSubmissionVersions } from '../customs/api';
import { listInitialRoutes, type InitialRouteRecord } from '../network/api';
import { labelFor } from '../../vocabulary/status';
import {
  listNodeOperationsRecords,
  listTransportFulfillmentRecords,
  nodeOperationsConditions,
  transportFulfillmentConditions,
  type DeliveryDispatchPendingRecord,
  type EffectiveDeliveryRecord,
  type TransportHandoverRecord,
  type TransportPreparationRecord,
} from '../operations/records-api';
import { listSegmentRecords, segmentConditions, type FulfillmentParticipationRecord } from '../operations/segment-records';
import { listSettlementCharges, registryConditions, type CustomerChargeRecord } from '../settlement/api';
import { findCurrentProjection, type ProjectionEntryRecord } from '../visibility/api';
import {
  exceptionTriageConditions,
  listExceptionCaseRecords,
  listExceptionTriageRecords,
  type ExceptionCaseRecord,
  type SignalEpisodeRecord,
} from '../visibility/case-api';
import { listETAPredictions, type ETAPredictionRecord } from '../visibility/eta-predictions';
import { currentEffectiveEntries } from '../visibility/tracking-list';
import type { ShipmentRequestDetail } from './api';
import { parcelIdBatches } from './parcel-numbers';
import { objectRows, shipmentRouteRows } from './shipment-journey';

// 运单详情要的在途事实，一处读齐。路线、交接、运输准备、派送待形成、有效交付、清关、预计到达都按检索词取一页，再按这一票的
// 标识逐字留下——检索是包含匹配，不能把命中的行原样当这一票。物流动态按包裹取当前投影。各读各的：一口没读到只影响它那一节。

export interface CustomsCaseSummary {
  /** 清关单的单据号；没有号时是案件标识。 */
  number: string;
  /** 方向原词：EXPORT / IMPORT。 */
  direction: string;
  /** 放行种类原词：FULL / PARTIAL / CONDITIONAL；还没有放行结果即缺席。 */
  release?: string;
}

export interface ParcelIntake {
  parcelId: string;
  node: string;
  receivedAt: string;
}

export interface ShipmentJourneyData {
  /** 还有哪一口没答回来。 */
  loading: boolean;
  routes: { rows: InitialRouteRecord[]; failed: boolean; truncated: boolean } | null;
  /** 每件当前投影里的当前有效条目；投影没形成的件条目为空。 */
  tracking: { parcelId: string; entries: ProjectionEntryRecord[]; failed: boolean }[] | null;
  /**
   * 各件在哪个网点收寄的。物流动态只说收寄了、不说在哪，网点在收寄登记上：按物流动态里那一条收寄事实的来源标识去取。
   * 场外揽收不在这里——那一件一揽收就有交接，货在谁手里由交接说。
   */
  intakes: { rows: ParcelIntake[]; failed: boolean } | null;
  facts: {
    handovers: TransportHandoverRecord[];
    preparations: TransportPreparationRecord[];
    pendings: DeliveryDispatchPendingRecord[];
    deliveries: EffectiveDeliveryRecord[];
    failed: boolean;
    truncated: boolean;
  } | null;
  customs: { cases: CustomsCaseSummary[]; failed: boolean } | null;
  eta: { rows: ETAPredictionRecord[]; failed: boolean } | null;
  /** 这几件的客户费用，按包裹这一筛选维逐字取：预估费用确认之前没有来源事实，检索词找不到它是哪一件的。 */
  charges: { rows: CustomerChargeRecord[]; failed: boolean; truncated: boolean } | null;
  /** 这几件所在的异常案件，与还在发作的信号。 */
  exceptions: { cases: ExceptionCaseRecord[]; signals: SignalEpisodeRecord[]; failed: boolean } | null;
  /** 这几件进过哪些运输段（履约参与的各版），按对象这一筛选维逐字取，给计划段与运输段对照用。 */
  participations: { rows: FulfillmentParticipationRecord[]; failed: boolean; truncated: boolean } | null;
}

/** `round` 变一次就重读一遍；同一票重读时先前那几节还摆着，换了一票才清空。 */
export function useShipmentJourney(view: ShipmentRequestDetail, round = 0): ShipmentJourneyData {
  const parcelIds = view.declaredParcels.map((parcel) => parcel.parcelId);
  const [routes, setRoutes] = useState<ShipmentJourneyData['routes']>(null);
  const [tracking, setTracking] = useState<ShipmentJourneyData['tracking']>(null);
  const [intakes, setIntakes] = useState<ShipmentJourneyData['intakes']>(null);
  const [facts, setFacts] = useState<ShipmentJourneyData['facts']>(null);
  const [customs, setCustoms] = useState<ShipmentJourneyData['customs']>(null);
  const [eta, setEta] = useState<ShipmentJourneyData['eta']>(null);
  const [charges, setCharges] = useState<ShipmentJourneyData['charges']>(null);
  const [exceptions, setExceptions] = useState<ShipmentJourneyData['exceptions']>(null);
  const [participations, setParticipations] = useState<ShipmentJourneyData['participations']>(null);

  const shown = useRef('');
  useEffect(() => {
    let cancelled = false;
    const settle = <Value,>(set: (value: Value) => void) => (value: Value) => {
      if (!cancelled) set(value);
    };
    if (shown.current !== view.shipmentRequestId) {
      shown.current = view.shipmentRequestId;
      setRoutes(null);
      setTracking(null);
      setIntakes(null);
      setFacts(null);
      setCustoms(null);
      setEta(null);
      setCharges(null);
      setExceptions(null);
      setParticipations(null);
    }
    void listSegmentRecords(segmentConditions('fulfillment-participation', { filters: { object: parcelIds }, pageSize: 200 }))
      .then((answer) =>
        answer.kind === 'outcome'
          ? { rows: answer.body.participations, failed: false, truncated: answer.body.page.next !== null }
          : { rows: [], failed: true, truncated: false },
      )
      .then(settle(setParticipations));
    void listSettlementCharges(registryConditions('customer-charge', { filters: { parcel: parcelIds }, pageSize: 50 }))
      .then((answer) =>
        answer.kind === 'outcome'
          ? { rows: answer.body.charges, failed: false, truncated: answer.body.page.next !== null }
          : { rows: [], failed: true, truncated: false },
      )
      .then(settle(setCharges));
    void shipmentExceptions(parcelIds)
      .then(settle(setExceptions));
    void listInitialRoutes({ q: view.shipmentRequestId, pageSize: 50 })
      .then((answer) =>
        answer.kind === 'outcome'
          ? { rows: shipmentRouteRows(answer.body.judgments, view.shipmentRequestId), failed: false, truncated: answer.body.page.next !== null }
          : { rows: [], failed: true, truncated: false },
      )
      .then(settle(setRoutes));
    const tracked = Promise.all(parcelIds.map(parcelTracking));
    void tracked.then(settle(setTracking));
    void tracked
      .then((items) => Promise.all(items.map(parcelIntakes)))
      .then((rows) => ({ rows: rows.flatMap((row) => row.rows), failed: rows.some((row) => row.failed) }))
      .then(settle(setIntakes));
    void Promise.all(parcelIds.map(parcelFacts))
      .then((rows) => ({
        handovers: rows.flatMap((row) => row.handovers),
        preparations: rows.flatMap((row) => row.preparations),
        pendings: rows.flatMap((row) => row.pendings),
        deliveries: rows.flatMap((row) => row.deliveries),
        failed: rows.some((row) => row.failed),
        truncated: rows.some((row) => row.truncated),
      }))
      .then(settle(setFacts));
    void customsOf(parcelIds).then(settle(setCustoms));
    void Promise.all(parcelIds.map((parcelId) => listETAPredictions({ q: parcelId, pageSize: 50 }).then((answer) => ({ parcelId, answer }))))
      .then((answers) => ({
        rows: answers.flatMap(({ parcelId, answer }) =>
          answer.kind === 'outcome' ? answer.body.predictions.filter((record) => record.parcel === parcelId) : [],
        ),
        failed: answers.some(({ answer }) => answer.kind !== 'outcome'),
      }))
      .then(settle(setEta));
    return () => {
      cancelled = true;
    };
  }, [view.shipmentRequestId, parcelIds.join('\n'), round]);

  return {
    loading: routes === null || tracking === null || facts === null || customs === null || eta === null,
    routes,
    tracking,
    intakes,
    facts,
    customs,
    eta,
    charges,
    exceptions,
    participations,
  };
}

/** 几件一起问：同在一件案件上的只答一次。结束了的发作期是历史，不是此刻要看的信号，不取。 */
async function shipmentExceptions(parcelIds: readonly string[]) {
  const answers = await Promise.all(
    parcelIdBatches(parcelIds).map((parcel) =>
      Promise.all([
        listExceptionCaseRecords({ filters: { parcel }, pageSize: 200 }),
        listExceptionTriageRecords(exceptionTriageConditions('signal-episode', { filters: { parcel, ongoing: ['true'] }, pageSize: 200 })),
      ]),
    ),
  );
  const cases = answers.flatMap(([found]) => (found.kind === 'outcome' ? found.body.cases : []));
  return {
    cases: [...new Map(cases.map((item) => [item.caseId, item])).values()],
    signals: answers.flatMap(([, found]) => (found.kind === 'outcome' ? found.body.episodes : [])),
    failed: answers.some((each) => each.some((found) => found.kind !== 'outcome')),
  };
}

async function parcelTracking(parcelId: string): Promise<{ parcelId: string; entries: ProjectionEntryRecord[]; failed: boolean }> {
  const answer = await findCurrentProjection(parcelId);
  if (answer.kind !== 'outcome') return { parcelId, entries: [], failed: true };
  const projection = answer.body.outcome === 'CURRENT_PROJECTION' ? answer.body.projection : undefined;
  return { parcelId, entries: projection ? currentEffectiveEntries(projection.entries) : [], failed: false };
}

/** 这一件的网点收寄各在哪个网点。收寄登记按来源标识检索，再逐字对上那一条、且确实形成了收寄的才算。 */
async function parcelIntakes(item: { parcelId: string; entries: ProjectionEntryRecord[] }): Promise<{ rows: ParcelIntake[]; failed: boolean }> {
  const sources = item.entries.filter((entry) => entry.source === 'NODE_OPERATIONS' && labelFor(entry.kind) === '已收寄').map((entry) => entry.fact);
  const answers = await Promise.all(
    [...new Set(sources)].map((sourceId) =>
      listNodeOperationsRecords(nodeOperationsConditions('reception', { q: sourceId, pageSize: 20 })).then((answer) => ({ sourceId, answer })),
    ),
  );
  return {
    rows: answers.flatMap(({ sourceId, answer }) =>
      answer.kind === 'outcome'
        ? answer.body.receptions
            .filter((row) => row.sourceId === sourceId && row.kind === 'INTAKE_FORMED')
            .map((row) => ({ parcelId: item.parcelId, node: row.node, receivedAt: row.receivedAt }))
        : [],
    ),
    failed: answers.some(({ answer }) => answer.kind !== 'outcome'),
  };
}

async function parcelFacts(parcelId: string) {
  const read = <Registry extends 'transport-handover' | 'transport-preparation' | 'delivery-dispatch-pending' | 'effective-delivery'>(
    registry: Registry,
  ) => listTransportFulfillmentRecords(transportFulfillmentConditions(registry, { q: parcelId, pageSize: 50 }));
  const [handovers, preparations, pendings, deliveries] = await Promise.all([
    read('transport-handover'),
    read('transport-preparation'),
    read('delivery-dispatch-pending'),
    read('effective-delivery'),
  ]);
  const answers = [handovers, preparations, pendings, deliveries];
  return {
    handovers: handovers.kind === 'outcome' ? objectRows(handovers.body.handovers, parcelId) : [],
    preparations: preparations.kind === 'outcome' ? objectRows(preparations.body.preparations, parcelId) : [],
    pendings: pendings.kind === 'outcome' ? objectRows(pendings.body.pendings, parcelId) : [],
    deliveries: deliveries.kind === 'outcome' ? objectRows(deliveries.body.deliveries, parcelId) : [],
    failed: answers.some((answer) => answer.kind !== 'outcome'),
    truncated: answers.some((answer) => answer.kind === 'outcome' && answer.body.page.next !== null),
  };
}

/**
 * 这几件的清关单与放行。案件与提交版本都按包裹检索、再按成员逐字留下；放行结果按当前提交版本这个选择器取，不翻整本外部结果册。
 * 同一张清关单管着几件时只出一行。
 */
async function customsOf(parcelIds: readonly string[]): Promise<{ cases: CustomsCaseSummary[]; failed: boolean }> {
  const byNumber = new Map<string, CustomsCaseSummary>();
  let failed = false;
  for (const parcelId of parcelIds) {
    const [cases, submissions] = await Promise.all([
      listCustomsCases({ q: parcelId, pageSize: 20 }),
      listSubmissionVersions({ q: parcelId, pageSize: 20 }),
    ]);
    if (cases.kind !== 'outcome' || submissions.kind !== 'outcome') {
      failed = true;
      continue;
    }
    const matched = cases.body.cases.filter((item) => item.parcels.some((parcel) => parcel.parcel === parcelId));
    if (matched.length === 0) continue;
    const members = submissions.body.submissions.filter((item) => item.members.includes(parcelId));
    const version = members.find((item) => item.isCurrent) ?? members[0];
    let release: string | undefined;
    if (version) {
      const results = await listExternalResults({ selectors: { version: version.version }, pageSize: 20 });
      if (results.kind !== 'outcome') failed = true;
      else release = results.body.results.find((item) => item.release)?.release?.kind;
    }
    for (const item of matched) {
      const number = item.documentNumber ?? item.case;
      if (!byNumber.has(number)) byNumber.set(number, { number, direction: item.direction, ...(release ? { release } : {}) });
    }
  }
  return { cases: [...byNumber.values()], failed };
}
