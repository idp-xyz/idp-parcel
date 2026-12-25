import { labelFor } from '../../vocabulary/status';
import type { InitialRouteRecord } from '../network/api';
import type { TransportHandoverRecord } from '../operations/records-api';
import type { CustomerChargeRecord } from '../settlement/api';
import type { ProjectionEntryRecord } from '../visibility/api';
import { sourceContextLabels } from '../visibility/presentation';
import type { OnBehalfRecordView } from './api';
import { parcelNoOf } from './ref-no';
import { currentHolder, handoverSentence, journeyStops, latestHandovers, plannedFinalArrival, type JourneyStop } from './shipment-journey';
import type { ShipmentJourneyData } from './use-shipment-journey';

// 把读回来的各册按一件货收拢，给运单详情的进度、现在、行程与标题区的动作用。每一格只取这一件自己的记录。
// 只引类型与纯函数，不引 React，node:test 直接跑。

/** 物流动态里算「放行」的三个词；词取用语词典，事实类型换了名字、词没换就还认得。 */
const releasedLabels = new Set(['已放行', '部分放行', '附条件放行']);

export interface ParcelDelivery {
  /** 签收人、凭证与签收方式照登记的原样；物流动态里只有「已签收」而有效交付没读到时三格都缺席。 */
  recipient?: string;
  proof?: string;
  method?: string;
}

export interface ParcelJourney {
  parcelId: string;
  handovers: ReturnType<typeof latestHandovers>;
  /** 货此刻在谁手里；签收之后不在任何一方手里，是 null。 */
  holder: { who: string; at: string } | null;
  /** 派送没形成时缺的各项；没卡住就是空。 */
  missing: string[];
  intakeAt?: string;
  releasedAt?: string;
  deliveredAt?: string;
  /** 签收之后才有。 */
  delivery?: ParcelDelivery;
  /** 计划几时到最后一个网点；签收之后不再给。 */
  finalArrival?: { at: string; node: string };
  /** 路线判断的结论原词；没读到路线判断即缺席。 */
  routeConclusion?: string;
  /** 行程照着走的那份路线选中的线路版本（「线路编码@版本」）；没定出路线、已取消的件没有。 */
  selectedLine?: string;
  /** 这一件已取消时的取消时刻。取消了的件不在谁手里、没有要去的地方、也不欠派送的条件：那几格都是空的。 */
  cancelledAt?: string;
  stops: JourneyStop[];
}

/** 一件货此刻按哪份路线判断走：同一件可以有几份（改路），取成了计划里记得最晚的那一份；都没成计划就取最后一份。 */
export function currentRouteOf(parcelId: string, rows: readonly InitialRouteRecord[]): InitialRouteRecord | undefined {
  const routes = rows.filter((row) => row.declaredParcelId === parcelId);
  const formed = routes.filter((row) => row.conclusion === 'ROUTE_FORMED').sort((left, right) => left.recordedAt.localeCompare(right.recordedAt));
  return formed[formed.length - 1] ?? routes[routes.length - 1];
}

