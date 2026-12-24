// 运单详情地址上那个号对应哪一份委托（纯逻辑,无 React,node:test 钉着）。

import { accessRefusalHeadline } from '../../auth/access-refusal';
import { documentTypeWords } from '../../vocabulary/document-numbering';
import { shipmentRequestIdsOfDisplay } from './ref-no';
import {
  REQUEST_NOT_VISIBLE_CODE,
  type ApiResult,
  type ShipmentRequestSummary,
  type ViewDetailResponseBody,
  type ViewsListResponseBody,
} from './api';

const numberName = documentTypeWords.SHIPMENT.numberName;

/** 解析到的一票运单:委托标识必在,运单号在有号时在场。 */
export interface ShipmentRef {
  shipmentRequestId: string;
  documentNumber?: string;
}

function refOf(summary: ShipmentRequestSummary): ShipmentRef {
  return summary.documentNumber === undefined
    ? { shipmentRequestId: summary.shipmentRequestId }
    : { shipmentRequestId: summary.shipmentRequestId, documentNumber: summary.documentNumber };
}

/** 一次读的答案里说不出「有没有」的那几格:读口没形成答案,不能当成「没有」。 */
function unreadableReason<Body>(answer: ApiResult<Body>): string | null {
  switch (answer.kind) {
    case 'outcome':
      return null;
    case 'unconfigured':
    case 'loginRequired':
    case 'notGranted':
      return accessRefusalHeadline(answer.kind);
    case 'callerProblem':
      return answer.code === REQUEST_NOT_VISIBLE_CODE ? null : `查询没有被接受(${answer.status} ${answer.code})`;
    case 'noAnswer':
      return `服务这次没有答出来(${answer.status} ${answer.code})`;
    case 'transport':
      return `没有连上服务(${answer.message})`;
  }
}

/**
 * 运单详情从哪来。详情地址第二段是屏上那个号——有运单号是运单号,老运单是去前缀的委托标识(与列表上显的同一个,
 * shipment-address.ts 的 shipmentHash),壳层的标签、状态栏与最近打开都按地址第二段写字。打开时问按运单号那一口,
 * 再按这个号可能对应的委托标识(shipmentRequestIdsOfDisplay)各问一次单份查阅,合起来定详情:
 *   - 只命中一份:用它——按委托标识命中的那份详情已在手,直接用;按运单号命中的再按它的委托标识读一次。别的口读不动不妨碍,
 *     命中一份就已经认出是哪一张;
 *   - 命中不止一份:另说,不替人选;
 *   - 没有命中而有一口读不动:交回读不动的那一份,页面按它的格说——这时说「找不到」可能是错的;
 *   - 没有命中、各口都答了:「看不见」,与原先按委托标识打开查无同一说法。
 */
export type ShipmentDetailSource =
  | { kind: 'detail'; answer: ApiResult<ViewDetailResponseBody> }
  | { kind: 'byId'; shipmentRequestId: string }
  | { kind: 'ambiguous'; candidates: ShipmentRef[] };

const notVisibleAnswer: ApiResult<ViewDetailResponseBody> = { kind: 'callerProblem', status: 404, code: REQUEST_NOT_VISIBLE_CODE };

/** byIds 与 shipmentRequestIdsOfDisplay(input) 一一对应、同序。 */
export function shipmentDetailSourceOf(
  input: string,
  byNumber: ApiResult<ViewsListResponseBody>,
  byIds: readonly ApiResult<ViewDetailResponseBody>[],
): ShipmentDetailSource {
  const askedIds = new Set(shipmentRequestIdsOfDisplay(input));
  const hits = new Map<string, { ref: ShipmentRef; detail?: ApiResult<ViewDetailResponseBody> }>();
  if (byNumber.kind === 'outcome') {
    for (const row of byNumber.body.requests) {
      if (row.documentNumber === input) hits.set(row.shipmentRequestId, { ref: refOf(row) });
    }
  }
  for (const byId of byIds) {
    if (byId.kind === 'outcome' && askedIds.has(byId.body.request.shipmentRequestId)) {
      hits.set(byId.body.request.shipmentRequestId, { ref: refOf(byId.body.request), detail: byId });
    }
  }

  const found = [...hits.values()];
  if (found.length > 1) return { kind: 'ambiguous', candidates: found.map((hit) => hit.ref) };
  if (found.length === 1) {
    const [hit] = found;
    return hit.detail ? { kind: 'detail', answer: hit.detail } : { kind: 'byId', shipmentRequestId: hit.ref.shipmentRequestId };
  }
  // 读不动的哪一口都行;两口的非业务答案都不带体,换个体类型照样成立。
  for (const byId of byIds) {
    if (unreadableReason(byId) !== null) return { kind: 'detail', answer: byId };
  }
  if (byNumber.kind !== 'outcome') return { kind: 'detail', answer: byNumber };
  return { kind: 'detail', answer: notVisibleAnswer };
}
