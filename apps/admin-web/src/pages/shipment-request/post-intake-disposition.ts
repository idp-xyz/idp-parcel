import type { ModuleInfo } from '../../navigation';
import type { TemplateViewState } from '../../templates/state-slot';
import type { TechnicalRow } from '../../components/TechnicalDetails';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { labelFor } from '../../vocabulary/status';
import {
  type ApiResult,
  type ManualItemOutcome,
  type PostIntakeCompletionDraft,
  type PostIntakeCompletionEntry,
  type PostIntakeCompletionOutcomeKind,
  type PostIntakeCompletionResponseBody,
  type PostIntakeDirection,
  type PostIntakeDispositionChainEntry,
  type PostIntakeDispositionDecisionDraft,
  type PostIntakeDispositionDecisionResponseBody,
  type PostIntakeDispositionRequestRow,
  type PostIntakeDispositionRequestsResponseBody,
  type PostIntakeManualItemResultDraft,
  type PostIntakeManualItemResultResponseBody,
  type PostIntakeManualItemRow,
  type PostIntakeManualItemsResponseBody,
} from './api';
import { shortPrincipalRef } from '../../components/principal-ref';
import { noOperatorNames, operatorLabel, type OperatorNames } from '../operator-access/operator-names';
import { parcelNoOf } from './ref-no';
import { commandNoteOf, type OperatorNote } from './words';

export type { OperatorNote };

// 货物处置页(UC-PS-006 的收寄后服务处置决定;ADR-0332、ADR-0341)的呈现逻辑,与页面组件分开住:
// 这一层没有 React,测试能直接钉去向集、草案形状、各格结果与空态措辞。
// 屏上说运营的话:「待办事项」是领域里的「待人工处理项」,「第 N 次决定」是决定链的版本号;
// 响应里的码与版本号一律收进技术详情,不嵌进正文。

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
  return asked ? `${asked}，货已收寄，等「运单 › 货物处置」定去向` : null;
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

// ---- 待决请求 ----

export function requestKeyOf(row: PostIntakeDispositionRequestRow): string {
  return `${row.parcelId}#${row.requestKey}`;
}

export interface RequestQueueRow {
  id: string;
  /** 屏上的包裹号(去前缀);整串在 parcelId 上。 */
  title: string;
  parcelId: string;
  subtitle: string;
  statusText: string;
  meta: string;
}

/** 决定链版本的屏上说法:0 是还没决定过,N 是已决定 N 次。 */
export function decisionCountText(version: number): string {
  return version === 0 ? '尚未处置' : `已处置 ${version} 次`;
}

export function requestQueueRowOf(row: PostIntakeDispositionRequestRow): RequestQueueRow {
  return {
    id: requestKeyOf(row),
    title: parcelNoOf(row.parcelId),
    parcelId: row.parcelId,
    subtitle: row.reason ? `${originLabel(row.origin)} · ${row.reason}` : originLabel(row.origin),
    statusText: decisionCountText(row.currentVersion),
    meta: formatInstant(row.recordedAt),
  };
}

/** 请求上为空的字段说「当时没有记下」,不说没有请求方。 */
const notPreserved = '当时没有记下';

// 请求方有两种写法:「主体种类:标识」(如 CUSTOMER_ACCOUNT:SYN-ACCOUNT-01),屏上按种类称呼、标识照显;
// 客服代录时是操作者的「发行方#sub」,登了姓名示姓名——sub 是登录系统发的一串码,客服认不出是谁。
const requesterKindLabels: Record<string, string> = { CUSTOMER_ACCOUNT: '客户', OPERATOR: '操作员' };
export function requesterLabel(ref: string, names: OperatorNames = noOperatorNames): string {
  if (ref.includes('#')) return `代录 ${operatorLabel(ref, names) ?? shortPrincipalRef(ref)}`;
  const at = ref.indexOf(':');
  if (at < 0) return shortPrincipalRef(ref);
  const kind = requesterKindLabels[ref.slice(0, at)];
  return kind ? `${kind} ${ref.slice(at + 1)}` : shortPrincipalRef(ref);
}

export interface RequestDetailRow {
  label: string;
  value: string;
  mono?: boolean;
  title?: string;
}

