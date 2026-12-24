import { formatInstant } from '../catalogue-view';
import {
  type ManualItemOutcome,
  type PostIntakeCompletionDraft,
  type PostIntakeCompletionEntry,
  type PostIntakeCompletionOutcomeKind,
  type PostIntakeDirection,
  type PostIntakeDispositionChainEntry,
  type PostIntakeDispositionRequestRow,
  type PostIntakeManualItemResultDraft,
  type PostIntakeManualItemRow,
} from './api';
import { shortPrincipalRef } from '../../components/principal-ref';
import { noOperatorNames, operatorLabel, type OperatorNames } from '../operator-access/operator-names';

// 收寄后服务处置决定(UC-PS-006;ADR-0332、ADR-0341)在运单上怎么说,这一层没有 React,测试直接钉去向集、草案形状与措辞。
// 屏上说运营的话:「第 N 次决定」是决定链的版本号,「等人去办」是领域里的「待人工处理项」。

export interface DirectionOption {
  id: PostIntakeDirection;
  label: string;
  variant: 'secondary' | 'default' | 'danger';
}

/** 去向恰是五种(ADR-0332 决定一)。拦截、退运、服务终止会改变包裹走向,按强调档位画;继续按中性档位。 */
export const directionOptions: readonly DirectionOption[] = [
  { id: 'CONTINUE', label: '继续运送', variant: 'secondary' },
  { id: 'INTERCEPT', label: '拦截', variant: 'default' },
  { id: 'REDIRECT', label: '改送', variant: 'default' },
  { id: 'RETURN', label: '退运', variant: 'default' },
  { id: 'TERMINATE_SERVICE', label: '终止服务', variant: 'danger' },
];

export function directionLabel(direction: string): string {
  return directionOptions.find((option) => option.id === direction)?.label ?? direction;
}

/**
 * 运单详情上一件包裹「客户要停，货现在怎么办」那一句；没申请停运、也没处置过答 null。时刻怎么写由调用处给。
 * 客服接电话时只开运单详情：这一句不在，退运中的货在详情上看起来照常在走。
 */
export function parcelStopLineOf(
  parcel: { stopRequestedAt?: string; disposition?: { direction: string; version: number; decidedAt: string } },
  at: (instant: string) => string,
): string | null {
  const asked = parcel.stopRequestedAt ? `客户 ${at(parcel.stopRequestedAt)} 要停` : '';
  if (parcel.disposition) {
    const decided = `已定${directionLabel(parcel.disposition.direction)}（第 ${parcel.disposition.version} 次决定 · ${at(parcel.disposition.decidedAt)}）`;
    return asked ? `${asked}；${decided}` : decided;
  }
  return asked ? `${asked}，货已经收寄，等着定去向` : null;
}

// 对象所有者按它在运营里的岗位称呼:线路、网点、运输。
const ownerLabels: Record<string, string> = {
  NETWORK_ROUTING: '线路',
  NODE_OPERATIONS: '网点',
  TRANSPORT_FULFILLMENT: '运输',
};
export function ownerLabel(owner: string): string {
  return ownerLabels[owner] ?? owner;
}

const actionLabels: Record<string, string> = {
  HOLD_AT_CONTROL: '在网点扣件',
  HOLD_ONWARD_MOVEMENT: '暂停继续运送',
  REPLAN_TO_ALTERNATE_DESTINATION: '改线到新目的地',
  START_ALTERNATE_JOURNEY: '按新目的地发运',
  PLAN_RETURN_ROUTE: '规划退运路线',
  LOAD_FOR_RETURN: '退运装车',
  START_RETURN_JOURNEY: '退运发车',
  RELEASE_UNCONSUMED_PLAN: '取消未用的线路计划',
};
export function actionLabel(action: string): string {
  return actionLabels[action] ?? action;
}

// 请求为什么在等处置(ports.PostIntakeDispositionRequestOrigin 的字符串)。
const originLabels: Record<string, string> = {
  BOUNDARY_CROSSED_AT_REQUEST: '申请取消时货已收寄',
  CANCELLATION_NOT_UPHELD: '先前的取消被认定无效',
};
export function originLabel(origin: string): string {
  return originLabels[origin] ?? origin;
}

export function requestKeyOf(row: PostIntakeDispositionRequestRow): string {
  return `${row.parcelId}#${row.requestKey}`;
}

