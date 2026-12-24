// 运单页「要办的事」：哪几队、各在等谁、一行停在哪、该怎么办。纯函数，node:test 直接钉；取数与摆放在页面里。
//
// 列表、右栏和右键说的是同一件事，都照这里的 Duty 写，不各写一份。

import { waitText } from '../my-work/work-queues';
import { postIntakeDispositionDecision, postIntakeManualItemDecision, shipmentRecordOnBehalfDecision } from '../operator-grants';
import { refPageHash } from '../party/ref-links';
import type { StalledObjectRecord } from './stalled-goods-api';
import { stalledKindText, stalledObjectText, stalledObjectTurn } from './stalled-goods';
import { noOperatorNames, operatorLabel, operatorOfEvidence, type OperatorNames } from '../operator-access/operator-names';
import { formatInstant } from '../moment';
import { labelFor } from '../../vocabulary/status';
import { restrictedItemText } from './financial-control';
import type {
  AcceptanceReviewQueueEntry,
  AuthorizedDispositionQueueEntry,
  CancellationOrderConflictRow,
  ControlReleaseRefusalRow,
  ParcelShipmentRef,
  PostIntakeDispositionRequestRow,
  PostIntakeManualItemRow,
  RecordedJudgmentsRecord,
  ShipmentRequestSummary,
  TaskDispositionRecord,
} from './api';
import { refusalKeyOf } from './control-release-refusals';
import { actionLabel, directionLabel, manualItemKeyOf, originLabel, ownerLabel, requesterLabel, requestKeyOf } from './post-intake-disposition';
import type { ShipmentTask } from './shipment-address';
import { stalledCauseText, type StalledAcceptanceEntry } from './stalled-acceptance';
import { settlementReasonOf } from './stall-reasons';

/** 每一队：胶囊上怎么写、为什么在这里、空了怎么说、谁能办。 */
/** 件数没读到时只写这一队叫什么：写成 0 就成了没有。 */
export const taskLabel = (task: ShipmentTask, count: number | null) => (count === null ? taskWords[task].text(0).replace(/^0 [票件笔]/, '') : taskWords[task].text(count));

export const taskWords: Record<ShipmentTask, { text: (count: number) => string; why: string; none: string; decisions: readonly string[]; endpoint: string }> = {
  review: {
    text: (n) => `${n} 票等人复核`,
    why: '规则要求人看过才能受理。看过以后记一笔，系统接着判断；确定不能受理的直接拒绝',
    none: '没有等人复核的运单',
    decisions: ['MANUAL_REVIEW_COMPLETION', 'ACTIVE_REJECTION'],
    endpoint: 'GET /acceptance-review-queue',
  },
  restricted: {
    text: (n) => `${n} 票付款检查没过`,
    why: '预付的钱不够、信用超了额度这一类。由有权的人定：拒绝，还是让客户补',
    none: '没有付款检查没过、等人定的运单',
    decisions: ['AUTHORIZED_DISPOSITION'],
    endpoint: 'GET /authorized-disposition-queue',
  },
  stalled: {
    text: (n) => `${n} 票受理没跑起来`,
    why: '提交以后没有结果，也没在等谁。系统每十分钟自动再试一次；缺的东西补上了，可以点「重新受理」马上重跑',
    none: '没有受理没跑起来的运单',
    decisions: ['MANUAL_REVIEW_COMPLETION'],
    endpoint: 'GET /stalled-acceptance-queue',
  },
  supplement: {
    text: (n) => `${n} 票等客户补资料`,
    why: '客户把缺的资料补来，照他的原件替他填上，系统重新判断。因为付款检查没过在等的，钱到账以后也从这里请系统重判',
    none: '没有等客户补资料的运单',
    decisions: [shipmentRecordOnBehalfDecision],
    endpoint: 'GET /shipment-request-views?waitingOn=CUSTOMER_SUPPLEMENT',
  },
  registration: {
    text: (n) => `${n} 票缺登记`,
    why: '缺的是我们这边的配置，不用找客户。登上以后系统接着办',
    none: '没有因为缺登记停下的运单',
    decisions: [],
    endpoint: 'GET /shipment-request-views?waitingOn=OPERATOR_REGISTRATION',
  },
  stop: {
    text: (n) => `${n} 件客户要停`,
    why: '货已经收寄，取消不了。定它继续送、拦下、改送、退运还是终止',
    none: '没有客户要停、等着定去向的货',
    decisions: [postIntakeDispositionDecision],
    endpoint: 'GET /post-intake-disposition-requests',
  },
  items: {
    text: (n) => `${n} 件处置等人去办`,
    why: '去向定了，还有要人动手的：在网点扣件、规划退运路线、退运装车。办完登一笔',
    none: '没有等人去办的处置',
    decisions: [postIntakeManualItemDecision],
    endpoint: 'GET /post-intake-disposition-manual-items',
  },
  conflict: {
    text: (n) => `${n} 件取消和收寄撞了`,
    why: '取消成立以后才传来收寄的记录，时间却在取消之前。定哪一头算数',
    none: '没有取消和收寄撞了先后的货',
    decisions: ['CANCELLATION_ORDER_CONFLICT_RESOLUTION'],
    endpoint: 'GET /cancellation-order-conflicts',
  },
  goods: {
    text: (n) => `${n} 件停在路上`,
    why: '承运商满三天没有动静、过了派送时间没签收、末端接了货却没建起派送任务',
    none: '没有停在路上的货',
    decisions: ['MANUAL_TRANSPORT_FACT_ENTRY', 'DISPATCH_TASK_REGISTRATION'],
    endpoint: 'GET /stalled-transport-objects',
  },
  release: {
    text: (n) => `${n} 笔占着的钱没放`,
    why: '运单撤回、拒绝以后，占着的余额或额度结算那边没放掉',
    none: '没有占着没放的钱',
    decisions: ['CONTROL_RELEASE_REFUSAL_HANDLING'],
    endpoint: 'GET /control-release-refusals',
  },
};