/** 右栏的业务行:号、为什么等处置、谁提的、原因、时间。 */
export function requestDetailRows(row: PostIntakeDispositionRequestRow, names: OperatorNames = noOperatorNames): RequestDetailRow[] {
  return [
    { label: '包裹号', value: parcelNoOf(row.parcelId), mono: true, title: row.parcelId },
    { label: '为什么等处置', value: originLabel(row.origin) },
    { label: '请求方', value: row.requester ? requesterLabel(row.requester, names) : notPreserved, title: row.requester || undefined },
    { label: '原因', value: row.reason || notPreserved },
    { label: '请求时间', value: row.requestedAt ? formatInstant(row.requestedAt) : notPreserved },
    { label: '登记时间', value: formatInstant(row.recordedAt) },
    { label: '处置记录', value: decisionCountText(row.currentVersion) },
  ];
}

/** 右栏折叠区:整串标识、请求键、授权与边界引用,排查与对协议时才用。 */
export function requestTechnicalRows(row: PostIntakeDispositionRequestRow): TechnicalRow[] {
  return [
    { label: '包裹标识', value: row.parcelId },
    { label: '请求键', value: row.requestKey },
    { label: '来源', value: row.origin },
    { label: '授权', value: row.authority ?? '' },
    { label: '取消边界前', value: row.intakeBefore ?? '' },
    { label: '取消记录', value: row.cancellation ?? '' },
    { label: '决定链尾版本', value: String(row.currentVersion) },
  ];
}

/** 等回应的全部票数,不随翻页变;一页之外还有多少由翻页条说。 */
export function requestSummaryText(body: PostIntakeDispositionRequestsResponseBody): string {
  return `待处置 ${body.pendingCount} 票`;
}

export const requestQueueEmptyState = {
  title: '没有等待处置的运单',
  description: '客户在货物收寄之后申请停止运送,这里才会出现待处置的运单;现在没有积压。',
} as const;

/** narrowed 同 catalogueViewState:为真时零行留在就绪态,不说「没有积压」。 */
export function requestQueueViewState(
  answer: ApiResult<PostIntakeDispositionRequestsResponseBody> | null,
  retry: () => void,
  module: ModuleInfo,
  narrowed = false,
): TemplateViewState {
  const count = answer?.kind === 'outcome' ? answer.body.requests.length : 0;
  return catalogueViewState(answer, count, retry, {
    module,
    endpoint: 'GET /post-intake-disposition-requests',
    emptyTitle: requestQueueEmptyState.title,
    emptyDescription: requestQueueEmptyState.description,
    narrowed,
  });
}

// ---- 收寄后服务处置决定 ----

/** 改送必须带目的地,别的去向不带(与服务端 PostIntakeDispositionShapeError 同口径,前端只提前说清)。 */
export function directionBlockedReason(direction: PostIntakeDirection, destination: string): string | undefined {
  if (direction === 'REDIRECT' && destination.trim() === '') return '选「改送」要先填新目的地。';
  return undefined;
}

/** 草案:回应一份请求,前一版本取该请求带出的链尾版本(没决定过为 0)。决定人由服务端从认证翻译,不在这里。 */
export function decisionDraftOf(
  row: PostIntakeDispositionRequestRow,
  direction: PostIntakeDirection,
  basis: string,
  destination: string,
): PostIntakeDispositionDecisionDraft {
  const draft: PostIntakeDispositionDecisionDraft = {
    parcel: row.parcelId,
    supersedes: row.currentVersion,
    direction,
    requestKey: row.requestKey,
    basis: basis.trim(),
  };
  if (direction === 'REDIRECT') draft.destination = destination.trim();
  return draft;
}

// ---- 改处置(按包裹号读出决定链,再做一次运营发起的决定) ----

/** 链上一份决定在屏上的一行:第几次、去向(改送带目的地)、何时、谁、为什么。 */
export function chainEntryLineOf(entry: PostIntakeDispositionChainEntry, names: OperatorNames = noOperatorNames): string {
  const direction = entry.destination ? `${directionLabel(entry.direction)} → ${entry.destination}` : directionLabel(entry.direction);
  const who = operatorLabel(entry.decidedBy, names) ?? entry.decidedBy;
  const origin = entry.source === 'CUSTOMER_REQUEST' ? '回应客户申请' : '运营发起';
  return `第 ${entry.version} 次 · ${direction} · ${formatInstant(entry.decidedAt)} · ${who}(${origin}):${entry.basis}`;
}

