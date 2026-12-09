import { labelFor } from '../../vocabulary/status';
import { formatInstant } from '../moment';
import type { InitialRouteRecord, PlannedLegRecord } from '../network/api';
import type { DeliveryDispatchPendingRecord, TransportHandoverRecord, TransportPreparationRecord } from '../operations/records-api';

// 运单详情「在途」：初始路线与运输几册都用检索词 q（字面包含），物流动态按包裹取。
// q 命中后再按委托标识或包裹标识逐字留下，免得别的单的号夹进这一票。

const preparationWords: Record<string, string> = {
  NOT_CONFIGURED: '没有班次可排',
  NO_CURRENT_OPPORTUNITY: '窗口里没有班次',
  CAPACITY_UNCONFIRMED: '舱位没确认',
  OPPORTUNITY_UNAVAILABLE: '班次不可用',
  OPPORTUNITY_PREPARED: '已选班次',
};

const missingWords: Record<string, string> = {
  DELIVERY_PLACE: '收件地点',
  DELIVERY_WINDOW: '时间窗口',
  DELIVERY_CONDITION: '交付条件',
  DELIVERY_PLACE_SOURCE_NOT_WIRED: '收件地点还没接上',
  DELIVERY_PLACE_SOURCE_UNAVAILABLE: '收件地点读不到',
  DELIVERY_WINDOW_SOURCE_NOT_WIRED: '时间窗口还没接上',
  DELIVERY_WINDOW_SOURCE_UNAVAILABLE: '时间窗口读不到',
  DELIVERY_CONDITION_SOURCE_NOT_WIRED: '交付条件还没接上',
  DELIVERY_CONDITION_SOURCE_UNAVAILABLE: '交付条件读不到',
};

/** 检索词命中的行里，只留这一票。 */
export function shipmentRouteRows(rows: readonly InitialRouteRecord[], shipmentRequestId: string): InitialRouteRecord[] {
  return rows.filter((row) => row.shipmentRequestId === shipmentRequestId);
}

/** 一段的两端。交付段的终点是交付范围，不是网点，屏上写「末端派送」。 */
export function legPath(leg: Pick<PlannedLegRecord, 'kind' | 'from' | 'to'>, label: (code: string) => string): string {
  const from = label(leg.from);
  if (leg.kind === 'DELIVERY') return `${from} → 末端派送`;
  return `${from} → ${label(leg.to)}`;
}

/** 检索词命中的行里，只留这个包裹。 */
export function objectRows<T extends { object: string }>(rows: readonly T[], objectId: string): T[] {
  return rows.filter((row) => row.object === objectId);
}

/**
 * 两次交接谁先谁后：先比判断时刻，同一时刻的比系统记下的先后。判断时刻只到秒，一车货交出、下一站接手可以落在同一秒；
 * 只比判断时刻，谁排在后面就看读口交回的次序，「货在谁手里」会跟着错。
 */
export function handoverOrder(left: TransportHandoverRecord, right: TransportHandoverRecord): number {
  return Date.parse(left.judgedAt) - Date.parse(right.judgedAt) || left.recordedAt.localeCompare(right.recordedAt);
}

/** 同一交接范围只留最晚的那一版，再从早到晚排（先后见 handoverOrder）。 */
export function latestHandovers(rows: readonly TransportHandoverRecord[]): TransportHandoverRecord[] {
  const byScope = new Map<string, TransportHandoverRecord>();
  for (const row of rows) {
    const previous = byScope.get(row.scope);
    if (previous === undefined || handoverOrder(row, previous) > 0) byScope.set(row.scope, row);
  }
  return [...byScope.values()].sort(handoverOrder);
}

/** 一次交接：谁交给谁。名称由调用方译好。 */
export function handoverSentence(releasedBy: string, receivedBy: string, verdict: string): string {
  return `${labelFor(verdict)} ${releasedBy} → ${receivedBy}`;
}

/** 交接一边示成什么：网点名称优先，其次场外作业范围的显示名，再次往来单位名称，都没有就示标识。 */
export function handoverPartyLabel(
  id: string,
  places: ReadonlyMap<string, string>,
  offsites: ReadonlyMap<string, string>,
  parties: ReadonlyMap<string, string>,
): string {
  return places.get(id) ?? offsites.get(id) ?? parties.get(id) ?? id;
}