// ── 要办的一件事 ──
/** 复核时要对着看的：没受理的那几样判断，读运单时一并带回。 */
export type Duty =
  | { kind: 'review'; row: AcceptanceReviewQueueEntry; judgments?: RecordedJudgmentsRecord }
  | { kind: 'restricted'; row: AuthorizedDispositionQueueEntry }
  | { kind: 'stalled'; row: StalledAcceptanceEntry }
  | { kind: 'supplement'; row: ShipmentRequestSummary; /** 付款检查没过，有权的人定了让客户补的那一份。 */ disposed?: TaskDispositionRecord }
  | { kind: 'registration'; row: ShipmentRequestSummary }
  | { kind: 'release'; row: ControlReleaseRefusalRow }
  | { kind: 'stop'; row: PostIntakeDispositionRequestRow }
  | { kind: 'items'; row: PostIntakeManualItemRow }
  | { kind: 'conflict'; row: CancellationOrderConflictRow }
  | { kind: 'goods'; row: StalledObjectRecord; shipment?: ParcelShipmentRef };

/** 登一笔的那几张表单。说得出是哪一件事的带上它，从运单上直接开的带委托标识，填之前再读这一票。 */
export type ShipmentForm =
  | { kind: 'reviewed'; row: ShipmentRequestSummary }
  | { kind: 'reject'; row: ShipmentRequestSummary }
  | { kind: 'restricted'; row: AuthorizedDispositionQueueEntry }
  | { kind: 'rerun'; row: StalledAcceptanceEntry }
  | { kind: 'release'; row: ControlReleaseRefusalRow }
  | { kind: 'direction'; rows: readonly PostIntakeDispositionRequestRow[] }
  | { kind: 'redirect'; parcelId: string }
  | { kind: 'complete'; parcelId: string }
  | { kind: 'item'; row: PostIntakeManualItemRow }
  | { kind: 'conflict'; row: CancellationOrderConflictRow }
  | { kind: 'withdraw' | 'cancel' | 'supplement'; shipmentRequestId: string };

export interface DutyAction {
  label: string;
  title: string;
  /** 平时该先办的那一枚。 */
  main?: boolean;
  /** 要持的决定种类；没有这一条的谁都能去。 */
  decision?: string;
  form?: ShipmentForm;
  hash?: string;
  /** 就在这一票的详情里办。 */
  open?: boolean;
}

