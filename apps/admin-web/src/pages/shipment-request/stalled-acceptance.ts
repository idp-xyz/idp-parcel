// 「受理没有跑起来」：已提交、受理却没有跑起来的运单，连同「重新受理」。读口与命令口都在 parcel-shipment（dox/contexts/parcel-shipment.md
// 「受理没有跑起来」）；本文件只放取数与判读，纯函数由 node:test 钉着，组件在 StalledAcceptancePanel.tsx。
//
// 取数走 catalogue-api 的那一对：shipment-request/api.ts 的收发函数不导出，这一页又不该为两只函数去改那个文件。两边挂在同一个 API 前缀下。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import type { CataloguePage } from '../catalogue-query';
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

export function listStalledAcceptances(): Promise<ApiResult<StalledAcceptanceListResponseBody>> {
  return exchangeMasterData<StalledAcceptanceListResponseBody>('/stalled-acceptance-queue');
}

export function requestAcceptanceRerun(entry: StalledAcceptanceEntry, reason: string): Promise<ApiResult<AcceptanceRerunResponseBody>> {
  return postMasterData<AcceptanceRerunResponseBody>('/shipment-requests/acceptance-reruns', {
    shipmentRequestId: entry.shipmentRequestId,
    submissionVersionId: entry.submissionVersionId,
    reason: reason.trim(),
  });
}

/** 工作台那一格要的件数：读口给了总数就用总数（列表一页可能装不下），没给就数行。 */
export function stalledAcceptanceCount(body: { entries: unknown[]; page?: { total?: number | null } }): number {
  return body.page?.total ?? body.entries.length;
}

/** 等了多久：不到一小时说分钟，不到两天说小时与分，再久说天与小时。时刻读不懂时说不出，不写 0。 */
export function stalledWaitText(since: string, now: Date): string {
  const start = Date.parse(since);
  if (Number.isNaN(start)) return '说不出等了多久';
  const minutes = Math.max(0, Math.floor((now.getTime() - start) / 60_000));
  if (minutes < 60) return `已等 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `已等 ${hours} 小时 ${minutes % 60} 分`;
  return `已等 ${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

/** 最近一次停在哪：结算答的未形成优先（它比接受判断那一格的原因说得具体）；一次都没记下的如实说没有原因。 */
export function stalledCauseText(entry: Pick<StalledAcceptanceEntry, 'lastAttemptReason' | 'lastAttemptSettlementReason'>): string {
  if (entry.lastAttemptSettlementReason) {
    const settlement = settlementReasonOf(entry.lastAttemptSettlementReason);
    return `${settlement.estimate ? '估价没形成' : '财务控制没形成'}：${settlement.text}`;
  }
  if (entry.lastAttemptReason) return stallReasonOf(entry.lastAttemptReason).text;
  return '没有留下原因：提交后受理没有跑起来，系统没记下停在哪一步';
}

/** 「重新受理」的答复说成一句话；只有记下请求那一格说要刷新看结果。 */
export function rerunOutcomeText(body: AcceptanceRerunResponseBody): string {
  switch (body.outcome) {
    case 'ACCEPTANCE_RERUN_REQUESTED':
      return '已交给系统重新受理，几秒后刷新看结果。';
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