/**
 * 改去向的草案:不带请求键,服务端据此记成运营发起;取代链尾那一份。链是空的就是首份(取代 0)——
 * 还没收寄、没人申请停运的包裹服务端会答「不走货物处置」。
 */
export function redecisionDraftOf(
  parcelId: string,
  chain: readonly PostIntakeDispositionChainEntry[],
  direction: PostIntakeDirection,
  basis: string,
  destination: string,
): PostIntakeDispositionDecisionDraft {
  const head = chain.reduce((latest, entry) => Math.max(latest, entry.version), 0);
  const draft: PostIntakeDispositionDecisionDraft = { parcel: parcelId, supersedes: head, direction, basis: basis.trim() };
  if (direction === 'REDIRECT') draft.destination = destination.trim();
  return draft;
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
  const current = chain[chain.length - 1];
  const kinds: PostIntakeCompletionOutcomeKind[] =
    current?.direction === 'RETURN' ? ['RETURN_COMPLETED'] : current?.direction === 'TERMINATE_SERVICE' ? ['SERVICE_TERMINATED', 'PARCEL_LOST'] : [];
  return kinds.map((id) => ({ id, label: completionLabel(id) }));
}

export function completionBlockedReason(evidence: string, occurredAt: string | null): string | undefined {
  if (evidence.trim() === '') return '先填凭哪份原件。';
  if (occurredAt === null) return '先填哪天办完的。';
  return undefined;
}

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

function completionOutcomeText(body: PostIntakeCompletionResponseBody): string {
  switch (body.outcome) {
    case 'COMPLETION_REGISTERED':
      return '已登记，这件货到了终局；收不收费、收多少按计费规则结。';
    case 'COMPLETION_CORRECTED':
      return '已按这次登的结果、原件与时间更正，前一次登记留着。';
    case 'ALREADY_REGISTERED':
      return '同样的收尾先前已经登过，没有再记。';
    case 'NO_DISPOSITION':
      return '这件货没有处置决定，先定去向再登记办完。';
    case 'DISPOSITION_MOVED':
      return '你查看之后处置又改过，这次没有记。重新查一次处置记录再登。';
    case 'OUTCOME_DOES_NOT_FIT_DISPOSITION':
      return '这个结果和现行处置对不上，这次没有记。比如退运途中丢了，先把处置改成终止服务，再登丢失。';
    case 'OCCURRENCE_TIME_NOT_ACCEPTED':
      return '办完的时间不对：不能晚于现在，退到的时间也不能早于退运决定。';
    case 'FINAL_OUTCOME_STANDS':
      return `这件货已经有终局${body.final ? `（${labelFor(body.final.outcome)}）` : ''}，这次没有记。签收是登错的，先在运输班次的「手工登记 › 撤销签收」撤销它。`;
    case 'FINAL_RULE_UNCONFIGURED':
      return '未配置：这票货用的接单规则包没有登记终局规则，包裹到不了终局，这次没有记。请配置员在规则包里登记。';
    case 'FINAL_RULE_NOT_DECLARED':
      return '未配置：这票货用的接单规则包没有写明这种结果算不算终局，这次没有记。请配置员在规则包的终局规则里补上这一种。';
    default:
      return '已处理，结果见技术详情。';
  }
}

export function completionNoteOf(answer: ApiResult<PostIntakeCompletionResponseBody>): OperatorNote {
  return commandNoteOf('登记办完', answer, completionOutcomeText, (body) => body.outcome);
}

export const REQUEST_NOT_VISIBLE = 'POST_INTAKE_DISPOSITION_REQUEST_NOT_VISIBLE';
export const MANUAL_ITEM_NOT_VISIBLE = 'POST_INTAKE_MANUAL_ITEM_NOT_VISIBLE';