export interface DutyNames {
  party: (code: string) => string;
  place: (code: string) => string;
}

export const dutyKey = (duty: Duty): string => {
  switch (duty.kind) {
    case 'release':
      return refusalKeyOf(duty.row);
    case 'stop':
      return requestKeyOf(duty.row);
    case 'items':
      return manualItemKeyOf(duty.row);
    case 'conflict':
      return [duty.row.parcelId, duty.row.boundaryKind, duty.row.boundaryRef, duty.row.cancellation].join('#');
    case 'goods':
      return [duty.row.kind, duty.row.task ?? duty.row.segment ?? '', duty.row.object].join('/');
    default:
      return duty.row.shipmentRequestId;
  }
};

/** 说的是哪一票。停在路上的集运单元、看不见的包裹认不出运单。 */
export const dutyShipment = (duty: Duty): ParcelShipmentRef => (duty.kind === 'goods' ? (duty.shipment ?? {}) : duty.row);

/** 没受理的几队，那一行就是运单本身；别的事只带得出运单号。 */
export const dutyRequest = (duty: Duty): ShipmentRequestSummary | null =>
  duty.kind === 'review' || duty.kind === 'restricted' || duty.kind === 'stalled' || duty.kind === 'supplement' || duty.kind === 'registration' ? duty.row : null;

/** 说的是哪一件；整票的事答空串。 */
export function dutyParcel(duty: Duty): string {
  if (duty.kind === 'goods') return duty.row.object;
  return 'parcelId' in duty.row ? duty.row.parcelId : '';
}

/** 从什么时候起等。旧后端没答从何时等起的，拿提交的时刻垫着。 */
export function dutySince(duty: Duty): string {
  switch (duty.kind) {
    case 'review':
    case 'restricted':
    case 'stalled':
    case 'supplement':
    case 'registration':
      return duty.row.waitingSince ?? duty.row.submittedAt;
    case 'release':
    case 'stop':
      return duty.row.recordedAt;
    case 'items':
      return duty.row.decidedAt;
    case 'conflict':
      return duty.row.detectedAt;
    case 'goods':
      return duty.row.since;
  }
}

/** 等了多久；时刻读不懂的不写。 */
export function waitedText(since: string, now: number): string {
  const at = Date.parse(since);
  return Number.isNaN(at) ? '' : waitText(Math.max(0, now - at));
}

const boundaryWords: Record<string, string> = { NETWORK_INTAKE: '收寄', CARRIER_FIRST_EFFECTIVE_PICKUP: '承运商收件' };
export const boundaryWord = (kind: string) => boundaryWords[kind] ?? '收寄';

/** 停在哪，一句话。 */
export function dutyText(duty: Duty, names: DutyNames): string {
  switch (duty.kind) {
    case 'review':
      return duty.row.reviewCompleted ? '已经复核过，系统会接着判断；过十来分钟还没有结果的，另列进「受理没跑起来」' : '规则要求人看过才能受理';
    case 'restricted':
      return duty.row.restrictedItems.length ? duty.row.restrictedItems.map(restrictedItemText).join('；') : '记录里没有一项没过的检查，数据不对，请管理员核对';
    case 'stalled':
      return duty.row.rerunRequestedAt ? ['已经请求过重新受理，等系统再跑', stalledCauseText(duty.row, '')].filter(Boolean).join('。上次停在：') : stalledCauseText(duty.row);
    case 'supplement':
      // 处理记录停在「等人定去向」，单子却在等客户：去向已经定了。
      if (duty.row.lastAttemptReason === 'AUTHORIZED_DISPOSITION_PENDING') return '付款检查没过，定了让客户补';
      // 队列里只有「等客户补」这一句，缺哪几样在运单上。
      return !duty.row.lastAttemptReason || duty.row.lastAttemptReason === 'CUSTOMER_SUPPLEMENT_PENDING' ? '缺哪几样，点开运单看' : stalledCauseText(duty.row);
    case 'registration':
      return stalledCauseText(duty.row, '等我们这边把缺的配置登上');
    case 'release': {
      const scope = duty.row.scopeRecorded ? duty.row.occupationScope : undefined;
      return scope ? `占在 ${names.party(scope.legalEntity)} 的账户 ${scope.settlementAccount}（${scope.currency}）` : '早先的记录，没记下占在哪个账户：先在结算那边放掉，再标记已处理';
    }
    case 'stop':
      return [originLabel(duty.row.origin), duty.row.reason, duty.row.currentVersion ? `已处置过 ${duty.row.currentVersion} 次` : ''].filter(Boolean).join('；');
    case 'items':
      return `${ownerLabel(duty.row.owner)}：${actionLabel(duty.row.action)}（${directionLabel(duty.row.direction)}${duty.row.destination ? ` → ${duty.row.destination}` : ''}）${duty.row.supersededByLaterDecision ? '；之后又改过去向，先看最新的' : ''}`;
    case 'conflict':
      return `${formatInstant(duty.row.cancelledAt)} 取消，${boundaryWord(duty.row.boundaryKind)}记录却写着 ${formatInstant(duty.row.boundaryAt)}`;
    case 'goods':
      return stalledObjectText(duty.row, names);
  }
}