/** 一段准备：两端、结论，选上了班次就带班次号和出发时刻。 */
export function preparationSentence(row: TransportPreparationRecord, from: string, to: string, departsAt?: string): string {
  const outcome = preparationWords[row.outcome] ?? row.outcome;
  if (row.outcome === 'OPPORTUNITY_PREPARED' && row.selectedSchedule) {
    return departsAt ? `${from} → ${to} ${outcome} ${row.selectedSchedule}，出发 ${departsAt}` : `${from} → ${to} ${outcome} ${row.selectedSchedule}`;
  }
  return `${from} → ${to} ${outcome}`;
}

/** 选中班次在候选里的出发时刻；没有选中或候选对不上就缺席。 */
export function selectedDeparture(row: TransportPreparationRecord): string | undefined {
  if (!row.selectedSchedule) return undefined;
  return row.candidates.find((candidate) => candidate.schedule === row.selectedSchedule)?.departsAt;
}

/** 最近一次交接的接收方，当作此刻持有。同一范围只看最晚的那一版。 */
export function currentHolder(rows: readonly TransportHandoverRecord[]): { who: string; at: string } | null {
  const current = latestHandovers(rows);
  const latest = current[current.length - 1];
  return latest === undefined ? null : { who: latest.receivedBy, at: latest.judgedAt };
}

export interface LegProgress {
  /** 起点把货交出去的时刻；缺席即还没交出。 */
  releasedAt?: string;
  /** 交出时接手的一方；它就是这一段的终点时缺席。 */
  via?: string;
  /** 终点接到货的时刻；缺席即还没到。 */
  arrivedAt?: string;
}

/**
 * 一段计划路程实际走到哪。交出看起点：交出方或交出节点是起点的交接里最晚的一次，声明了去向而去向不是这一段终点的不算。
 * 到达看终点：交出之后，接收方或接收节点是终点的交接里最早的一次。起点交出不等于这一段走完——中间隔着场外或承运商。
 * rows 给每个交接范围的当前版（latestHandovers）。
 */
export function legProgress(fromNode: string, toNode: string, rows: readonly TransportHandoverRecord[]): LegProgress {
  const ordered = [...rows].sort(handoverOrder);
  const released = ordered
    .filter((row) => row.verdict === 'HANDED_OVER' && (row.releasingNode === fromNode || row.releasedBy === fromNode))
    .filter((row) => row.onwardNode === undefined || row.onwardNode === toNode);
  const release = released[released.length - 1];
  if (release === undefined) return {};
  // 从交出那一次起往后找：网点直接交给网点时，交出与到达是同一次交接。
  const arrival = ordered
    .slice(ordered.indexOf(release))
    .find((row) => row.verdict === 'HANDED_OVER' && (row.receivingNode === toNode || row.receivedBy === toNode));
  return {
    releasedAt: release.judgedAt,
    ...(release.receivedBy !== toNode ? { via: release.receivedBy } : {}),
    ...(arrival ? { arrivedAt: arrival.judgedAt } : {}),
  };
}

/** 运单详情里的短时刻：月-日 时:分，按显示时区。年、秒与偏移留给「经过」里的完整时刻；时区在页头说一次。 */
export function shortInstant(value: string): string {
  const full = formatInstant(value, { precision: 'minute' });
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(full) ? full.slice(5) : full;
}

/** 一头一尾两个短时刻。同一天时尾巴只写时分；尾巴缺席写 missing。 */
export function shortSpan(from: string, to: string | undefined, separator: string, missing: string): string {
  const head = shortInstant(from);
  if (to === undefined) return `${head} ${separator} ${missing}`;
  const tail = shortInstant(to);
  return `${head} ${separator} ${tail.slice(0, 5) === head.slice(0, 5) ? tail.slice(6) : tail}`;
}