export function parcelJourneyOf(parcelId: string, journey: ShipmentJourneyData, now: Date, cancelledAt?: string): ParcelJourney {
  const facts = journey.facts;
  const handovers = latestHandovers((facts?.handovers ?? []).filter((row) => row.object === parcelId));
  const preparations = (facts?.preparations ?? []).filter((row) => row.object === parcelId);
  const missing = [...new Set((facts?.pendings ?? []).filter((row) => row.object === parcelId).flatMap((row) => row.missing))];
  const entries = journey.tracking?.find((item) => item.parcelId === parcelId)?.entries ?? [];
  const occurred = (matches: (label: string) => boolean) =>
    entries
      .filter((entry) => matches(labelFor(entry.kind)))
      .map((entry) => entry.occurredAt)
      .sort();
  // 撤销了的签收不算数：货没有交到，行程照旧停在签收之前。
  const deliveries = (facts?.deliveries ?? []).filter((row) => row.object === parcelId && row.revocation === undefined);
  const delivered = [...deliveries.map((row) => row.occurredAt), ...occurred((label) => label === '已签收')].sort();
  // 凭证更正出新版：在用的是没被别的版更正掉的那一版，记得最晚的优先。
  const corrected = new Set(deliveries.flatMap((row) => (row.correctsVersion ? [row.correctsVersion] : [])));
  const inForce = deliveries.filter((row) => !corrected.has(row.version)).sort((left, right) => left.recordedAt.localeCompare(right.recordedAt));
  const proofRow = inForce[inForce.length - 1];
  const route = currentRouteOf(parcelId, journey.routes?.rows ?? []);
  const releases = occurred((label) => releasedLabels.has(label));
  const deliveredAt = delivered[0];
  const delivery: ParcelDelivery | undefined =
    deliveredAt === undefined ? undefined : proofRow ? { recipient: proofRow.recipient, proof: proofRow.proof, method: proofRow.method } : {};
  const intakeAt = occurred((label) => label === '已收寄')[0];
  // 同一件可以收寄不止一次（退回再送）：货在哪看最近的那一次。
  const received = (journey.intakes?.rows ?? []).filter((row) => row.parcelId === parcelId).sort((left, right) => left.receivedAt.localeCompare(right.receivedAt));
  const lastIntake = received[received.length - 1];
  const intake = lastIntake ? { node: lastIntake.node, at: lastIntake.receivedAt } : undefined;
  // 交接比收寄晚才算数：收寄之后还没有交接，货就在收寄的网点。
  const handedOver = currentHolder(handovers);
  const holder =
    handedOver && (!intake || Date.parse(handedOver.at) >= Date.parse(intake.at)) ? handedOver : intake ? { who: intake.node, at: intake.at } : handedOver;
  // 取消了的件：排过的路线还在册上，但它不走了——不画行程、不算在哪、不报预计到达，也不催派送还缺什么。
  if (cancelledAt !== undefined) {
    return { parcelId, handovers, holder: null, missing: [], intakeAt, routeConclusion: route?.conclusion, cancelledAt, stops: [] };
  }
  return {
    parcelId,
    handovers,
    holder: deliveredAt === undefined ? holder : null,
    missing,
    intakeAt,
    releasedAt: releases[releases.length - 1],
    deliveredAt,
    ...(delivery ? { delivery } : {}),
    finalArrival: deliveredAt === undefined ? plannedFinalArrival(route?.legs, preparations) : undefined,
    routeConclusion: route?.conclusion,
    ...(route?.selectedLine ? { selectedLine: route.selectedLine } : {}),
    stops: journeyStops(
      {
        legs: route?.legs,
        preparations,
        handovers,
        dispatchMissing: missing,
        received: intakeAt !== undefined,
        intake,
        deliveredAt,
        deliveredDetail: deliveryDetailOf(delivery),
      },
      now,
    ),
  };
}