/** 右栏那张卡的标题。 */
export function dutyTitle(duty: Duty): string {
  switch (duty.kind) {
    case 'review':
      return duty.row.reviewCompleted ? '复核过了' : '等人复核';
    case 'restricted':
      return '付款检查没过，等人定';
    case 'stalled':
      return '受理没跑起来';
    case 'supplement':
      return '等客户补资料';
    case 'registration':
      return '缺登记，等我们补上';
    case 'release':
      return '占着的钱没放掉';
    case 'stop':
      return '客户要停，等着定去向';
    case 'items':
      return `要人去办：${actionLabel(duty.row.action)}`;
    case 'conflict':
      return `取消和${boundaryWord(duty.row.boundaryKind)}撞了先后`;
    case 'goods':
      return stalledKindText[duty.row.kind] ?? '停在路上';
  }
}

/** 怎么办。先办的那一枚排头一个，列表行尾只摆它。 */
export function dutyActions(duty: Duty): DutyAction[] {
  switch (duty.kind) {
    case 'review': {
      const reject: DutyAction = { label: '拒绝', title: '确定不能受理的，直接拒绝。拒绝以后撤不回来', decision: 'ACTIVE_REJECTION', form: { kind: 'reject', row: duty.row } };
      // 复核已经记过的不能再记一次，还没决定时照样拒绝得了。
      return duty.row.reviewCompleted ? [reject] : [{ label: '看过了', title: '记下看过了、凭什么，系统接着判断能不能受理', main: true, decision: 'MANUAL_REVIEW_COMPLETION', form: { kind: 'reviewed', row: duty.row } }, reject];
    }
    case 'restricted':
      return [{ label: '定去向', title: '拒绝这一票，还是让客户补', main: true, decision: 'AUTHORIZED_DISPOSITION', form: { kind: 'restricted', row: duty.row } }];
    case 'stalled':
      return [{ label: '重新受理', title: '缺的东西补上了，让系统马上重跑', main: true, decision: 'MANUAL_REVIEW_COMPLETION', form: { kind: 'rerun', row: duty.row } }];
    case 'supplement':
      return [{ label: '补充资料', title: '客户把资料补来了，照他的原件替他填上', main: true, decision: shipmentRecordOnBehalfDecision, form: { kind: 'supplement', shipmentRequestId: duty.row.shipmentRequestId } }];
    case 'registration': {
      const code = duty.row.lastAttemptSettlementReason;
      return code && settlementReasonOf(code).priceCardSide ? [{ label: '去价格表', title: '登一张提交那天就在用的售价卡，登上以后系统接着办', main: true, hash: refPageHash('price-card') }] : [];
    }
    case 'release':
      return [{ label: '去处理', title: '核对以后放掉，或者标记已经处理过', main: true, decision: 'CONTROL_RELEASE_REFUSAL_HANDLING', form: { kind: 'release', row: duty.row } }];
    case 'stop':
      return [{ label: '定去向', title: '继续送、拦下、改送、退运还是终止', main: true, decision: postIntakeDispositionDecision, form: { kind: 'direction', rows: [duty.row] } }];
    case 'items':
      return [{ label: '登结果', title: '办好了，还是办不了', main: true, decision: postIntakeManualItemDecision, form: { kind: 'item', row: duty.row } }];
    case 'conflict':
      return [{ label: '去裁决', title: '取消不算数，还是收寄的时间有误', main: true, decision: 'CANCELLATION_ORDER_CONFLICT_RESOLUTION', form: { kind: 'conflict', row: duty.row } }];
    case 'goods': {
      const turn = stalledObjectTurn(duty.row, duty.shipment?.shipmentRequestId);
      // 派送任务没建起来的在运单上补，那里带得出地点、时间与交付条件。
      const own = duty.row.kind === 'DELIVERY_TASK_NOT_FORMED' && duty.shipment?.shipmentRequestId;
      return [own ? { label: '看缺什么', title: turn.todo, main: true, open: true } : { label: turn.label, title: turn.todo, main: true, hash: turn.hash }];
    }
  }
}

