// 停在路上的货怎么判读：停在哪、该谁处理、去哪一页办。纯函数，node:test 直接钉；取数在 api.ts，摆在运单页「停在路上」那一队。
//
// 「该谁处理」说的是哪一类岗位，不是哪个人：谁持哪种授予由租户自己排。规则在 dox/contexts/transport-fulfillment.md「停滞的货」。

import { entryLinkHash } from '../../templates/entry-link';
import { MANUAL_TRANSPORT_FACTS_MODULE_ID } from './manual-dispatch-link';
import type { StalledObjectKind, StalledObjectRecord } from './stalled-goods-api';

/** 该谁、做什么、去哪一页。 */
export interface StalledTurn {
  who: string;
  todo: string;
  /** 行尾那枚按钮的字。 */
  label: string;
  hash: string;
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
function manualFact(targetId: string, values: Record<string, string | string[] | undefined>): Pick<StalledTurn, 'hash'> {
  const known = Object.fromEntries(Object.entries(values).filter((pair): pair is [string, string | string[]] => pair[1] !== undefined));
  return { hash: entryLinkHash(MANUAL_TRANSPORT_FACTS_MODULE_ID, { targetId, values: known }) };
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
            label: '登交接',
            ...manualFact('handover', { objects: [row.object], releasedBy: row.carrier, receivedBy: row.onwardNode, receivingNode: row.onwardNode }),
          }
        : { who: '调度', todo: '问承运商要签收单，登派送结果与签收', label: '登派送结果', ...delivery() };
    case 'DELIVERY_WINDOW_PASSED':
      if (row.lastOutcome === 'DELIVERED') return { who: '调度', todo: '照签收单登签收', label: '登签收', ...manualFact('delivery', { object: row.object }) };
      if (row.lastOutcome === 'PENDING_CONFIRMATION') {
        return { who: '调度', todo: '核对承运商的反馈，确认派送结果', label: '去确认', hash: `#/${MANUAL_TRANSPORT_FACTS_MODULE_ID}` };
      }
      if (row.lastOutcome) {
        return {
          who: '客服',
          todo: '联系收件人重约时间或地址，约好后新建派送任务',
          label: '重新派送',
          ...manualFact('dispatch-task', { kind: 'DELIVERY', objects: [row.object], place: row.place }),
        };
      }
      return { who: '调度', todo: '问承运商要签收单，登派送结果；没派的重约时间', label: '登派送结果', ...delivery() };
    case 'DELIVERY_TASK_NOT_FORMED': {
      const where = shipmentRequestId
        ? { hash: `#/shipment-request-inquiry/${encodeURIComponent(shipmentRequestId)}` }
        : manualFact('dispatch-task', { kind: 'DELIVERY', objects: [row.object] });
      return (row.missing ?? []).includes('DELIVERY_PLACE')
        ? { who: '客服', todo: '补齐收件地址，补好后系统会再试', label: '建派送任务', ...where }
        : { who: '调度', todo: '和承运商约好派送时间，点「手工建派送任务」', label: '建派送任务', ...where };
    }
    default:
      return { who: '调度', todo: '查这件货停在哪一步', label: '去查', hash: `#/${MANUAL_TRANSPORT_FACTS_MODULE_ID}` };
  }
}
