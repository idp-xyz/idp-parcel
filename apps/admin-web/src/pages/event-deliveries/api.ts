// 事件投递各口。形状镜像 internal/platform/dispatch/dispatchhttp 的包注释（那里是契约，改那里须同改这里）：查阅挂主数据与运营
// 查阅读，「重新投递」挂运营决定 ENVELOPE_REDELIVERY。租户只取自认证信封，载荷里不带。
//
// 停放表是派发一拍自有的技术表，不属任何限界上下文：一份事件投递在派发预算耗尽时停到这里，未决的由派发进程自动重投，别的等人。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';

export type { ApiResult } from '../catalogue-api';

/** 一份停放投递此刻在哪：等依赖、自动重投中 / 等人决定 / 已送到。 */
export type ParkedStatus = 'WAITING' | 'ABANDONED' | 'DELIVERED';

export interface RedeliveryRecord {
  /** 「OPERATOR/<发行方>#<sub>」。 */
  requestedBy: string;
  reason: string;
  requestedAt: string;
}

/**
 * 派发自己动过这一份的理由：这类事件部署之后有了接收方，自动排回重投（ROUTE_WIRED）；登为没有接收方的终局事实，自动了结
 * 成已送到（DECLARED_TERMINAL）。与人请求重新投递的留痕分开记。
 */
export interface AutomaticRecord {
  cause: 'ROUTE_WIRED' | 'DECLARED_TERMINAL' | string;
  at: string;
}

export interface ParkedDeliveryRecord {
  source: string;
  eventId: string;
  eventType: string;
  /** 事件信封上的主体：多半是业务对象的号。 */
  subject: string;
  status: ParkedStatus | string;
  parkedAt: string;
  /** 停放那一刻的失败码（dispatch.* 或 outbox.claim_limit_exceeded）。 */
  parkedCode: string;
  redriveAttempts: number;
  hardFailures: number;
  /** 只在 WAITING 时在场。 */
  nextAttemptAt?: string;
  lastAttemptedAt?: string;
  lastCode: string;
  /** 消费方交回的原始错误，截到两千字；它写着消费方停在哪一站。 */
  lastError: string;
  deliveredAt?: string;
  redelivery?: RedeliveryRecord;
  automatic?: AutomaticRecord;
}

export interface ParkedListBody {
  outcome: 'PARKED_DELIVERIES_LISTED';
  /** 服务端答这一问的时刻：「停了多久」按它算。 */
  at: string;
  /** 符合条件的总数；超过一次给的行数时页面说一句。 */
  total: number;
  entries: ParkedDeliveryRecord[];
}

/** statuses 不给即读口的缺省（等待中与已放弃）；给了就只列这几种，总数也只数这几种。 */
export function readParkedDeliveries(statuses: readonly string[] = []): Promise<ApiResult<ParkedListBody>> {
  const query = statuses.map((status) => `status=${encodeURIComponent(status)}`).join('&');
  return exchangeMasterData<ParkedListBody>(query === '' ? '/event-deliveries' : `/event-deliveries?${query}`);
}

export interface RedeliveryPayload {
  source: string;
  eventId: string;
  reason: string;
}

export type RedeliveryBody = { outcome: 'REDELIVERY_SCHEDULED' } | { outcome: 'ALREADY_DELIVERED' };

export function requestRedelivery(payload: RedeliveryPayload): Promise<ApiResult<RedeliveryBody>> {
  return postMasterData<RedeliveryBody>('/event-deliveries/redeliveries', payload);
}