/** 间隔写成人话：不到一小时写分，不到一天写小时和分，更长写天和小时。不足一分按一分。 */
export function durationWords(milliseconds: number): string {
  const minutes = Math.max(1, Math.round(Math.abs(milliseconds) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
  if (hours > 0) return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
  return `${rest} 分`;
}

export interface LegPlan {
  departsAt: string;
  arrivesAt: string;
}

/** 选中班次的计划出发与到达；没选中或候选对不上就缺席。 */
export function selectedPlan(row: TransportPreparationRecord): LegPlan | undefined {
  if (!row.selectedSchedule) return undefined;
  const candidate = row.candidates.find((item) => item.schedule === row.selectedSchedule);
  return candidate ? { departsAt: candidate.departsAt, arrivesAt: candidate.arrivesAt } : undefined;
}

export interface LegStanding {
  state: '已到达' | '在途' | '待出发';
  /** 与所选班次比出来的话；没选班次、或没什么可比的缺席。 */
  note?: string;
  /** 晚于计划，或过了计划时刻还没动。 */
  late: boolean;
}

/**
 * 一段路程对着所选班次站在哪。到了的比到达时刻；交出了还没到的看此刻过没过计划到达；没交出的看过没过计划出发。
 * 差不到一分钟算准点。只拿班次时刻比：路线窗口是计划的范围，不是班次时刻，也不是对客承诺。
 */
export function legStanding(plan: LegPlan | undefined, progress: LegProgress, now: Date): LegStanding {
  const since = (planned: string, actual: number) => actual - Date.parse(planned);
  if (progress.arrivedAt) {
    if (!plan) return { state: '已到达', late: false };
    const gap = since(plan.arrivesAt, Date.parse(progress.arrivedAt));
    if (!Number.isFinite(gap)) return { state: '已到达', late: false };
    if (Math.abs(gap) < 60_000) return { state: '已到达', note: '准点', late: false };
    return gap > 0
      ? { state: '已到达', note: `比计划晚 ${durationWords(gap)}`, late: true }
      : { state: '已到达', note: `比计划早 ${durationWords(gap)}`, late: false };
  }
  const state = progress.releasedAt ? '在途' : '待出发';
  if (!plan) return { state, late: false };
  const gap = since(progress.releasedAt ? plan.arrivesAt : plan.departsAt, now.getTime());
  if (!Number.isFinite(gap) || gap <= 0) return { state, late: false };
  return { state, note: `已过计划${progress.releasedAt ? '到达' : '出发'} ${durationWords(gap)}`, late: true };
}

/**
 * 按路线最后一段网点段所选的班次，计划几时到哪。只说到网点：末端派送到收件人手上的时刻不在这里，那要派送任务形成之后才有。
 * 最后一段还没选班次就缺席，不拿前一段的顶。
 */
export function plannedFinalArrival(
  legs: readonly PlannedLegRecord[] | undefined,
  preparations: readonly TransportPreparationRecord[],
): { at: string; node: string } | undefined {
  const last = [...(legs ?? [])].reverse().find((leg) => leg.kind !== 'DELIVERY');
  if (last === undefined) return undefined;
  const plan = preparations
    .filter((row) => row.fromNode === last.from && row.toNode === last.to)
    .map(selectedPlan)
    .find((item) => item !== undefined);
  return plan ? { at: plan.arrivesAt, node: last.to } : undefined;
}

export type StepState = 'done' | 'current' | 'blocked' | 'todo';

export interface ProgressStep {
  key: 'accept' | 'intake' | 'customs' | 'transport' | 'dispatch' | 'delivery';
  name: string;
  state: StepState;
  /** 步名下面那一行：完成的时刻、几件里的几件、货在哪、卡在哪。没什么可说就是空串。 */
  note: string;
}

/** 进度条要的事实，都是这一票自己的记录数出来的。各数组一件一个时刻，没发生的那一件不在里面。 */
export interface ProgressFacts {
  requestState: string;
  decidedAt?: string;
  parcelCount: number;
  intakeAt: readonly string[];
  releasedAt: readonly string[];
  /** 已经有过交接的件数。 */
  movingParcels: number;
  /** 各件都在同一处时那一处的名称；分在几处就缺席。 */
  holderName?: string;
  /** 派送没形成的件数。 */
  dispatchBlocked: number;
  /** 有清关单立了而还没有放行结果。 */
  awaitingRelease?: boolean;
  deliveredAt: readonly string[];
  /** 物流动态或交接还没读回来。受理之后各步这时说不出走到哪，写正在读，不拿空的事实写成「等收寄」。 */
  reading?: boolean;
  /** 受理之后各件都取消了：后面各步不会再走。parcelCount 与各数组只数没取消的件。 */
  allCancelled?: boolean;
}

const waitingWords: Record<ProgressStep['key'], string> = {
  accept: '待受理',
  intake: '等收寄',
  customs: '等放行',
  transport: '等发运',
  dispatch: '等派送',
  delivery: '等签收',
};

/**
 * 运单走到哪一步：受理、收寄、清关放行、运输、派送、签收。每一步只看它自己的记录，不从后一步倒推前一步——清关可以晚于
 * 发运，所以放行还没有、运输已经在走是可以同时成立的。几件里只完成了一部分算进行中，写几件里的几件。
 * 没有哪一步在进行或卡住时，把第一格还没开始的标成当前，说在等什么。它不是统一的状态机，只是把几册的事实摆成一行。
 */
export function progressSteps(facts: ProgressFacts): ProgressStep[] {
  const names: Record<ProgressStep['key'], string> = {
    accept: '受理',
    intake: '收寄',
    customs: '清关放行',
    transport: '运输',
    dispatch: '派送',
    delivery: '签收',
  };
  const step = (key: ProgressStep['key'], state: StepState, note: string): ProgressStep => ({ key, name: names[key], state, note });
  const rest = (keys: ProgressStep['key'][]) => keys.map((key) => step(key, 'todo', ''));
  const later: ProgressStep['key'][] = ['intake', 'customs', 'transport', 'dispatch', 'delivery'];
  if (facts.requestState === 'REJECTED') return [step('accept', 'blocked', '已拒绝'), ...rest(later)];
  if (facts.requestState === 'WITHDRAWN') return [step('accept', 'blocked', '已撤回'), ...rest(later)];
  if (facts.requestState !== 'ACCEPTED') return [step('accept', 'current', waitingWords.accept), ...rest(later)];
  if (facts.allCancelled) {
    return [
      step('accept', 'done', facts.decidedAt ? shortInstant(facts.decidedAt) : ''),
      step('intake', 'blocked', '已取消'),
      ...rest(['customs', 'transport', 'dispatch', 'delivery']),
    ];
  }
  if (facts.reading) {
    return [step('accept', 'done', facts.decidedAt ? shortInstant(facts.decidedAt) : ''), ...later.map((key) => step(key, 'todo', '正在读…'))];
  }

  const tally = (key: ProgressStep['key'], times: readonly string[]): ProgressStep => {
    if (facts.parcelCount > 0 && times.length >= facts.parcelCount) {
      const ordered = [...times].sort();
      return step(key, 'done', shortInstant(ordered[ordered.length - 1]));
    }
    return times.length > 0 ? step(key, 'current', `${times.length}/${facts.parcelCount} 件`) : step(key, 'todo', '');
  };
  const delivery = tally('delivery', facts.deliveredAt);
  const delivered = delivery.state === 'done';
  // 清关单立了、放行还没来：这一步已经在走，写成等放行，不写成「还没有」——那读起来像这一票不用清关。
  const released = tally('customs', facts.releasedAt);
  // 签收了而本系统没有放行记录：清关在别处办了或没登，照实说没有记录；不写等放行，那读起来像货还卡在海关。
  const customs =
    released.state === 'todo' && delivered
      ? step('customs', 'todo', '没有放行记录')
      : released.state === 'todo' && facts.awaitingRelease
        ? step('customs', 'current', waitingWords.customs)
        : released;
  const steps = [
    step('accept', 'done', facts.decidedAt ? shortInstant(facts.decidedAt) : ''),
    tally('intake', facts.intakeAt),
    customs,
    delivered
      ? step('transport', 'done', '')
      : facts.movingParcels > 0
        ? step('transport', 'current', facts.holderName ? `在${facts.holderName}` : '运输中')
        : step('transport', 'todo', ''),
    delivered
      ? step('dispatch', 'done', '')
      : facts.dispatchBlocked > 0
        ? step('dispatch', 'blocked', facts.dispatchBlocked < facts.parcelCount ? `${facts.dispatchBlocked} 件没形成` : '没形成')
        : facts.deliveredAt.length > 0
          ? // 有件签收了，派送就已经在走：不写成还没有。派到了几件这里只看得出签收的那几件。
            step('dispatch', 'current', `${facts.deliveredAt.length}/${facts.parcelCount} 件`)
          : step('dispatch', 'todo', ''),
    delivery,
  ];
  // 都签收了就不再挑一格说在等什么：签收之前没有记录的那几格不是还在等。
  if (!delivered && !steps.some((item) => item.state === 'current' || item.state === 'blocked')) {
    const next = steps.find((item) => item.state === 'todo');
    if (next) {
      next.state = 'current';
      next.note = waitingWords[next.key];
    }
  }
  return steps;
}

export interface HolderFact {
  name: string;
  /** 接手的时刻；几件分在几处时不给。 */
  since?: string;
  parcels: number;
}

/** 一件货的签收：时刻必有；签收人、凭证、方式照登记的原样，有效交付没读到时缺席。 */
export interface SignedFact {
  at: string;
  recipient?: string;
  proof?: string;
  method?: string;
}

/**
 * 「现在」左边那一格说什么。signed：各件都签收了，另一格跟着换成交付凭证；held：各件都在同一处；split：分在几处，或有的签收了、
 * 有的还没收寄，一行一句，muted 是还没动的那几句；none：一件都说不出在哪。
 */
export type NowStanding =
  | { kind: 'signed'; at: string; caption: string; proof: string; proofIsReference: boolean; proofCaption?: string }
  | { kind: 'held'; holder: HolderFact }
  | { kind: 'split'; lines: string[]; muted: string[] }
  | { kind: 'none'; word: string };

/**
 * 货此刻的去处。holders 是各处各有几件（已签收的不在里面），signed 是已签收的各件，unreceived 是既没收寄也没有过交接的件数。
 * 件数对不上的那几件是收寄了而网点没读到的，照实说没读到，不并进别的格。parcelCount 与这几格都只数没取消的件；取消了的另报
 * cancelled，还有别的件在走时跟在后面说一句几件已取消——各件都取消了由调用方经 ended 说。
 */
export function nowStandingOf(facts: {
  loading: boolean;
  accepted: boolean;
  holders: readonly HolderFact[];
  signed: readonly SignedFact[];
  parcelCount: number;
  unreceived: number;
  cancelled?: number;
  /** 运单不会再有货进来时的那句话（已撤回、已拒绝，或各件都取消了）；不写成「还没受理」「还没收寄」。 */
  ended?: string;
}): NowStanding {
  const { holders, signed, parcelCount, unreceived } = facts;
  const cancelledNote = (facts.cancelled ?? 0) > 0 ? [`${facts.cancelled} 件已取消`] : [];
  if (parcelCount > 0 && signed.length >= parcelCount) {
    const ordered = [...signed].sort((left, right) => left.at.localeCompare(right.at));
    const last = ordered[ordered.length - 1];
    if (ordered.length === 1) {
      return {
        kind: 'signed',
        at: last.at,
        caption: last.recipient ? `签收人 ${last.recipient}` : '没读到签收人',
        proof: last.proof ?? '没读到',
        proofIsReference: last.proof !== undefined,
        ...(last.method ? { proofCaption: last.method } : {}),
      };
    }
    return {
      kind: 'signed',
      at: last.at,
      caption: `${ordered.length} 件都已签收，这是最后一件的时刻`,
      proof: `${ordered.filter((item) => item.proof).length} 份`,
      proofIsReference: false,
      proofCaption: '各件的签收人与凭证在行程里',
    };
  }
  const held = holders.reduce((sum, holder) => sum + holder.parcels, 0);
  const unlocated = Math.max(0, parcelCount - held - signed.length - unreceived);
  if (holders.length === 1 && signed.length === 0 && held >= parcelCount && cancelledNote.length === 0) return { kind: 'held', holder: holders[0] };
  if (holders.length > 0 || signed.length > 0) {
    return {
      kind: 'split',
      lines: [...holders.map((holder) => `${holder.parcels} 件在${holder.name}`), ...(signed.length > 0 ? [`${signed.length} 件已签收`] : [])],
      muted: [...(unreceived > 0 ? [`${unreceived} 件还没收寄`] : []), ...(unlocated > 0 ? [`${unlocated} 件收寄了，在哪没读到`] : []), ...cancelledNote],
    };
  }
  if (facts.ended) return { kind: 'none', word: facts.ended };
  if (facts.loading) return { kind: 'none', word: '正在读…' };
  if (!facts.accepted) return { kind: 'none', word: '还没受理' };
  if (cancelledNote.length > 0 && parcelCount > 0) {
    return {
      kind: 'split',
      lines: [],
      muted: [...(unreceived > 0 ? [`${unreceived} 件还没收寄`] : []), ...(unlocated > 0 ? [`${unlocated} 件收寄了，在哪没读到`] : []), ...cancelledNote],
    };
  }
  return { kind: 'none', word: unreceived >= parcelCount ? '还没收寄' : '收寄了，在哪没读到' };
}

export type StopState = 'done' | 'current' | 'pending' | 'blocked';

export interface JourneyStop {
  key: string;
  /** node 是路线上的网点；via 是两个网点之间经手的一方；recipient 是收件人，没有标识。 */
  kind: 'node' | 'via' | 'recipient';
  /** 网点或经手方的标识；收件人是空串。 */
  place: string;
  state: StopState;
  arrivedAt?: string;
  releasedAt?: string;
  planArrive?: string;
  planDepart?: string;
  /** 与所选班次比出来的话，或卡住的原因。 */
  note?: string;
  late: boolean;
  /** 货已签收，而这一站从头到尾没有到站或交出的记录。 */
  unrecorded?: boolean;
  /** 收件人那一站签收之后的补充：签收人与凭证。 */
  detail?: string;
  /** 起点站：到站时刻是收寄时刻。 */
  intake?: boolean;
  /** 起点站：这一件还没收寄。 */
  awaitingIntake?: boolean;
}

export interface JourneyFacts {
  legs: readonly PlannedLegRecord[] | undefined;
  preparations: readonly TransportPreparationRecord[];
  /** 这一件每个交接范围的当前版（latestHandovers）。 */
  handovers: readonly TransportHandoverRecord[];
  /** 派送没形成时缺的各项；派送没卡住就给空。 */
  dispatchMissing: readonly string[];
  /** 物流动态说这一件收寄了没有。 */
  received?: boolean;
  /** 在哪个网点收寄、几时；场外揽收或收寄登记没读到就缺席。 */
  intake?: { node: string; at: string };
  deliveredAt?: string;
  /** 签收人与凭证写成的一句；没读到有效交付就缺席。 */
  deliveredDetail?: string;
}

/**
 * 一件货的行程按站点排：路线上的网点一站一行，两站之间经手的场外或承运商夹在中间，最后是收件人。每站的到达取进站那一段、
 * 交出取出站那一段，计划取那两段所选的班次。货在哪一站由最近一次交接的接收方定；经手方接了还没交到下一站，货就在经手方手里。
 * 路线没读到时退回只按交接的先后排，那时没有计划可比。
 *
 * 收寄了还没有交接的那一件在收寄的网点手里；那个网点正是路线起点时，起点站的到站时刻取收寄时刻。
 *
 * 签收之后货不在任何一站：最后经手的那一方算交出去了，交出时刻取签收时刻；路线上没走到的站不再写「还没到」，标成没有记录
 * ——末端派送可以从上一站直接出车，那一站本来就不一定有到站。
 */
export function journeyStops(facts: JourneyFacts, now: Date): JourneyStop[] {
  const legs = (facts.legs ?? []).filter((leg) => leg.kind !== 'DELIVERY');
  const delivered = facts.deliveredAt !== undefined;
  const holder = delivered ? undefined : (currentHolder(facts.handovers)?.who ?? facts.intake?.node);
  if (legs.length === 0) return [...handoverStops(facts.handovers, facts.deliveredAt), ...(delivered ? [recipientStop(facts)] : [])];

  const spans = legs.map((leg) => ({
    progress: legProgress(leg.from, leg.to, facts.handovers),
    plan: facts.preparations
      .filter((row) => row.fromNode === leg.from && row.toNode === leg.to)
      .map(selectedPlan)
      .find((item) => item !== undefined),
  }));
  const nodes = [legs[0].from, ...legs.map((leg) => leg.to)];
  const stops: JourneyStop[] = [];
  nodes.forEach((node, index) => {
    const inbound = index > 0 ? spans[index - 1] : undefined;
    const outbound = index < spans.length ? spans[index] : undefined;
    const intakeHere = index === 0 && facts.intake?.node === node;
    const arrivedAt = inbound?.progress.arrivedAt ?? (intakeHere ? facts.intake?.at : undefined);
    const releasedAt = outbound?.progress.releasedAt;
    const here = holder === node;
    const stop: JourneyStop = {
      key: `node:${index}:${node}`,
      kind: 'node',
      place: node,
      state: here ? 'current' : releasedAt || arrivedAt ? 'done' : 'pending',
      ...(arrivedAt ? { arrivedAt } : {}),
      ...(releasedAt ? { releasedAt } : {}),
      ...(inbound?.plan ? { planArrive: inbound.plan.arrivesAt } : {}),
      ...(outbound?.plan ? { planDepart: outbound.plan.departsAt } : {}),
      late: false,
      ...(delivered && !releasedAt && !arrivedAt ? { unrecorded: true } : {}),
      ...(intakeHere ? { intake: true } : {}),
      ...(index === 0 && !facts.received && !releasedAt && !delivered ? { awaitingIntake: true } : {}),
    };
    // 进站那一段说到没到、早还是晚；人在这一站还没交出，就看过没过计划出发。
    const arrival = inbound && (arrivedAt || inbound.progress.releasedAt) ? legStanding(inbound.plan, inbound.progress, now) : undefined;
    const departure = here && outbound && !releasedAt ? legStanding(outbound.plan, {}, now) : undefined;
    const said = departure?.note ? departure : arrival;
    if (said?.note) {
      stop.note = arrivedAt && said === arrival ? said.note.replace('比计划', '') : said.note;
      stop.late = said.late;
    }
    stops.push(stop);
    const via = outbound?.progress.via;
    if (via && releasedAt) {
      // 经手方交到下一站才算交出；货签收了而它没交到下一站，就是它送到了收件人手上。
      const handedOn = outbound.progress.arrivedAt ?? facts.deliveredAt;
      stops.push({
        key: `via:${index}:${via}`,
        kind: 'via',
        place: via,
        state: handedOn ? 'done' : 'current',
        arrivedAt: releasedAt,
        ...(handedOn ? { releasedAt: handedOn } : {}),
        late: false,
      });
    }
  });
  stops.push(recipientStop(facts));
  return stops;
}

function recipientStop(facts: JourneyFacts): JourneyStop {
  const stop = { key: 'recipient', kind: 'recipient' as const, place: '' };
  if (facts.deliveredAt) {
    return { ...stop, state: 'done', arrivedAt: facts.deliveredAt, late: false, ...(facts.deliveredDetail ? { detail: facts.deliveredDetail } : {}) };
  }
  return facts.dispatchMissing.length > 0
    ? { ...stop, state: 'blocked', note: dispatchGapSentence(facts.dispatchMissing), late: true }
    : { ...stop, state: 'pending', late: false };
}

function handoverStops(handovers: readonly TransportHandoverRecord[], deliveredAt?: string): JourneyStop[] {
  const ordered = handovers.filter((row) => row.verdict === 'HANDED_OVER').sort(handoverOrder);
  if (ordered.length === 0) return [];
  const stops: JourneyStop[] = [
    { key: `party:0:${ordered[0].releasedBy}`, kind: 'node', place: ordered[0].releasedBy, state: 'done', releasedAt: ordered[0].judgedAt, late: false },
  ];
  ordered.forEach((row, index) => {
    const releasedAt = ordered[index + 1]?.judgedAt ?? deliveredAt;
    stops.push({
      key: `party:${index + 1}:${row.receivedBy}`,
      kind: 'node',
      place: row.receivedBy,
      state: releasedAt ? 'done' : 'current',
      arrivedAt: row.judgedAt,
      ...(releasedAt ? { releasedAt } : {}),
      late: false,
    });
  });
  return stops;
}

export interface GapGuide {
  code: string;
  text: string;
  /** 这一条要去服务产品上办。 */
  onServiceProduct: boolean;
}

const gapGuides: Record<string, Omit<GapGuide, 'code'>> = {
  // 规则句在 dox/contexts/transport-fulfillment.md「派送任务的内部触发」那一条：交付条件只读受理时采用的那一版。
  DELIVERY_CONDITION: {
    text: '这一票受理时采用的服务产品版本没有声明交付条件，派送任务不会形成，再问也一样。要让之后的票能派送，由管服务产品的人发一版带交付条件的。',
    onServiceProduct: true,
  },
  DELIVERY_PLACE: { text: '收件地点还没定下来。收件资料补齐或复核之后，系统会自己再问，不用重新建单。', onServiceProduct: false },
  DELIVERY_WINDOW: { text: '派送的时间窗口还没有。补上之后系统会自己再问，不用重新建单。', onServiceProduct: false },
  DELIVERY_PLACE_SOURCE_NOT_WIRED: { text: '这套环境还没接上收件地点的来源，要部署的人接上。', onServiceProduct: false },
  DELIVERY_WINDOW_SOURCE_NOT_WIRED: { text: '这套环境还没接上时间窗口的来源，要部署的人接上。', onServiceProduct: false },
  DELIVERY_CONDITION_SOURCE_NOT_WIRED: { text: '这套环境还没接上交付条件的来源，要部署的人接上。', onServiceProduct: false },
};

/** 派送缺的各项各自怎么办、找谁。认不得的码不说——宁可少一句，也不猜。 */
export function dispatchGapGuides(missing: readonly string[]): GapGuide[] {
  return [...new Set(missing)].flatMap((code) => (gapGuides[code] ? [{ code, ...gapGuides[code] }] : []));
}

export interface DeclaredPlace {
  postalCode?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  addressLine?: string;
  contactName?: string;
  contactPhone?: string;
  addressNature?: string;
}

/** 地址性质的两个原词在屏上的叫法。计价卡上的住宅附加费按它判；认不得的原词照原样示出。 */
export const addressNatureWords: Record<string, string> = { COMMERCIAL: '商业地址', RESIDENTIAL: '住宅地址' };

/** 一段寄收件资料摆成几行：人、街道、省州城市、国家邮编、地址性质。哪一行一格都没报就不出这一行，不补字。 */
export function placeLinesOf(place: DeclaredPlace | undefined, country: (code: string) => string): string[] {
  if (place === undefined) return [];
  const join = (parts: (string | undefined)[], separator: string) =>
    parts.map((part) => part?.trim() ?? '').filter((part) => part !== '').join(separator);
  return [
    join([place.contactName, place.contactPhone], ' · '),
    join([place.addressLine], ''),
    join([place.city, place.region], '，'),
    join([place.countryCode ? country(place.countryCode) : undefined, place.postalCode], ' '),
    join([place.addressNature ? (addressNatureWords[place.addressNature] ?? place.addressNature) : undefined], ''),
  ].filter((line) => line !== '');
}

/** 派送和客服要对上人的那几格里，这一段没报的。 */
export function placeGapsOf(place: DeclaredPlace | undefined): string[] {
  const blank = (value: string | undefined) => (value?.trim() ?? '') === '';
  return [
    ...(blank(place?.contactName) ? ['联系人'] : []),
    ...(blank(place?.contactPhone) ? ['电话'] : []),
    ...(blank(place?.addressLine) ? ['街道地址'] : []),
  ];
}

/** 派送还没形成时缺的那几条。 */
export function dispatchGapSentence(missing: readonly string[]): string {
  const words = missing.map((code) => missingWords[code] ?? code);
  return words.length === 0 ? '派送还没形成' : `派送还没形成，缺${words.join('、')}`;
}

export function pendingSentences(rows: readonly DeliveryDispatchPendingRecord[]): string[] {
  return rows.map((row) => dispatchGapSentence(row.missing));
}
