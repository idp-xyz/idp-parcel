import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions, CataloguePage } from '../catalogue-query';
import { everyPage } from '../customs/every-page';
import type { QueueReading } from '../my-work/work-queues';
import {
  findAcceptanceReviewCase,
  findPostIntakeDispositionChain,
  findPostIntakeManualItemsOfParcel,
  listAuthorizedDispositionQueue,
  listCancellationOrderConflicts,
  listControlReleaseRefusals,
  listPostIntakeDispositionRequests,
  listPostIntakeManualItems,
  type PostIntakeDispositionChainResponseBody,
  type PostIntakeManualItemRow,
  type ShipmentRequestDetail,
} from './api';
import { readShipmentQueue } from './shipment-queues';
import { shipmentTasks, type ShipmentTask } from './shipment-address';
import { type Duty } from './shipment-tasks';
import { listStalledAcceptances } from './stalled-acceptance';
import { findStalledObjectsOf } from './stalled-goods-api';

/** 一件货定去向的前后：历次怎么定的、登没登办完，和各项登了什么结果。 */
export interface DispositionStory extends PostIntakeDispositionChainResponseBody {
  results: PostIntakeManualItemRow[];
}

export interface ShipmentDuties {
  duties: Duty[];
  /** 定过去向的各件：历次怎么定的、登过办完没有。 */
  chains: DispositionStory[];
  /** 没读到的几样，名字列出来：没读到不等于没有。 */
  unread: string[];
}

/** 历次怎么定的要逐件问，一票里先问这么多；其余的只摆现在定的是什么，点开表单再读。 */
const chainsAsked = 20;

/** 这一票此刻有哪些事要办：只问它这个状态下用得着的那几口。 */
export async function readShipmentDuties(view: ShipmentRequestDetail): Promise<ShipmentDuties> {
  const id = view.shipmentRequestId;
  const duties: Duty[] = [];
  const chains: DispositionStory[] = [];
  const unread: string[] = [];
  /** 读一口，挑出属于这一票的；没读到记下名字。 */
  const pull = async <Body>(what: string, asked: Promise<ApiResult<Body>>, pick: (body: Body) => Duty[]): Promise<Duty[]> => {
    const answer = await asked;
    if (answer.kind === 'outcome') return pick(answer.body);
    if (!unread.includes(what)) unread.push(what);
    return [];
  };
  /** 这一票名下的都读回来：几百件的一票，一页装不下。 */
  const whole = <Body extends { page: CataloguePage }, Row>(what: string, list: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<Body>>, rowsOf: (body: Body) => readonly Row[], keep: (row: Row) => boolean, asDuty: (row: Row) => Duty) =>
    pull(what, everyPage((after) => list({ q: id, pageSize: 200 }, after), (body) => rowsOf(body).filter(keep)), (rows) => rows.map(asDuty));
  const ofRequest = (row: { shipmentRequestId?: string }) => row.shipmentRequestId === id;
  const task = view.acceptanceTask;
  const waiting = { ...view, waitingSince: view.waitingSince ?? task.lastAttemptedAt, lastAttemptReason: task.lastAttemptReason, lastAttemptSettlementReason: task.lastAttemptSettlementReason };

  const stalled = () => whole('受理有没有跑起来', listStalledAcceptances, (body) => body.entries, ofRequest, (row) => ({ kind: 'stalled', row }));
  const acceptance = async (): Promise<Duty[]> => {
    const answer = await findAcceptanceReviewCase(id);
    if (answer.kind !== 'outcome') unread.push('复核记录');
    const review = answer.kind === 'outcome' ? answer.body.review : undefined;
    switch (review ? review.waitingOn : task.lastAttemptResumePath) {
      case 'MANUAL_REVIEW': {
        if (answer.kind !== 'outcome' || !review) return [];
        const { completed, reviewer, authority, evidence, completedAt } = review;
        // 看过了却久久没有结果的，已经列进重新受理那一队：这一票就照那一队办。
        const stuck = completed ? await stalled() : [];
        if (stuck.length) return stuck;
        return [{ kind: 'review', row: { ...view, reviewCompleted: completed, reviewReviewer: reviewer, reviewAuthority: authority, reviewEvidence: evidence, reviewCompletedAt: completedAt }, judgments: answer.body.recordedJudgments }];
      }
      case 'AUTHORIZED_DISPOSITION':
        return whole('付款检查', listAuthorizedDispositionQueue, (body) => body.entries, ofRequest, (row) => ({ kind: 'restricted', row }));
      case 'CUSTOMER_SUPPLEMENT':
        return [{ kind: 'supplement', row: waiting, disposed: task.disposition }];
      case 'OPERATOR_REGISTRATION':
        return [{ kind: 'registration', row: waiting }];
      default:
        return stalled();
    }
  };

  const parcels = view.declaredParcels;
  const own = new Set(parcels.map((parcel) => parcel.parcelId));
  const ofParcel = (row: { parcelId: string }) => own.has(row.parcelId);
  const live = view.completion && view.completion.finalized >= view.completion.total ? [] : parcels.filter((parcel) => !parcel.cancelledAt);
  const accepted = view.state === 'ACCEPTED';
  const some = (test: (parcel: (typeof parcels)[number]) => unknown) => accepted && parcels.some(test);
  const found = await Promise.all([
    view.state === 'SUBMITTED' ? acceptance() : [],
    some((p) => p.stopRequestedAt || p.cancelledAt || p.disposition) ? whole('客户要停', listPostIntakeDispositionRequests, (body) => body.requests, ofParcel, (row) => ({ kind: 'stop', row })) : [],
    some((p) => p.cancelledAt) ? whole('取消和收寄的先后', listCancellationOrderConflicts, (body) => body.conflicts, ofParcel, (row) => ({ kind: 'conflict', row })) : [],
    some((p) => p.disposition) ? whole('处置要办的事', listPostIntakeManualItems, (body) => body.items, ofParcel, (row) => ({ kind: 'items', row })) : [],
    whole('占着的钱', listControlReleaseRefusals, (body) => body.refusals, ofRequest, (row) => ({ kind: 'release', row })),
    ...parcels
      .filter((parcel) => accepted && parcel.disposition)
      .slice(0, chainsAsked)
      .map(async ({ parcelId }) => {
        const [chain, items] = await Promise.all([findPostIntakeDispositionChain(parcelId), findPostIntakeManualItemsOfParcel(parcelId)]);
        await pull('办得怎样', Promise.resolve(items), () => []);
        return pull('之前怎么定的去向', Promise.resolve(chain), (body) => {
          if (body.decisions.length) chains.push({ ...body, results: items.kind === 'outcome' ? items.body.items.filter((item) => item.result) : [] });
          return [];
        });
      }),
    // 派送任务没建起来的，详情里另有一块说缺什么、给「手工建派送任务」，不在这里再说一遍。
    accepted && live.length
      ? pull('有没有停在路上', findStalledObjectsOf(live.map((parcel) => parcel.parcelId)), (rows) => rows.filter((row) => row.kind !== 'DELIVERY_TASK_NOT_FORMED').map((row): Duty => ({ kind: 'goods', row, shipment: view })))
      : [],
  ]);
  for (const each of found) duties.push(...each);
  chains.sort((left, right) => parcels.findIndex((p) => p.parcelId === left.parcelId) - parcels.findIndex((p) => p.parcelId === right.parcelId));
  return { duties, chains, unread };
}