/** 签收人与凭证写成一句，放在收件人那一站；两格都没有就缺席。 */
export function deliveryDetailOf(delivery: ParcelDelivery | undefined): string | undefined {
  const parts = [...(delivery?.recipient ? [`签收人 ${delivery.recipient}`] : []), ...(delivery?.proof ? [`凭证 ${delivery.proof}`] : [])];
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

export interface HistoryEntry {
  key: string;
  at: string;
  text: string;
}

/**
 * 「记录」那一栏：各件的交接与物流动态按发生时刻排成一列。交接在两本册里各有一条——运输的交接登记说得出谁交给谁，物流动态
 * 里那一条只说「已交接」——所以物流动态里对得上交接登记的那几条不再列，免得同一次交接出现两遍。同一时刻的几条按系统记下的
 * 先后排：交出在前、接手在后，不会倒过来。
 */
export function historyItemsOf(
  handovers: readonly TransportHandoverRecord[],
  tracking: readonly { parcelId: string; entries: readonly ProjectionEntryRecord[] }[],
  nameOf: (id: string) => string,
  standing: ShipmentStandingRecords = noStandingRecords,
): HistoryEntry[] {
  // 同一交接范围可以管几件，各件各有自己的当前版：先按件分开再取。
  const objects = [...new Set(handovers.map((row) => row.object))];
  const current = objects.flatMap((object) => latestHandovers(handovers.filter((row) => row.object === object)));
  const registered = new Set(current.map((row) => `transport-handover/${row.object}/${row.scope}`));
  // 不止一件时每条后面带上是哪一件，取包裹号的末四位——整号在行程那一节每件的开头。
  const several =
    new Set([
      ...objects,
      ...tracking.map((item) => item.parcelId),
      ...standing.cancelled.map((item) => item.parcelId),
      ...standing.onBehalf.flatMap((item) => (item.parcelId ? [item.parcelId] : [])),
    ]).size > 1;
  const which = (parcelId: string) => (several ? `（包裹尾号 ${parcelNoOf(parcelId).slice(-4)}）` : '');
  const items = [
    ...current.map((row) => ({
      key: `handover:${row.object}:${row.scope}:${row.version}`,
      at: row.judgedAt,
      seen: row.recordedAt,
      text: `${handoverSentence(nameOf(row.releasedBy), nameOf(row.receivedBy), row.verdict)}${which(row.object)}`,
    })),
    ...tracking.flatMap((item) =>
      item.entries
        .filter((entry) => !(entry.source === 'TRANSPORT_FULFILLMENT' && registered.has(entry.fact)))
        .map((entry) => ({
          key: `tracking:${item.parcelId}:${entry.source}:${entry.fact}:${entry.factVersion}`,
          at: entry.occurredAt,
          seen: entry.receivedAt,
          text: `${sourceContextLabels[entry.source] ?? entry.source} ${labelFor(entry.kind)}${which(item.parcelId)}`,
        })),
    ),
    ...standingItemsOf(standing, which),
  ];
  // 时刻的精度各册不一（有的到秒、有的到微秒），按字面比会把同一秒里带小数的排到后面：先比到毫秒，再比系统记下的先后。
  return items
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at) || left.seen.localeCompare(right.seen))
    .map(({ key, at, text }) => ({ key, at, text }));
}

/**
 * 委托自己册上的两样，进「记录」那一栏：取消了哪几件、几时取消的；哪几次是运营代录的、谁录的、凭的哪份原件。
 * operatorOf 把操作者标识写成人认得的名字。
 */
export interface ShipmentStandingRecords {
  cancelled: readonly { parcelId: string; at: string }[];
  onBehalf: readonly OnBehalfRecordView[];
  operatorOf: (operator: string) => string;
}

const noStandingRecords: ShipmentStandingRecords = { cancelled: [], onBehalf: [], operatorOf: (operator) => operator };

/**
 * 取消与代录写成记录。一件的取消只写一条：是代录的就在同一条里说谁录的、凭什么，不另起一条。代录的取消没成（转了待处置、
 * 被拒、或后来被认定不成立）时那一件不算已取消，留痕照实写成「代录取消申请」。
 */
function standingItemsOf(standing: ShipmentStandingRecords, which: (parcelId: string) => string) {
  const by = (record: OnBehalfRecordView) => `${standing.operatorOf(record.recordedBy)} 代录，凭原件 ${record.original}`;
  const cancelledParcels = new Set(standing.cancelled.map((item) => item.parcelId));
  const cancellationBy = (parcelId: string) => standing.onBehalf.find((record) => record.kind === 'PARCEL_CANCELLATION' && record.parcelId === parcelId);
  const actions: Record<string, string> = {
    SUBMISSION: '运单提交',
    SUPPLEMENT: '资料补充',
    WITHDRAWAL: '运单撤回',
    PARCEL_CANCELLATION: '取消申请',
  };
  return [
    ...standing.cancelled.map((item) => {
      const record = cancellationBy(item.parcelId);
      return {
        key: `cancelled:${item.parcelId}`,
        at: item.at,
        seen: item.at,
        text: `包裹已取消${record ? `，${by(record)}` : ''}${which(item.parcelId)}`,
      };
    }),
    ...standing.onBehalf
      .filter((record) => !(record.kind === 'PARCEL_CANCELLATION' && record.parcelId !== undefined && cancelledParcels.has(record.parcelId)))
      .map((record) => ({
        key: `on-behalf:${record.kind}:${record.parcelId ?? ''}:${record.recordedAt}`,
        at: record.recordedAt,
        seen: record.recordedAt,
        text: `${actions[record.kind] ?? record.kind}，${by(record)}${record.parcelId ? which(record.parcelId) : ''}`,
      })),
  ];
}

