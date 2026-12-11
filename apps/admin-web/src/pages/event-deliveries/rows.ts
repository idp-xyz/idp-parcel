import { isOperatorRefusal, operatorRefusalMessage } from '../../auth/access-refusal';
import type { TechnicalRow } from '../../components/TechnicalDetails';
import { formatInstant } from '../moment';
import { noOperatorNames, operatorLabel, type OperatorNames } from '../operator-access/operator-names';
import { matchesSearch } from '../party/list-order';
import type { StatusTone } from '../../vocabulary/status';
import type { ApiResult, ParkedDeliveryRecord, ParkedListBody, RedeliveryBody } from './api';

// 事件投递页的行模型。页面只说三件事：这份投递停在哪（等依赖 / 等人 / 已送到）、为什么停（失败码译成一句，原始错误原样
// 给）、接下来会怎样（几点自动再送，或者要人点「重新投递」）。
//
// 没有接收方的投递不进表：派发进程的路由表里没有这类事件、也没把它登为终局事实，是装配缺口。同一类事件的每一份都一样
// 送不到，逐行重新投递没用，所以按事件类型归成一组另列，不给逐行的「重新投递」。

export type DeliveryFilter = 'ALL' | 'WAITING' | 'ABANDONED';

export interface StatusView {
  label: string;
  tone: StatusTone;
  /** 详情里的完整一句。 */
  sentence: string;
}

export interface DeliveryRow {
  key: string;
  record: ParkedDeliveryRecord;
  status: StatusView;
  waited: string;
  reason: string;
  next: string;
  attempts: string;
  /** 还能请求重新投递：已送到的不能。 */
  mayRedeliver: boolean;
  /** 等人决定的行在表上醒目。 */
  needsPerson: boolean;
}

export function deliveryKeyOf(record: Pick<ParkedDeliveryRecord, 'source' | 'eventId'>): string {
  return `${record.source}|${record.eventId}`;
}

export function statusOf(record: ParkedDeliveryRecord): StatusView {
  switch (record.status) {
    case 'WAITING':
      // 请求在最近一次重投之后：还没送过，下一拍送。之后又送过一次仍未决的，回到自动重投。
      if (automaticSinceLastAttempt(record, 'ROUTE_WIRED')) {
        return { label: '已接上装配', tone: 'info', sentence: '这类事件现在有接收方了，派发进程自动把它排回重投，下一拍就送。' };
      }
      return requestedSinceLastAttempt(record)
        ? { label: '已请求重新投递', tone: 'info', sentence: '有人请求了重新投递，派发进程下一拍就送。' }
        : { label: '自动重投中', tone: 'warn', sentence: '消费方在等它要的依赖；派发进程按退避到点自动再送，依赖到位就会送到。' };
    case 'ABANDONED':
      return { label: '等人决定', tone: 'bad', sentence: '派发不再自动重投。看过原因、把下游修好后，点「重新投递」让它再送一次。' };
    case 'DELIVERED':
      if (record.automatic?.cause === 'DECLARED_TERMINAL') {
        return { label: '已了结', tone: 'good', sentence: '这类事件已登为产品里没有接收方的终局事实，送到零个接收方就算送到，派发进程自动了结。' };
      }
      return { label: '已送到', tone: 'good', sentence: '停放之后已经送到，消费方处理完了。' };
    default:
      return { label: String(record.status), tone: 'muted', sentence: '界面还不认识这个状态；请刷新页面或升级管理台。' };
  }
}

/** 派发的自动理由在最近一次重投之后：还没按它送过。 */
function automaticSinceLastAttempt(record: ParkedDeliveryRecord, cause: string): boolean {
  if (record.automatic?.cause !== cause) return false;
  if (!record.lastAttemptedAt) return true;
  return Date.parse(record.automatic.at) >= Date.parse(record.lastAttemptedAt);
}

function requestedSinceLastAttempt(record: ParkedDeliveryRecord): boolean {
  if (!record.redelivery) return false;
  if (!record.lastAttemptedAt) return true;
  return Date.parse(record.redelivery.requestedAt) >= Date.parse(record.lastAttemptedAt);
}

const reasonByCode: Record<string, string> = {
  'dispatch.consumer_undecided': '消费方还判不了：它要的依赖没到位',
  'dispatch.no_subscriber': '这类事件没有接收方：装配缺口',
  'dispatch.publish_uncertain': '送出去了，但不知道对方收没收到',
  'dispatch.publish_failed': '消费方处理失败',
  'outbox.claim_limit_exceeded': '派发进程认领之后一直没收尾',
};