/** 看过已经记下，接着是系统判断：此刻不用谁办。拒绝照样办得了，只是不催。 */
export const awaitsSystem = (duty: Duty) => duty.kind === 'review' && duty.row.reviewCompleted;

/** 这一枚归不归我办。停在路上的登在运输那几页，持其中一种授予就去得了。 */
export function mayTake(duty: Duty, action: DutyAction, may: (decision: string) => boolean): boolean {
  if (action.decision) return may(action.decision);
  return duty.kind !== 'goods' || !!action.open || taskWords.goods.decisions.some(may);
}

/** 不归我办的，写清等谁。 */
export function dutyWaitsFor(duty: Duty): string {
  switch (duty.kind) {
    case 'registration':
      return '管配置的人登上以后，系统接着办';
    case 'goods':
      return `${stalledObjectTurn(duty.row).who}：${stalledObjectTurn(duty.row).todo}`;
    default: {
      if (awaitsSystem(duty)) return '';
      const [first] = dutyActions(duty);
      return first?.decision ? `要有「${labelFor(first.decision)}」授予的人来办` : '';
    }
  }
}

/** 之前谁动过它：复核留痕、谁请求过重跑、谁提的停。 */
export function dutyTrace(duty: Duty, operators: OperatorNames = noOperatorNames): string {
  const who = (by?: string) => (by ? (operatorLabel(operatorOfEvidence(by), operators) ?? by) : '');
  if (duty.kind === 'review' && duty.row.reviewCompleted)
    return [who(duty.row.reviewReviewer), duty.row.reviewCompletedAt ? formatInstant(duty.row.reviewCompletedAt) : '', `记下看过了${duty.row.reviewEvidence ? `：${duty.row.reviewEvidence}` : ''}`].filter(Boolean).join(' ');
  if (duty.kind === 'stalled' && duty.row.rerunRequestedAt)
    return [who(duty.row.rerunRequestedBy), formatInstant(duty.row.rerunRequestedAt), `请求重新受理${duty.row.rerunReason ? `：${duty.row.rerunReason}` : ''}`].filter(Boolean).join(' ');
  if (duty.kind === 'supplement' && duty.disposed) return `${who(duty.disposed.disposer)} ${formatInstant(duty.disposed.disposedAt)} 定的`;
  if (duty.kind === 'stop' && duty.row.requester) return `${requesterLabel(duty.row.requester, operators)} ${formatInstant(duty.row.requestedAt ?? duty.row.recordedAt)} 提的`;
  return '';
}

/** 没受理的单在列表状态那一格底下写它在等谁；已受理的不写。 */
export function waitingWord(row: Pick<ShipmentRequestSummary, 'state' | 'waitingOn' | 'waitingSince'>): string {
  if (row.state !== 'SUBMITTED' || !row.waitingSince) return '';
  switch (row.waitingOn) {
    case 'MANUAL_REVIEW':
      return '等人复核';
    case 'AUTHORIZED_DISPOSITION':
      return '付款检查没过';
    case 'CUSTOMER_SUPPLEMENT':
      return '等客户补资料';
    case 'OPERATOR_REGISTRATION':
      return '缺登记';
    default:
      return '受理没跑完';
  }
}