/** 本页认得的两种 4xx:册上已没有这一笔(统一不可见),与先被登记成了另一个结果(409)。 */
const notVisibleProblem = (label: string, notVisibleCode: string) => (problem: { status: number; code: string }): string | undefined => {
  if (problem.code === notVisibleCode) return `「${label}」没有执行:清单上已经没有这一笔,可能刚被别人处理了。请刷新清单再看。`;
  if (problem.code === 'GOODS_ELSEWHERE') return `「${label}」没有写入:货不在你报的那个网点。已刷新,看清货在哪再登;办不了就登「办不了」。`;
  if (problem.code === 'NODE_NOT_STATED') return `「${label}」没有写入:要选在哪个网点办的。`;
  if (problem.status === 409) return `「${label}」没有写入:这一项刚被别人登记成了另一个结果。已刷新,以现在显示的结果为准。`;
  return undefined;
};

/** 每一格 outcome 都是形成了的业务答案(ADR-0022),按词表呈现,不画成故障。 */
function decisionOutcomeText(label: string, body: PostIntakeDispositionDecisionResponseBody): string {
  const decision = body.decision;
  const owners = decision
    ? decision.ownerRequests.map((request) => `${ownerLabel(request.owner)}:${actionLabel(request.action)}`).join('、')
    : '';
  const which = decision ? `(第 ${decision.version} 次,${directionLabel(decision.direction)})` : '';
  switch (body.outcome) {
    case 'DECIDED':
      return `已决定${which}。已通知各岗位去办:${owners || '无'}。需要人工办的事项见下方「待办事项」。`;
    case 'ALREADY_DECIDED':
      return `同样的决定此前已经做过${which},这次没有再记。`;
    case 'PREDECESSOR_MOVED':
      return `在你看到之后,这票货已被别人处置过${which},这次没有记。请刷新清单,按最新一次决定再定。`;
    case 'BOUNDARY_NOT_CROSSED':
      return '这票货还没收寄,不走货物处置,这次没有记;要停请走「取消运单」。';
    case 'FINAL_OUTCOME_STANDS':
      return `这票货已经有终局结果(签收、取消等)${body.finalBasis ? `,依据 ${body.finalBasis}` : ''},货物处置改不了它,这次没有记。`;
    case 'REQUEST_ALREADY_ANSWERED':
      return `这份请求已被别的决定回应过${which},这次没有记。`;
    default:
      return `「${label}」已处理,结果见技术详情。`;
  }
}

export function decisionNoteOf(label: string, answer: ApiResult<PostIntakeDispositionDecisionResponseBody>): OperatorNote {
  return commandNoteOf(label, answer, (body) => decisionOutcomeText(label, body), (body) => body.outcome, notVisibleProblem(label, REQUEST_NOT_VISIBLE));
}

/** 决定落下(DECIDED)或已有同样的决定后,这份请求不再等回应,清单要重读;其余各格清单不变。 */
export function decisionClearsRequest(answer: ApiResult<PostIntakeDispositionDecisionResponseBody>): boolean {
  if (answer.kind !== 'outcome') return false;
  return answer.body.outcome === 'DECIDED' || answer.body.outcome === 'ALREADY_DECIDED' || answer.body.outcome === 'REQUEST_ALREADY_ANSWERED';
}

// ---- 待办事项(待人工处理项) ----

export function manualItemKeyOf(item: PostIntakeManualItemRow): string {
  return `${item.parcelId}#${item.decisionVersion}#${item.owner}#${item.action}`;
}

export interface ManualItemLine {
  id: string;
  /** 屏上的包裹号(去前缀)。 */
  parcelNo: string;
  parcelId: string;
  /** 要办的事,如「网点:在网点扣件」。 */
  task: string;
  /** 来自哪一次决定,如「第 1 次决定(拦截 → 某地)」。 */
  decisionText: string;
  decidedAt: string;
  superseded: boolean;
  supersededText: string;
  resultText: string;
  /** 结果行里处理人是短名，悬停给带全文的那一份。 */
  resultTitle: string;
  technical: TechnicalRow[];
}

const outcomeLabels: Record<string, string> = { HANDLED: '已办', UNABLE: '办不了' };
export function manualOutcomeLabel(outcome: string): string {
  return outcomeLabels[outcome] ?? outcome;
}

