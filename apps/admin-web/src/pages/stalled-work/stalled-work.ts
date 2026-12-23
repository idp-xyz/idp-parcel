// 停滞清单的判读：每一行停在哪、停了多久、该谁处理、去哪一页办。纯函数，node:test 直接钉；取数在 api.ts，组件在 StalledWorkPage.tsx。
//
// 「该谁处理」说的是哪一类岗位，不是哪个人：谁持哪种授予由租户自己排。规则在 dox/contexts/parcel-shipment.md「久等不决」与
// dox/contexts/transport-fulfillment.md「停滞的货」。

import { entryLinkHash } from '../../templates/entry-link';
import { waitText } from '../my-work/work-queues';
import { MANUAL_TRANSPORT_FACTS_MODULE_ID } from '../shipment-request/manual-dispatch-link';
import { settlementReasonOf, stallReasonOf } from '../shipment-request/stall-reasons';
import type { StalledObjectKind, StalledObjectRecord, UndecidedRequestEntry } from './api';

/** 该谁、做什么、去哪一页。 */
export interface StalledTurn {
  who: string;
  todo: string;
  /** 去办的那一页的地址与页名。 */
  hash: string;
  page: string;
}

export function sinceText(since: string, now: number): string {
  const at = Date.parse(since);
  return Number.isNaN(at) ? '说不出多久' : waitText(Math.max(0, now - at));
}

const shipmentHash = (entry: Pick<UndecidedRequestEntry, 'shipmentRequestId'>) =>
  `#/shipment-request-inquiry/${encodeURIComponent(entry.shipmentRequestId)}`;

/** 最近一次停在哪一步。结算答的比受理那一格具体，有就用它；一次都没记下的照实说。 */
export function undecidedCause(entry: UndecidedRequestEntry): string {
  if (entry.lastAttemptSettlementReason) return settlementReasonOf(entry.lastAttemptSettlementReason).text;
  if (entry.lastAttemptReason) return stallReasonOf(entry.lastAttemptReason).text;
  return '没有留下原因';
}

/** 一票久等不决的运单轮到谁。认不得的等待态不猜，叫人打开运单看。 */
export function undecidedTurn(entry: UndecidedRequestEntry): StalledTurn {
  switch (entry.waitingOn) {
    case 'CUSTOMER_SUPPLEMENT':
      return { who: '客服', todo: '催客户补资料，或照客户给的替他补录', hash: shipmentHash(entry), page: '运单' };
    case 'OPERATOR_REGISTRATION':
      return { who: '管配置的人', todo: '补上缺的配置，补好后系统会接着办，不用找客户', hash: shipmentHash(entry), page: '运单' };
    case 'MANUAL_REVIEW':
      return { who: '受理复核', todo: '看过之后录复核结论', hash: '#/acceptance-review', page: '待受理复核' };
    case 'AUTHORIZED_DISPOSITION':
      return { who: '有权处置的主管', todo: '定这票退回、拒收还是另作处理', hash: '#/authorized-disposition', page: '受限运单处置' };
    case undefined:
    case '':
    case 'INTERNAL_RETRY':
      return { who: '受理复核', todo: '查清缺的东西补上没有，再点「重新受理」', hash: '#/acceptance-review', page: '待受理复核' };
    default:
      return { who: '客服', todo: '打开运单看它停在哪一步', hash: shipmentHash(entry), page: '运单' };
  }
}

export const stalledKindText: Record<StalledObjectKind, string> = {
  NO_NEWS_FROM_CARRIER: '承运商没有动静',
  DELIVERY_WINDOW_PASSED: '派送时间已过',
  DELIVERY_TASK_NOT_FORMED: '派送任务没建起来',
};

const missingText: Record<string, string> = {
  DELIVERY_PLACE: '收件地点',
  DELIVERY_WINDOW: '派送时间',
  DELIVERY_CONDITION: '交付条件',
};

const failedText: Record<string, string> = {
  REFUSED: '收件人拒收',
  NO_ONE_TO_RECEIVE: '没人签收',
  WRONG_ADDRESS: '地址不对',
};

