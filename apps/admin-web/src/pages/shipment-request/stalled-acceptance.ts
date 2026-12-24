// 「受理没有跑起来」：已提交、受理却没有跑起来的运单，连同「重新受理」。读口与命令口都在 parcel-shipment（dox/contexts/parcel-shipment.md
// 「受理没有跑起来」）；本文件只放取数与判读，纯函数由 node:test 钉着。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import { labelFor } from '../../vocabulary/status';
import type { ShipmentRequestSummary } from './api';
import { settlementReasonOf, stallReasonOf } from './stall-reasons';

export interface StalledAcceptanceEntry extends ShipmentRequestSummary {
  /** 从哪一刻起停住：复核已录完成的是完成时刻，其余是当前版本任务建立的时刻。 */
  waitingSince: string;
  lastAttemptReason?: string;
  lastAttemptSettlementReason?: string;
  lastAttemptedAt?: string;
  rerunRequestedAt?: string;
  rerunRequestedBy?: string;
  rerunReason?: string;
}

export interface StalledAcceptanceListResponseBody {
  outcome: 'STALLED_ACCEPTANCES_LISTED';
  entries: StalledAcceptanceEntry[];
  page: CataloguePage;
}

export type AcceptanceRerunOutcome =
  | 'ACCEPTANCE_RERUN_REQUESTED'
  | 'VERSION_SUPERSEDED'
  | 'NOT_STALLED'
  | 'ACCEPTANCE_STILL_IN_PROGRESS';

export interface AcceptanceRerunResponseBody {
  outcome: AcceptanceRerunOutcome;
  requestState?: string;
  waitingOn?: string;
}

export function listStalledAcceptances(conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<StalledAcceptanceListResponseBody>> {
  return exchangeMasterData<StalledAcceptanceListResponseBody>(catalogueRequestPath('/stalled-acceptance-queue', conditions, after));
}

export function requestAcceptanceRerun(entry: StalledAcceptanceEntry, reason: string): Promise<ApiResult<AcceptanceRerunResponseBody>> {
  return postMasterData<AcceptanceRerunResponseBody>('/shipment-requests/acceptance-reruns', {
    shipmentRequestId: entry.shipmentRequestId,
    submissionVersionId: entry.submissionVersionId,
    reason: reason.trim(),
  });
}

/** 最近一次停在哪：结算答的未形成优先（它比接受判断那一格的原因说得具体）；一次都没记下的如实说没有原因。 */
export function stalledCauseText(
  entry: Pick<StalledAcceptanceEntry, 'lastAttemptReason' | 'lastAttemptSettlementReason'>,
  unknown = '没有留下原因：提交后受理没有跑起来，系统没记下停在哪一步',
): string {
  if (entry.lastAttemptSettlementReason) {
    const settlement = settlementReasonOf(entry.lastAttemptSettlementReason);
    return `${settlement.estimate ? '估价没形成' : '财务控制没形成'}：${settlement.text}`;
  }
  if (entry.lastAttemptReason) return stallReasonOf(entry.lastAttemptReason).text;
  return unknown;
}

/** 「重新受理」的答复说成一句话；只有记下请求那一格说过一会儿看结果。 */
export function rerunOutcomeText(body: AcceptanceRerunResponseBody): string {
  switch (body.outcome) {
    case 'ACCEPTANCE_RERUN_REQUESTED':
      return '已交给系统重新受理，过几秒看结果。';
    case 'VERSION_SUPERSEDED':
      return '这票运单已经有了新的提交版本，系统按新版本受理，不用重跑这一版。';
    case 'ACCEPTANCE_STILL_IN_PROGRESS':
      return '停住还不到十分钟，受理可能还在进行，稍后再看。';
    case 'NOT_STALLED':
      if (body.requestState && body.requestState !== 'SUBMITTED') {
        return `这票运单已经${labelFor(body.requestState)}，不用重新受理。`;
      }
      return body.waitingOn
        ? `这票运单现在${labelFor(body.waitingOn, 'resume-path')}，不用重新受理。`
        : '这票运单已经不停在这里，不用重新受理。';
  }
}