export function manualItemLineOf(item: PostIntakeManualItemRow): ManualItemLine {
  const destination = item.destination ? ` → ${item.destination}` : '';
  return {
    id: manualItemKeyOf(item),
    parcelNo: parcelNoOf(item.parcelId),
    parcelId: item.parcelId,
    task: `${ownerLabel(item.owner)}:${actionLabel(item.action)}`,
    decisionText: `第 ${item.decisionVersion} 次决定(${directionLabel(item.direction)}${destination})`,
    decidedAt: formatInstant(item.decidedAt),
    superseded: item.supersededByLaterDecision,
    // 项不因被取代而消失:办之前先看最新决定说了什么(ADR-0341)。
    supersededText: item.supersededByLaterDecision
      ? `之后又做过决定(现在是第 ${item.currentVersion} 次),办之前先看最新一次决定怎么说`
      : '',
    resultText: item.result
      ? `${manualOutcomeLabel(item.result.outcome)} · ${item.result.note} · ${shortPrincipalRef(item.result.handledBy)} · ${formatInstant(item.result.handledAt)}`
      : '',
    resultTitle: item.result ? `处理人 ${item.result.handledBy}` : '',
    technical: [
      { label: '包裹标识', value: item.parcelId },
      { label: '所有者', value: item.owner },
      { label: '动作', value: item.action },
      { label: '决定版本', value: String(item.decisionVersion) },
      { label: '链尾版本', value: String(item.currentVersion) },
    ],
  };
}

export const manualOutcomeOptions: readonly { id: ManualItemOutcome; label: string }[] = [
  { id: 'HANDLED', label: '已办' },
  { id: 'UNABLE', label: '办不了' },
];

/** 说明必填:做了什么,或为什么办不了。办不了也是承接结果,当前控制责任不因此消失。 */
export function manualResultBlockedReason(note: string): string | undefined {
  return note.trim() === '' ? '请写一句说明:做了什么,或为什么办不了。' : undefined;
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
    blocked: `做决定之前货就离开了${nodeLabel(last.node)},这件事在网点办不成:请登「办不了」并写明原因。`,
  };
}

function uniqueNodes(stays: readonly { node: string }[]): string[] {
  return [...new Set(stays.map((stay) => stay.node))];
}

/** 货在哪,一句话摆在事项下面:登之前先看见。 */
export function whereaboutsText(item: PostIntakeManualItemRow, nodeLabel: (code: string) => string): string {
  if (item.whereabouts.length === 0) return '货在哪:网点作业没有这件货的记录';
  // 册上最近的在前,连先前待过的网点也带着:还在哪个网点就说哪个,都离开了只说最后离开的。
  const present = item.whereabouts.filter((stay) => !stay.leftAt);
  return `货在哪:${(present.length > 0 ? present : item.whereabouts.slice(0, 1))
    .map((stay) =>
      stay.leftAt ? `${formatInstant(stay.leftAt)} 离开${nodeLabel(stay.node)},在路上或已交承运商` : `${nodeLabel(stay.node)}(${formatInstant(stay.since)} 起)`,
    )
    .join(';')}`;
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

export function manualResultNoteOf(label: string, answer: ApiResult<PostIntakeManualItemResultResponseBody>): OperatorNote {
  return commandNoteOf(
    label,
    answer,
    (body, status) => {
      const result = body.item?.result;
      const now = result ? `现在的结果:${manualOutcomeLabel(result.outcome)}(${result.note})` : '';
      if (status === 201) return `已登记。${now}`;
      return `这一项此前已登记过同样的结果,这次没有再记。${now}`;
    },
    (body) => body.outcome,
    notVisibleProblem(label, MANUAL_ITEM_NOT_VISIBLE),
  );
}

/** 待登记清单报全部未登记的项数,不随翻页变,一页之外还有多少由翻页条说;按包裹读回是那件包裹名下的全部项。 */
export function manualSummaryText(body: PostIntakeManualItemsResponseBody, parcel?: string): string {
  if (parcel) return `包裹 ${parcelNoOf(parcel)} 共 ${body.items.length} 项,其中 ${body.pendingCount} 项还没登记结果`;
  return `待办 ${body.pendingCount} 项`;
}

export const manualItemsEmptyState = {
  pending: '现在没有待办事项。处置决定里系统办不了、要人去办的事(如在网点扣件、规划退运路线)才会列在这里。',
  // 翻过第一页答出零行:这一页上的都登记掉了,前面几页可能还有,不能说「现在没有待办」。
  pastFirstPage: '这一页往后没有待办了,往前翻看看。',
  readback: '这票货没有待办事项。',
} as const;