/** 停在哪：把读口的几格说成一句话。names 把承运商与网点的编码换成名称。 */
export function stalledObjectText(row: StalledObjectRecord, names: { party: (code: string) => string; place: (code: string) => string }): string {
  const carrier = row.carrier ? names.party(row.carrier) : '承运商';
  switch (row.kind) {
    case 'NO_NEWS_FROM_CARRIER':
      return row.onwardNode
        ? `交给${carrier}去${names.place(row.onwardNode)}，之后没有到达，也没有新轨迹`
        : `交给${carrier}之后没有签收，也没有新轨迹`;
    case 'DELIVERY_WINDOW_PASSED':
      if (row.lastOutcome === 'DELIVERED') return `${carrier}说已妥投，签收还没登记`;
      if (row.lastOutcome === 'PENDING_CONFIRMATION') return `${carrier}到场了，结果还没确认`;
      if (row.lastOutcome) return `${carrier}派过一次没送成：${failedText[row.lastOutcome] ?? row.lastOutcome}`;
      return `该由${carrier}派送的时间过了，没有派送结果`;
    case 'DELIVERY_TASK_NOT_FORMED':
      return `${carrier}已经接货，缺${(row.missing ?? []).map((code) => missingText[code] ?? code).join('、') || '资料'}，派送任务没建起来`;
    default:
      return '停住了，原因这一页还不认得';
  }
}

/** 手工登记签上那一口的地址，把这件货已知的几格带过去；没带的由人照单据填。 */
function manualFact(targetId: string, values: Record<string, string | string[] | undefined>): Pick<StalledTurn, 'hash' | 'page'> {
  const known = Object.fromEntries(Object.entries(values).filter((pair): pair is [string, string | string[]] => pair[1] !== undefined));
  return { hash: entryLinkHash(MANUAL_TRANSPORT_FACTS_MODULE_ID, { targetId, values: known }), page: '运输班次 · 手工登记' };
}

/**
 * 一件停在路上的货轮到谁。没送成的先归客服：要和收件人重新约，约好了才建得出下一项派送任务。派送任务没建起来的送到运单详情，那里的
 * 「手工建派送任务」会把地点、时间与交付条件一起带过去；认不到运单（集运单元、作用域外的包裹）才直接开表单。
 */
export function stalledObjectTurn(row: StalledObjectRecord, shipmentRequestId?: string): StalledTurn {
  const delivery = () => manualFact('delivery-attempt', { task: row.task, place: row.place, executedBy: row.carrier });
  switch (row.kind) {
    case 'NO_NEWS_FROM_CARRIER':
      return row.onwardNode
        ? {
            who: '调度',
            todo: '问承运商货在哪：到了就登交接，没到就在「外部轨迹时间确认」录一条轨迹',
            ...manualFact('handover', { objects: [row.object], releasedBy: row.carrier, receivedBy: row.onwardNode, receivingNode: row.onwardNode }),
          }
        : { who: '调度', todo: '问承运商要签收单，登派送结果与签收', ...delivery() };
    case 'DELIVERY_WINDOW_PASSED':
      if (row.lastOutcome === 'DELIVERED') return { who: '调度', todo: '照签收单登签收', ...manualFact('delivery', { object: row.object }) };
      if (row.lastOutcome === 'PENDING_CONFIRMATION') {
        return { who: '调度', todo: '核对承运商的反馈，确认派送结果', hash: `#/${MANUAL_TRANSPORT_FACTS_MODULE_ID}`, page: '运输班次' };
      }
      if (row.lastOutcome) {
        return {
          who: '客服',
          todo: '联系收件人重约时间或地址，约好后新建派送任务',
          ...manualFact('dispatch-task', { kind: 'DELIVERY', objects: [row.object], place: row.place }),
        };
      }
      return { who: '调度', todo: '问承运商要签收单，登派送结果；没派的重约时间', ...delivery() };
    case 'DELIVERY_TASK_NOT_FORMED': {
      const where = shipmentRequestId
        ? { hash: `#/shipment-request-inquiry/${encodeURIComponent(shipmentRequestId)}`, page: '运单' }
        : manualFact('dispatch-task', { kind: 'DELIVERY', objects: [row.object] });
      return (row.missing ?? []).includes('DELIVERY_PLACE')
        ? { who: '客服', todo: '补齐收件地址，补好后系统会再试', ...where }
        : { who: '调度', todo: '和承运商约好派送时间，点「手工建派送任务」', ...where };
    }
    default:
      return { who: '调度', todo: '查这件货停在哪一步', hash: `#/${MANUAL_TRANSPORT_FACTS_MODULE_ID}`, page: '运输班次' };
  }
}