export interface ExceptionAlert {
  title: string;
  /** 还在发作的信号各是什么，去重之后的界面词。 */
  reasons: string[];
  /** 去异常页看哪一面：案件，还是还没归到案件的信号。 */
  target: 'cases' | 'signals';
  /** 带过去的检索词；几件案件对不上同一个词就是空串。 */
  keyword: string;
}

/** 还没归到案件、要人看过再定的信号。 */
export const awaitsReview = ({ step }: { step?: string }) => step === 'REVIEW' || step === 'ATTACH';

/**
 * 这一票的异常里此刻要人办的：没关闭的案件，或没有案件而信号还等人复核、等人并案。都没有就不出提示。
 * 自动立了案的信号不单算一件事——它的事就是那份案件。
 */
export function exceptionAlertOf(
  cases: readonly { caseId: string; documentNumber?: string; rootParcel: string; phase: string; closedAt?: string }[],
  signals: readonly { kind: string; parcel?: string; step?: string }[],
): ExceptionAlert | undefined {
  const reasons = [...new Set(signals.map((item) => labelFor(item.kind, 'exception-signal')))];
  const open = cases.filter((item) => !item.closedAt);
  if (open.length > 0) {
    const awaiting = open.filter((item) => item.phase === 'AWAITING_RESPONSE').length;
    const parcels = new Set(open.map((item) => item.rootParcel));
    return {
      title:
        awaiting === open.length
          ? `${open.length} 件异常案件待接单`
          : awaiting > 0
            ? `${open.length} 件异常案件在办，其中 ${awaiting} 件待接单`
            : `${open.length} 件异常案件在办`,
      reasons,
      target: 'cases',
      keyword: open.length === 1 ? (open[0].documentNumber ?? open[0].caseId) : parcels.size === 1 ? open[0].rootParcel : '',
    };
  }
  const waiting = signals.filter(awaitsReview);
  if (waiting.length === 0) return undefined;
  // 都是同一件包裹的信号就带着包裹号过去，异常页直接筛出它们。
  const waitingParcels = new Set(waiting.map((item) => item.parcel ?? ''));
  return {
    title: `${waiting.length} 条异常要复核`,
    reasons: [...new Set(waiting.map((item) => labelFor(item.kind, 'exception-signal')))],
    target: 'signals',
    keyword: waitingParcels.size === 1 ? [...waitingParcels][0] : '',
  };
}

/** 在用的客户费用：被后一代预估替代的那几笔不算。 */
export function chargesInForce(rows: readonly CustomerChargeRecord[]): CustomerChargeRecord[] {
  return rows.filter((row) => !row.superseded);
}

/**
 * 几笔费用的结算金额合计（最小币单位的整数串）。币种不止一种、或哪一笔不是整数串，就不合计——合出来的数没有意义。
 * 阶段各笔相同才给，不同就缺席。
 */
export function chargeTotalOf(rows: readonly CustomerChargeRecord[]): { minor: string; currency: string; stage?: string } | undefined {
  if (rows.length === 0) return undefined;
  const currency = rows[0].settlementCurrency;
  if (rows.some((row) => row.settlementCurrency !== currency || !/^-?\d+$/.test(row.settlementAmount))) return undefined;
  const minor = rows.reduce((sum, row) => sum + BigInt(row.settlementAmount), BigInt(0)).toString();
  const stage = rows.every((row) => row.stage === rows[0].stage) ? rows[0].stage : undefined;
  return { minor, currency, ...(stage ? { stage } : {}) };
}