/** 失败码译成一句；认不出的码原样给，不替它编一句。 */
export function reasonWords(code: string): string {
  if (code.trim() === '') return '—';
  return reasonByCode[code] ?? code;
}

/** 从停放到此刻多久：分钟以下说「不到 1 分钟」，一天以上只说天与小时。 */
export function waitedWords(from: string, at: string): string {
  const minutes = Math.floor((Date.parse(at) - Date.parse(from)) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours === 0 ? `${days} 天` : `${days} 天 ${restHours} 小时`;
}

/** 接下来会怎样。到点了的（含刚请求重新投递的）说「下一拍就送」：派发进程几秒一拍，不必给时刻。 */
export function nextWords(record: ParkedDeliveryRecord, at: string): string {
  switch (record.status) {
    case 'WAITING':
      if (!record.nextAttemptAt || Date.parse(record.nextAttemptAt) <= Date.parse(at)) return '下一拍就送';
      return `${formatInstant(record.nextAttemptAt)} 再送`;
    case 'ABANDONED':
      return '不再自动重投，等人决定';
    case 'DELIVERED':
      if (record.automatic?.cause === 'DECLARED_TERMINAL') {
        return record.deliveredAt ? `${formatInstant(record.deliveredAt)} 自动了结` : '已了结';
      }
      return record.deliveredAt ? `${formatInstant(record.deliveredAt)} 送到` : '已送到';
    default:
      return '—';
  }
}

export function attemptsWords(record: ParkedDeliveryRecord): string {
  if (record.redriveAttempts === 0 && record.hardFailures === 0) return '还没重投';
  const parts = [];
  if (record.redriveAttempts > 0) parts.push(`等依赖 ${record.redriveAttempts} 次`);
  if (record.hardFailures > 0) parts.push(`失败 ${record.hardFailures} 次`);
  return parts.join('，');
}

/** 失败码说的是「这类事件没有接收方」：要改装配，不是这一份的事。 */
export const assemblyGapCode = 'dispatch.no_subscriber';

export const assemblyGapSentence = '这类事件没有接收方：要改装配，重新投递没用';

/** 还没送到、最近一次是因为没有接收方停下的。已送到的照常进表。 */
export function isAssemblyGap(record: ParkedDeliveryRecord): boolean {
  return record.status !== 'DELIVERED' && (record.lastCode || record.parkedCode) === assemblyGapCode;
}

export interface AssemblyGapGroup {
  eventType: string;
  count: number;
  firstParkedAt: string;
  lastParkedAt: string;
  /** 最近停下那一份的主体：给人一个能去查的业务号。 */
  latestSubject: string;
}

/** 装配缺口按事件类型归组：份数多的在前，同样多的按类型名排。 */
export function assemblyGapGroupsOf(body: ParkedListBody): AssemblyGapGroup[] {
  const groups = new Map<string, AssemblyGapGroup>();
  for (const record of body.entries) {
    if (!isAssemblyGap(record)) continue;
    const group = groups.get(record.eventType);
    if (!group) {
      groups.set(record.eventType, {
        eventType: record.eventType,
        count: 1,
        firstParkedAt: record.parkedAt,
        lastParkedAt: record.parkedAt,
        latestSubject: record.subject,
      });
      continue;
    }
    group.count += 1;
    if (Date.parse(record.parkedAt) < Date.parse(group.firstParkedAt)) group.firstParkedAt = record.parkedAt;
    if (Date.parse(record.parkedAt) > Date.parse(group.lastParkedAt)) {
      group.lastParkedAt = record.parkedAt;
      group.latestSubject = record.subject;
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.eventType.localeCompare(b.eventType));
}

/** 一组停了多久：只有一份说那一刻，多份说从最早到最近。 */
export function assemblyGapSpanWords(group: AssemblyGapGroup): string {
  if (group.count === 1) return `${formatInstant(group.lastParkedAt)} 停下`;
  return `${formatInstant(group.firstParkedAt)} 起，最近一份 ${formatInstant(group.lastParkedAt)}`;
}

/** 表上的行：装配缺口不在其中，另由 assemblyGapGroupsOf 归组。 */
export function deliveryRowsOf(body: ParkedListBody): DeliveryRow[] {
  return body.entries.filter((record) => !isAssemblyGap(record)).map((record) => ({
    key: deliveryKeyOf(record),
    record,
    status: statusOf(record),
    waited: waitedWords(record.parkedAt, body.at),
    reason: reasonWords(record.lastCode || record.parkedCode),
    next: nextWords(record, body.at),
    attempts: attemptsWords(record),
    mayRedeliver: record.status === 'WAITING' || record.status === 'ABANDONED',
    needsPerson: record.status === 'ABANDONED',
  }));
}

export interface DeliveryCounts {
  total: number;
  waiting: number;
  abandoned: number;
}

export function countDeliveryRows(rows: readonly DeliveryRow[]): DeliveryCounts {
  return {
    total: rows.length,
    waiting: rows.filter((row) => row.record.status === 'WAITING').length,
    abandoned: rows.filter((row) => row.record.status === 'ABANDONED').length,
  };
}

export function filterDeliveryRows(rows: readonly DeliveryRow[], { search, filter }: { search: string; filter: DeliveryFilter }): DeliveryRow[] {
  return rows.filter(
    (row) =>
      (filter === 'ALL' || row.record.status === filter) &&
      matchesSearch(search, [row.record.eventType, row.record.subject, row.record.eventId, row.record.lastError, row.reason]),
  );
}

/** 服务端只给前若干行；总数比给的多时说一句，免得人以为看全了。 */
export function truncatedSentence(body: ParkedListBody): string | null {
  if (body.total <= body.entries.length) return null;
  return `停着的共 ${body.total} 份，这里只列最近停放的 ${body.entries.length} 份。这么多多半是同一处下游坏了：先看最近几份的原因。`;
}

export function requesterWords(ref: string, names: OperatorNames = noOperatorNames): string {
  const operator = ref.startsWith('OPERATOR/') ? ref.slice('OPERATOR/'.length) : ref;
  return operatorLabel(operator, names) ?? ref;
}

/** 原因必填：下游会再处理一次，得留下是谁、为什么。 */
export function redeliveryReasonProblem(reason: string): string | null {
  return reason.trim() === '' ? '写一句为什么重新投递：下游会再处理一次，这一句会留在这份投递上。' : null;
}

export interface RedeliveryAnswerView {
  /** 停放表变了（排上了或本来就送到了）：页面重读。 */
  landed: boolean;
  tone: 'success' | 'info' | 'warning';
  words: string;
  technical: TechnicalRow[];
}

export function redeliveryAnswerOf(answer: ApiResult<RedeliveryBody>): RedeliveryAnswerView {
  if (answer.kind === 'outcome') {
    switch (answer.body.outcome) {
      case 'REDELIVERY_SCHEDULED':
        return { landed: true, tone: 'success', words: '已排上：派发进程下一拍就送，送到与否回这一页看。', technical: [] };
      case 'ALREADY_DELIVERED':
        return { landed: true, tone: 'info', words: '这份投递已经送到了，没有再排一次。', technical: [] };
      default:
        return { landed: false, tone: 'warning', words: '服务端答了一个界面不认识的结果；请刷新页面看现状。', technical: [] };
    }
  }
  const technical: TechnicalRow[] =
    answer.kind === 'callerProblem' || answer.kind === 'noAnswer'
      ? [
          { label: 'HTTP 状态', value: String(answer.status) },
          { label: '问题码', value: answer.code },
        ]
      : [];
  if (answer.kind === 'unconfigured') return { landed: false, tone: 'warning', words: '重新投递：这一口的接入渠道尚未配置，要部署方配置后才能用。', technical };
  if (isOperatorRefusal(answer)) return { landed: false, tone: 'warning', words: operatorRefusalMessage(answer.kind, '重新投递'), technical };
  if (answer.kind === 'callerProblem') {
    if (answer.code === 'DELIVERY_NOT_FOUND') {
      return { landed: true, tone: 'warning', words: '本公司没有这份停放的投递；请刷新页面看现状。', technical };
    }
    if (answer.code === 'MALFORMED_REQUEST') {
      return { landed: false, tone: 'warning', words: '没有写原因，或请求的写法不对；写一句原因再试。', technical };
    }
    return { landed: false, tone: 'warning', words: answer.detail ?? '重新投递：服务端认为这次请求的写法不对，请刷新页面后重试。', technical };
  }
  if (answer.kind === 'noAnswer') return { landed: false, tone: 'warning', words: '重新投递：服务端没有形成答案，什么也没有改，可稍后重试。', technical };
  return { landed: false, tone: 'warning', words: `重新投递：请求没有到达服务端（${answer.message}）。`, technical };
}