// 请求方有两种写法:「主体种类:标识」(如 CUSTOMER_ACCOUNT:SYN-ACCOUNT-01),屏上按种类称呼、标识照显;
// 客服代录时是操作者的「发行方#sub」,前面可能带着「OPERATOR_ON_BEHALF:」;登了姓名示姓名——sub 是登录系统发的一串码,客服认不出是谁。
const requesterKindLabels: Record<string, string> = { CUSTOMER_ACCOUNT: '客户', OPERATOR: '操作员' };
export function requesterLabel(ref: string, names: OperatorNames = noOperatorNames): string {
  if (ref.includes('#')) return `代录 ${operatorLabel(ref.replace(/^OPERATOR_ON_BEHALF:/, ''), names) ?? shortPrincipalRef(ref)}`;
  const at = ref.indexOf(':');
  if (at < 0) return shortPrincipalRef(ref);
  const kind = requesterKindLabels[ref.slice(0, at)];
  return kind ? `${kind} ${ref.slice(at + 1)}` : shortPrincipalRef(ref);
}

/** 链上一份决定在屏上的一行:第几次、去向(改送带目的地)、何时、谁、为什么。 */
export function chainEntryLineOf(entry: PostIntakeDispositionChainEntry, names: OperatorNames = noOperatorNames): string {
  const direction = entry.destination ? `${directionLabel(entry.direction)} → ${entry.destination}` : directionLabel(entry.direction);
  const who = operatorLabel(entry.decidedBy, names) ?? entry.decidedBy;
  const origin = entry.source === 'CUSTOMER_REQUEST' ? '回应客户申请' : '运营发起';
  return `第 ${entry.version} 次 · ${direction} · ${formatInstant(entry.decidedAt)} · ${who}（${origin}）：${entry.basis}`;
}

// ---- 登记办完（处置决定之后，货真退到、服务真终止或确认丢失） ----

export interface CompletionOption {
  id: PostIntakeCompletionOutcomeKind;
  label: string;
}

const completionLabels: Record<string, string> = {
  RETURN_COMPLETED: '已退到',
  SERVICE_TERMINATED: '服务已终止（销毁、弃件等）',
  PARCEL_LOST: '货已丢失',
};
export function completionLabel(outcome: string): string {
  return completionLabels[outcome] ?? outcome;
}

/** 现行处置能收成哪几种：退运收成退到，终止服务收成终止或丢失；继续、拦截、改送没有收尾，货还要往前走。 */
export function completionOptionsOf(chain: readonly PostIntakeDispositionChainEntry[]): CompletionOption[] {
  return endingsOf(chain[chain.length - 1]?.direction ?? '').map((id) => ({ id, label: completionLabel(id) }));
}
const endingsOf = (direction: string): PostIntakeCompletionOutcomeKind[] => (direction === 'RETURN' ? ['RETURN_COMPLETED'] : direction === 'TERMINATE_SERVICE' ? ['SERVICE_TERMINATED', 'PARCEL_LOST'] : []);
/** 这个去向有没有收尾可登。 */
export const finishes = (direction: string) => endingsOf(direction).length > 0;

export function completionDraftOf(
  parcelId: string,
  chain: readonly PostIntakeDispositionChainEntry[],
  outcome: PostIntakeCompletionOutcomeKind,
  evidence: string,
  occurredAt: string,
): PostIntakeCompletionDraft {
  return { parcel: parcelId, dispositionVersion: chain[chain.length - 1]?.version ?? 0, outcome, evidence: evidence.trim(), occurredAt };
}

export function completionLineOf(entry: PostIntakeCompletionEntry, names: OperatorNames = noOperatorNames): string {
  const who = operatorLabel(entry.registeredBy, names) ?? entry.registeredBy;
  return `${completionLabel(entry.outcome)} · ${formatInstant(entry.occurredAt)} · 凭 ${entry.evidence} · ${who} 登记（按第 ${entry.dispositionVersion} 次处置）`;
}

export function manualItemKeyOf(item: PostIntakeManualItemRow): string {
  return `${item.parcelId}#${item.decisionVersion}#${item.owner}#${item.action}`;
}

const outcomeLabels: Record<string, string> = { HANDLED: '已办', UNABLE: '办不了' };
export function manualOutcomeLabel(outcome: string): string {
  return outcomeLabels[outcome] ?? outcome;
}