export function useShipmentDuties(view: ShipmentRequestDetail | undefined): ShipmentDuties | null {
  // 运单往前走了一步（受理了、又停了一件、定过去向）就是新的一问。
  const standing = view ? [view.shipmentRequestId, view.state, view.submissionVersionId, view.acceptanceTask.lastAttemptedAt ?? '', view.declaredParcels.map((p) => `${p.cancelledAt ? 'x' : ''}${p.stopRequestedAt ? 's' : ''}${p.disposition?.version ?? ''}`).join(',')] : [];
  const { answer } = useAnswer<ShipmentDuties>(['shipment-request', 'duties', ...standing], async () => ({ kind: 'outcome', status: 200, body: await readShipmentDuties(view!) }), { enabled: view !== undefined });
  return answer?.kind === 'outcome' ? answer.body : null;
}

/** 各队此刻有几件。没读到的那一队答 null：胶囊不摆，不写成 0。 */
export function useShipmentTallies(): { counts: Readonly<Record<ShipmentTask, number | null>>; /** 该答而没答上来的几队：不说就成了没有要办的。 */ unread: readonly ShipmentTask[]; fetching: boolean } {
  // 队数是定死的，次序不会变。
  const asked = shipmentTasks.map((task) => ({ task, ...useAnswer<QueueReading>(['shipment-request', 'tally', task], async () => ({ kind: 'outcome', status: 200, body: await readShipmentQueue(task) })) }));
  return {
    counts: Object.fromEntries(asked.map(({ task, answer }) => [task, answer?.kind === 'outcome' && answer.body.kind === 'count' ? answer.body.total : null])) as Record<ShipmentTask, number | null>,
    unread: asked.flatMap(({ task, answer }) => (answer?.kind === 'outcome' && answer.body.kind === 'unavailable' ? [task] : [])),
    fetching: asked.some(({ fetching }) => fetching),
  };
}