/** 登过结果的那一项写成一行：谁办的什么、办成没有、在哪、为什么。没登过的答空串。 */
export function itemResultLineOf(item: PostIntakeManualItemRow, names: OperatorNames = noOperatorNames, place: (code: string) => string = (code) => code): string {
  if (!item.result) return '';
  const { outcome, note, node, handledBy, handledAt } = item.result;
  const by = handledBy.replace(/^OPERATOR\//, '');
  return `${ownerLabel(item.owner)}${actionLabel(item.action)}：${manualOutcomeLabel(outcome)}${node ? `，在${place(node)}` : ''} · ${formatInstant(handledAt)} · ${operatorLabel(by, names) ?? shortPrincipalRef(by)}：${note}`;
}

/** 「办好了」那一格要不要选网点、能选哪些、为什么登不了。判据与登记口同一份:后端照样核,这里先不让人白填。 */
export interface ManualNodeChoice {
  label: string;
  /** 能选的网点:货此刻所在的,或在决定之后才离开的。册上没有控制记录时为空,由人填。 */
  options: string[];
  /** 册上没有这件货的控制记录:核不了,按报的记。 */
  unknown: boolean;
  /** 货不在任何说得通的网点:「已办」登不了,只能登「办不了」。 */
  blocked?: string;
}

export function manualNodeChoiceOf(item: PostIntakeManualItemRow, nodeLabel: (code: string) => string): ManualNodeChoice | null {
  if (!item.nodeQuestion) return null;
  const decidedAt = Date.parse(item.decidedAt);
  const present = item.whereabouts.filter((stay) => !stay.leftAt);
  if (item.nodeQuestion === 'DEPARTS_FROM') {
    // 货在路上时没有起运网点可报。
    if (present.length === 0) return null;
    return { label: '从哪个网点起运', options: uniqueNodes(present), unknown: false };
  }
  const label = '在哪个网点办的';
  if (item.whereabouts.length === 0) return { label, options: [], unknown: true };
  const reachable = item.whereabouts.filter((stay) => !stay.leftAt || Date.parse(stay.leftAt) >= decidedAt);
  if (reachable.length > 0) return { label, options: uniqueNodes(reachable), unknown: false };
  const last = item.whereabouts[0];
  return {
    label,
    options: [],
    unknown: false,
    blocked: `做决定之前货就离开了${nodeLabel(last.node)}，这件事在网点办不成：请登「办不了」并写明原因。`,
  };
}

function uniqueNodes(stays: readonly { node: string }[]): string[] {
  return [...new Set(stays.map((stay) => stay.node))];
}

/** 货在哪,一句话摆在事项下面:登之前先看见。 */
export function whereaboutsText(item: PostIntakeManualItemRow, nodeLabel: (code: string) => string): string {
  if (item.whereabouts.length === 0) return '货在哪：网点作业没有这件货的记录';
  // 册上最近的在前,连先前待过的网点也带着:还在哪个网点就说哪个,都离开了只说最后离开的。
  const present = item.whereabouts.filter((stay) => !stay.leftAt);
  return `货在哪：${(present.length > 0 ? present : item.whereabouts.slice(0, 1))
    .map((stay) =>
      stay.leftAt ? `${formatInstant(stay.leftAt)} 离开${nodeLabel(stay.node)}，在路上或已交承运商` : `${nodeLabel(stay.node)}（${formatInstant(stay.since)} 起）`,
    )
    .join('；')}`;
}

/** 登「已办」时网点这一格挡不挡得住提交。 */
export function manualNodeBlockedReason(choice: ManualNodeChoice | null, outcome: ManualItemOutcome, node: string): string | undefined {
  if (outcome !== 'HANDLED' || !choice) return undefined;
  if (choice.blocked) return choice.blocked;
  // 清单重读之后能选的网点会变,先前选的那个不在里面就等于没选:下拉里已经看不见它了。
  const chosen = choice.unknown ? node.trim() !== '' : choice.options.includes(node);
  return !chosen ? `请选${choice.label}。` : undefined;
}

export function manualResultDraftOf(
  item: PostIntakeManualItemRow,
  outcome: ManualItemOutcome,
  note: string,
  node = '',
): PostIntakeManualItemResultDraft {
  return {
    ...(outcome === 'HANDLED' && item.nodeQuestion && node.trim() !== '' ? { node: node.trim() } : {}),
    parcel: item.parcelId,
    decisionVersion: item.decisionVersion,
    owner: item.owner,
    action: item.action,
    outcome,
    note: note.trim(),
  };
}
