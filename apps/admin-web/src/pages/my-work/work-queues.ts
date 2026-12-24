// 工作台「要你处理的」背后的判读：一支队列读回来算几件、每件等了多久、归不归这个人办、几支队列谁排前面、页头那一句怎么说。
// 纯函数，node:test 钉着；取数在 work-queue-registry.ts，存与刷新在 work-queue-store.ts。
//
// 一支队列只数读口**已经答出来**的「在等人处理」的件数，不自造统计：读口给了总数就用总数（列表一页可能装不下），没给就数行。
// 读不到不报 0——未接通、无权查看、暂时读不到三种各说各的，0 只在读口真答了 0 时出现。
//
// 等了多久取每一行自己带的那个「从何时起在等」的时刻；拿到的只是取回的这一页，页外的件数算在总数里、时刻不知道，
// 所以读口不是按这个时刻正序给的队列，「最久的一件」在一页装不下时只能说「至少」。时限（等多久算超时）是租户取值，这里不设缺省，也就没有「超时」这个判断。

/** 一支队列背后的读口答复，只看判读要用的那一点；与各域 ApiResult 的各格同构，避免首页静态引入各域的 api 模块。 */
export type QueueAnswer<Body> =
  | { kind: 'outcome'; body: Body }
  | { kind: 'unconfigured' }
  | { kind: 'loginRequired' }
  | { kind: 'notGranted' }
  | { kind: 'callerProblem' }
  | { kind: 'noAnswer' }
  | { kind: 'transport' };

export type QueueReading =
  | { kind: 'loading' }
  | {
      kind: 'count';
      total: number;
      /** 取回的各行从何时起在等（RFC 3339）。可能比 total 少：页外的、或那一行没带时刻的。 */
      since: readonly string[];
      /** 最久的一件一定在 since 里：读口是按这个时刻从早到晚给的，或它直接答了最早那一刻。缺席即不敢说。 */
      oldestInHand?: true;
      /** 读口自己说清单不全（只扫了最近一批、或截断了）：件数与最久等待都只是下限。 */
      atLeast?: true;
    }
  | { kind: 'unconfigured' }
  | { kind: 'denied' }
  | { kind: 'unavailable' };

export interface QueueTally {
  total: number;
  since: readonly (string | undefined | null)[];
  oldestInHand?: true;
  atLeast?: true;
}

export function readingOf<Body>(answer: QueueAnswer<Body> | null, tally: (body: Body) => QueueTally): QueueReading {
  if (answer === null) return { kind: 'loading' };
  switch (answer.kind) {
    case 'outcome': {
      const { total, since, oldestInHand, atLeast } = tally(answer.body);
      const known = since.filter((at): at is string => typeof at === 'string' && !Number.isNaN(Date.parse(at)));
      return {
        kind: 'count',
        total,
        since: known,
        ...(oldestInHand && !atLeast && known.length > 0 ? { oldestInHand } : {}),
        ...(atLeast ? { atLeast } : {}),
      };
    }
    case 'unconfigured':
      return { kind: 'unconfigured' };
    case 'loginRequired':
    case 'notGranted':
      return { kind: 'denied' };
    default:
      return { kind: 'unavailable' };
  }
}

/**
 * 一行背后有两个读口的队列（路线规划 = 改路建议 + 成本并列的）：两边都读到才有数；有一边还在读就还在读；
 * 一边读不到按那一边答，不拿另一边的数冒充全部。
 */
export function mergedReading(first: QueueReading, second: QueueReading): QueueReading {
  if (first.kind === 'count' && second.kind === 'count') {
    // 两边都拿得准最久的那一件（或那一边根本没有件）时，合起来才拿得准。
    const sure = (reading: typeof first) => reading.oldestInHand === true || reading.total === 0;
    return {
      kind: 'count',
      total: first.total + second.total,
      since: [...first.since, ...second.since],
      ...(sure(first) && sure(second) && first.total + second.total > 0 ? { oldestInHand: true as const } : {}),
      ...(first.atLeast || second.atLeast ? { atLeast: true as const } : {}),
    };
  }
  if (first.kind === 'loading' || second.kind === 'loading') return { kind: 'loading' };
  return first.kind === 'count' ? second : first;
}

// —— 各队列从读口答复里数什么。只取判读要的字段，形状与各域 api.ts 的答复体对齐（结构类型，不引那些模块）。

interface PageOf {
  page?: { total?: number | null } | null;
}

/** 读口给的总数；没给就数行。 */
export function totalOf(body: PageOf, rows: readonly unknown[]): number {
  return body.page?.total ?? rows.length;
}

/**
 * 等人复核：复核已录完成、等下一轮判断的行照列不出队，不算「等人复核」。总数含这些行，所以从总数里减掉这一页上看得见的
 * 已完成行；页外还有已完成行时会略多报，宁可多报不少报。
 */
export function acceptanceReviewTally(body: PageOf & { entries: { reviewCompleted: boolean; submittedAt?: string }[] }): QueueTally {
  const waiting = body.entries.filter((entry) => !entry.reviewCompleted);
  return { total: totalOf(body, body.entries) - (body.entries.length - waiting.length), since: waiting.map((entry) => entry.submittedAt) };
}

/** 提交后受理没有跑起来的：等人去点「重新受理」。 */
export function stalledAcceptanceTally(body: PageOf & { entries: { waitingSince?: string }[] }): QueueTally {
  return { total: totalOf(body, body.entries), since: body.entries.map((entry) => entry.waitingSince) };
}

/** 运单页的「等客户补资料」「缺登记」两队：从运单列表按在等谁筛出来，提交最早的在前。 */
export function waitingShipmentTally(body: PageOf & { requests: { waitingSince?: string; submittedAt?: string }[] }): QueueTally {
  return { total: totalOf(body, body.requests), since: body.requests.map((row) => row.waitingSince ?? row.submittedAt) };
}

/** 停在路上的货：读口按停住的时刻正序给，第一行就是最久的。 */
export function stalledObjectTally(body: PageOf & { objects: { since?: string }[] }): QueueTally {
  return { total: totalOf(body, body.objects), since: body.objects.map((row) => row.since), oldestInHand: true };
}

/** 付款检查没过：队列里每一行都在等有权的人选去向。 */
export function authorizedDispositionTally(body: PageOf & { entries: { submittedAt?: string }[] }): QueueTally {
  return { total: totalOf(body, body.entries), since: body.entries.map((entry) => entry.submittedAt) };
}

/** 客户要停、等着定去向的货：读口给了未决总数。 */
export function postIntakeRequestTally(body: { pendingCount: number; requests: { requestedAt?: string; recordedAt?: string }[] }): QueueTally {
  return { total: body.pendingCount, since: body.requests.map((row) => row.requestedAt ?? row.recordedAt) };
}

/** 去向定了、要人去办的项：已登结果的、被后一次决定盖掉的不在等。 */
export function postIntakeManualItemTally(body: {
  pendingCount: number;
  items: { decidedAt?: string; supersededByLaterDecision?: boolean; result?: unknown }[];
}): QueueTally {
  const waiting = body.items.filter((item) => item.result === undefined && item.supersededByLaterDecision !== true);
  return { total: body.pendingCount, since: waiting.map((item) => item.decidedAt) };
}

/** 占着没放的钱：读口给了未处理总数。 */
export function controlReleaseTally(body: { unhandledCount: number; refusals: { recordedAt?: string }[] }): QueueTally {
  return { total: body.unhandledCount, since: body.refusals.map((row) => row.recordedAt) };
}

/** 取消和收寄撞了先后的：读口给了没定的总数。 */
export function cancellationConflictTally(body: { unresolvedCount: number; conflicts: { detectedAt?: string }[] }): QueueTally {
  return { total: body.unresolvedCount, since: body.conflicts.map((row) => row.detectedAt) };
}

interface AdmissionJudgement {
  answer?: string;
  actionAt?: string;
  judgedAt?: string;
}

/**
 * 从那次动作起算，不从判断起算：「重新检查」会另记一份新的判断，从判断起算就等于重查一次、卡了多久从头计。出发前问询的动作时点
 * 还没到，那时从判断起算。
 */
function stuckSince(judgement: AdmissionJudgement): string | undefined {
  const { actionAt, judgedAt } = judgement;
  if (actionAt === undefined || judgedAt === undefined) return actionAt ?? judgedAt;
  return Date.parse(actionAt) <= Date.parse(judgedAt) ? actionAt : judgedAt;
}

/** 放行检查答「未配置」：节点没登关区、规则没配全。办法是补配置，不是处置这票货。 */
function notConfigured(judgement: AdmissionJudgement): boolean {
  return judgement.answer === 'NOT_CONFIGURED';
}

/**
 * 卡关里真要关务去办的：最近一次放行检查被阻断或未决的。读口的件数含「未配置」的，从件数里减掉这一页上看得见的未配置行。
 */
export function customsHeldTally(body: { unadmittedCount: number; judgements: AdmissionJudgement[] }): QueueTally {
  const held = body.judgements.filter((judgement) => !notConfigured(judgement));
  return { total: Math.max(0, body.unadmittedCount - (body.judgements.length - held.length)), since: held.map(stuckSince) };
}

/** 卡关里因为配置没配完过不去的：归管配置的人，不混进关务待办。只数得出这一页上看得见的。 */
export function customsNotConfiguredTally(body: { judgements: AdmissionJudgement[] }): QueueTally {
  const gaps = body.judgements.filter(notConfigured);
  return { total: gaps.length, since: gaps.map(stuckSince) };
}

/** 待建清关单：读口不给总数，数行；它说清单不全（截断，或更早受理的一批没扫）时，件数与最久都只是「至少」。 */
/** 待建清关单：只数还没走完的（parcels）；已走完没建过单的那一组等不等人办由人判断，不算进待办。 */
export function pendingCaseParcelTally(body: { parcels: { submittedAt?: string }[]; truncated?: boolean; olderUnscanned?: boolean }): QueueTally {
  const partial = body.truncated === true || body.olderUnscanned === true;
  return { total: body.parcels.length, since: body.parcels.map((parcel) => parcel.submittedAt), ...(partial ? { atLeast: true as const } : {}) };
}

/** 异常案件：调用方已按「待响应、处理中」两相筛过，总数就是还开着的；这里再挡一道已关闭的。 */
export function exceptionCaseTally(body: PageOf & { cases: { establishedAt?: string; closedAt?: string }[] }): QueueTally {
  const open = body.cases.filter((record) => !record.closedAt);
  return {
    total: totalOf(body, body.cases) - (body.cases.length - open.length),
    since: open.map((record) => record.establishedAt),
    // 调用方按建立时刻正序取：最早开着的那一件在这一页上。
    oldestInHand: true,
  };
}

/** 对账单：读口给了挂着未了结异议的张数；一张单从它最早那项没了结的异议算起。 */
export function disputedStatementTally(body: {
  disputedCount: number;
  statements: { disputes?: { openedAt?: string; resolvedAt?: string }[] }[];
}): QueueTally {
  return {
    total: body.disputedCount,
    since: body.statements.map((statement) => {
      const open = (statement.disputes ?? []).filter((dispute) => !dispute.resolvedAt && typeof dispute.openedAt === 'string');
      return open.map((dispute) => dispute.openedAt as string).sort()[0];
    }),
  };
}

interface PublicationDraft {
  status?: string;
  /** 正文读不出来的是假：批不了也发不了，只能由提交的人重填。 */
  readable?: boolean;
  returnReason?: string;
  submitter?: string;
  submittedAt?: string;
  approvedAt?: string;
  effectiveStartsAt?: string;
}

/** 「OPERATOR/<发行方>#<sub>」去掉通道前缀，得到与本会话的操作者标识同形的键。 */
export function operatorKeyOf(identity: string | undefined): string {
  return (identity ?? '').replace(/^OPERATOR\//, '');
}

const submittedBy = (draft: PublicationDraft, me: string | null) => me !== null && operatorKeyOf(draft.submitter) === me;
const awaitsApproval = (draft: PublicationDraft) => draft.status === 'PENDING_APPROVAL' && !draft.returnReason && draft.readable !== false;

/** 审批与发布里等批准的。审批规则要求换一个人批时，自己提交的不算。页外还有时至少有这么多。 */
export function draftApprovalTally(body: PageOf & { drafts: PublicationDraft[] }, me: string | null, distinct: boolean): QueueTally {
  return tallyOfDrafts(body, (draft) => awaitsApproval(draft) && !(distinct && submittedBy(draft, me)));
}

/** 审批与发布里等登记的人接着办的：批过了、到了开始日子可以发布的，和自己被退回、读不出内容要重填的。认不出是谁时都算，不猜。 */
export function draftReleaseTally(body: PageOf & { drafts: PublicationDraft[] }, me: string | null, now: number): QueueTally {
  return tallyOfDrafts(body, (draft) =>
    draft.status === 'APPROVED' && draft.readable !== false
      ? !(Date.parse(draft.effectiveStartsAt ?? '') > now)
      : (!!draft.returnReason || draft.readable === false) && (me === null || submittedBy(draft, me)),
  );
}

function tallyOfDrafts(body: PageOf & { drafts: PublicationDraft[] }, counts: (draft: PublicationDraft) => boolean): QueueTally {
  const mine = body.drafts.filter(counts);
  return {
    total: mine.length,
    since: mine.map((draft) => (draft.status === 'APPROVED' ? (draft.approvedAt ?? draft.submittedAt) : draft.submittedAt)),
    ...(totalOf(body, body.drafts) > body.drafts.length ? { atLeast: true as const } : {}),
  };
}

/** 没发布的价卡，形状镜像计价的草稿查阅读口。 */
export interface PriceDraft {
  plan: { id: string };
  status: string;
  submitter: string;
  submittedAt: string;
  approvedAt?: string;
}
const enteredBy = (draft: PriceDraft, me: string | null) => me !== null && operatorKeyOf(draft.submitter) === me;

/** 价格表里等批准的。审批规则要求换一个人批时，自己录的不算。 */
export function priceApprovalTally(body: PageOf & { drafts: PriceDraft[] }, me: string | null, distinct: boolean): QueueTally {
  return tallyOfPriceDrafts(body, (draft) => draft.status === 'VALIDATED' && !(distinct && enteredBy(draft, me)));
}

/**
 * 价格表里等录价卡的人接着办的：批过了可以发布的，和自己导入、没通过检查要改的。没通过检查的撤不下来，后来换别的版本登上了的
 * （`cards` 里有登记得更晚的）不再算。
 */
export function priceReleaseTally(body: PageOf & { drafts: PriceDraft[] }, me: string | null, cards: readonly { planId: string; registeredAt: string }[] = []): QueueTally {
  const passed = (draft: PriceDraft) => cards.some((card) => card.planId === draft.plan.id && Date.parse(card.registeredAt) > Date.parse(draft.submittedAt));
  return tallyOfPriceDrafts(body, (draft) => draft.status === 'APPROVED' || (draft.status === 'DRAFT' && (me === null || enteredBy(draft, me)) && !passed(draft)));
}

function tallyOfPriceDrafts(body: PageOf & { drafts: PriceDraft[] }, counts: (draft: PriceDraft) => boolean): QueueTally {
  const mine = body.drafts.filter(counts);
  return {
    total: mine.length,
    since: mine.map((draft) => (draft.status === 'APPROVED' ? (draft.approvedAt ?? draft.submittedAt) : draft.submittedAt)),
    ...(totalOf(body, body.drafts) > body.drafts.length ? { atLeast: true as const } : {}),
  };
}

/** 自己提交、在等批准的草稿各从何时起在等。 */
export function ownPendingDrafts<Draft extends PublicationDraft>(body: { drafts: Draft[] }, me: string | null): Draft[] {
  return body.drafts.filter((draft) => awaitsApproval(draft) && submittedBy(draft, me));
}

/** 改路建议：调用方已按待裁筛过。 */
export function rerouteSuggestionTally(body: PageOf & { suggestions: { suggestedAt?: string }[] }): QueueTally {
  return { total: totalOf(body, body.suggestions), since: body.suggestions.map((row) => row.suggestedAt) };
}

/** 成本并列待裁：调用方已按待裁筛过，并按停住时刻正序取。 */
export function initialRouteTieTally(body: PageOf & { ties: { settledAt?: string }[] }): QueueTally {
  return { total: totalOf(body, body.ties), since: body.ties.map((row) => row.settledAt), oldestInHand: true };
}

/** 汇率与费率等复核的：一项算一件，几版在等也是核对最近登的那一版，通过以后前面的不用再看。时刻是其中最早登的那一版的。 */
export function seriesReviewTally(body: SeriesPage<{ unreviewedVersionCount: number; waitingReviewSince?: string }>): QueueTally {
  const waiting = body.series.filter((row) => row.unreviewedVersionCount > 0);
  return seriesTally(body, waiting.length, waiting.map((row) => row.waitingReviewSince));
}

/** 该登新一期的汇率与费率：来源按公布周期该有新一期、已经过了时间，或退回的版本还没重登。一条序列算一件。 */
export function seriesRegistrationTally(body: SeriesPage<{ needsRegistration?: boolean; needsRegistrationSince?: string }>): QueueTally {
  const lapsed = body.series.filter((row) => row.needsRegistration === true);
  return seriesTally(body, lapsed.length, lapsed.map((row) => row.needsRegistrationSince));
}

interface SeriesPage<Row> {
  series: Row[];
  page?: { next?: string | null } | null;
}

/** 读口按名称排、不按时刻排，也不给这两样的总数：一页装得下时数得全，装不下时只敢说「至少」。 */
function seriesTally(body: SeriesPage<unknown>, total: number, since: (string | undefined)[]): QueueTally {
  return body.page?.next ? { total, since, atLeast: true } : { total, since, oldestInHand: true };
}

/** 渠道择优并列待裁：调用方取的是「待裁」那一份，按并列时刻正序。 */
export function channelTieTally(body: PageOf & { decisions: { decidedAt?: string }[] }): QueueTally {
  return { total: totalOf(body, body.decisions), since: body.decisions.map((row) => row.decidedAt), oldestInHand: true };
}

/**
 * 客户索赔停在要我方动手的某一步：从客户提出那一刻算起，不从上一步办完算——客户等的是结果，中间换过几次手不与他相干。调用方按提出时刻
 * 正序取。
 */
export function claimItemTally(body: PageOf & { items: { submittedAt?: string }[] }): QueueTally {
  return { total: totalOf(body, body.items), since: body.items.map((row) => row.submittedAt), oldestInHand: true };
}

/** 补充期限已过、还没定去留的索赔：从期限过了的那一刻起才轮到我方，在那之前等的是客户。读口不按期限排，最久的一件不敢说。 */
export function overdueClaimTally(body: PageOf & { items: { supplementDeadline?: string }[] }): QueueTally {
  return { total: totalOf(body, body.items), since: body.items.map((row) => row.supplementDeadline) };
}

/** 核定为另行付款、还没付清的赔付：从核定那一刻起在等付款。调用方按核定时刻正序取。 */
export function compensationToPayTally(body: PageOf & { compensations: { decidedAt?: string }[] }): QueueTally {
  return { total: totalOf(body, body.compensations), since: body.compensations.map((row) => row.decidedAt), oldestInHand: true };
}

/** 追偿停在要我方动手的某一步：从走到这一步那一刻算起。调用方按这个时刻正序取。 */
export function recoveryTally(body: PageOf & { matters: { stageSince?: string }[] }): QueueTally {
  return { total: totalOf(body, body.matters), since: body.matters.map((row) => row.stageSince), oldestInHand: true };
}

/**
 * 待关运输段：从段内最晚一次离场起在等人关。货全部被改判失效的段没有一次离场，那一件答不出起点。
 *
 * 租户开了自动关段时，有离场的段到时由系统关，不是在等人；还在等人的只剩说不出起点的那些，从手里这一页数——清单按成立先后排，
 * 系统关不了的段会沉在最前面。
 */
export function segmentAwaitingClosureTally(
  body: PageOf & { segments: { awaitingClosureSince?: string }[] },
  closesByItself = false,
): QueueTally {
  if (closesByItself) {
    const stuck = body.segments.filter((row) => row.awaitingClosureSince === undefined);
    return { total: stuck.length, since: stuck.map(() => undefined) };
  }
  return { total: totalOf(body, body.segments), since: body.segments.map((row) => row.awaitingClosureSince) };
}

/**
 * 外部轨迹时间确认：读口按来源答待确认的条数与最早一条的接收时刻。条数是各来源之和；每个来源只有最早那一刻，
 * 但最久的一件必在其中。
 */
export function pendingEffectiveTimeTally(body: { sources: { pending: number; oldestReceivedAt?: string }[] }): QueueTally {
  return {
    total: body.sources.reduce((sum, source) => sum + source.pending, 0),
    since: body.sources.map((source) => source.oldestReceivedAt),
    oldestInHand: true,
  };
}

/**
 * 事件投递：系统已放弃重试的才在等人；还在自动重试的不算。调用方点名只要已放弃的，读口的总数就是这支队列的件数；
 * 这里再挡一道别的状态。读口新停的在前，一次给不完时最久的那几件在页外。
 */
export function abandonedDeliveryTally(body: { total?: number; entries: { status?: string; parkedAt?: string }[] }): QueueTally {
  const abandoned = body.entries.filter((entry) => entry.status === 'ABANDONED');
  return { total: (body.total ?? body.entries.length) - (body.entries.length - abandoned.length), since: abandoned.map((entry) => entry.parkedAt) };
}

interface Proposal {
  state?: string;
  proposedBy?: string;
  proposedAt?: string;
}

/** 试点治理里等这个人确认的提议：别人提的、还没了结的。认不出自己是谁时都算（服务端照样判）。 */
export function proposalToConfirmTally(body: { proposals: Proposal[] }, me: string | null): QueueTally {
  const waiting = body.proposals.filter((proposal) => proposal.state === 'PENDING' && (me === null || operatorKeyOf(proposal.proposedBy) !== me));
  return { total: waiting.length, since: waiting.map((proposal) => proposal.proposedAt) };
}

/** 自己提的、在等另一位确认的提议。 */
export function ownPendingProposals<Row extends Proposal>(body: { proposals: Row[] }, me: string | null): Row[] {
  return me === null ? [] : body.proposals.filter((proposal) => proposal.state === 'PENDING' && operatorKeyOf(proposal.proposedBy) === me);
}

/** 计费停摆：缺一项结算参数，费用算到一半停住。 */
export function billingStallTally(body: { rows: { register?: string; fields?: Record<string, string | undefined> }[] }): QueueTally {
  const stalls = body.rows.filter((row) => row.register === 'billing-stall');
  return { total: stalls.length, since: stalls.map((row) => row.fields?.stoppedAt) };
}

// —— 等了多久。

/** 最久的那一件等了多少毫秒；一个时刻都没拿到就是 null。时钟对不上（时刻在将来）按 0 算。 */
export function longestWaitOf(reading: QueueReading, now: number): number | null {
  if (reading.kind !== 'count' || reading.since.length === 0) return null;
  return Math.max(0, ...reading.since.map((at) => now - Date.parse(at)));
}

/** 取回的时刻少于件数：最久的那一件可能不在手上，只能说「至少」。 */
export function waitIsLowerBound(reading: QueueReading): boolean {
  if (reading.kind !== 'count' || reading.since.length === 0) return false;
  return reading.atLeast === true || (reading.since.length < reading.total && reading.oldestInHand !== true);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 「40 分钟」「3 小时」「1 天 6 小时」。一天以上不再报分钟，三天以上不再报小时：那一级的零头已经不影响先办谁。 */
export function waitText(milliseconds: number): string {
  if (milliseconds < MINUTE) return '不到 1 分钟';
  if (milliseconds < HOUR) return `${Math.floor(milliseconds / MINUTE)} 分钟`;
  if (milliseconds < DAY) {
    const hours = Math.floor(milliseconds / HOUR);
    const minutes = Math.floor((milliseconds % HOUR) / MINUTE);
    return hours < 3 && minutes >= 10 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
  }
  const days = Math.floor(milliseconds / DAY);
  const hours = Math.floor((milliseconds % DAY) / HOUR);
  return days < 3 && hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
}

// 账龄分五档，与物流和财务的人看惯的账龄表同一种读法：一支队列里刚到的有几件、压了几天的有几件，各在各的格里。
// 档界是产品给的读法，不是时限——超过哪一档算超时是租户取值，这里不判。
export const waitBuckets: readonly { label: string; under: number }[] = [
  { label: '1 小时内', under: HOUR },
  { label: '1–4 小时', under: 4 * HOUR },
  { label: '4–24 小时', under: DAY },
  { label: '1–3 天', under: 3 * DAY },
  { label: '3 天以上', under: Infinity },
];

/** 取回了时刻的各件落在哪一档，与 waitBuckets 逐格对应；一个时刻都没拿到就是 null。时刻在将来的按刚到算。 */
export function waitBucketCounts(reading: QueueReading, now: number): number[] | null {
  if (reading.kind !== 'count' || reading.since.length === 0) return null;
  const counts = waitBuckets.map(() => 0);
  for (const at of reading.since) {
    const waited = Math.max(0, now - Date.parse(at));
    counts[waitBuckets.findIndex((bucket) => waited < bucket.under)] += 1;
  }
  return counts;
}

/** 表里与句子里件数的写法：读口说清单不全时带上「+」。 */
export function countText(reading: QueueReading): string {
  return reading.kind === 'count' ? `${reading.total}${reading.atLeast ? '+' : ''}` : '';
}

/** 件数里有几件没取回时刻、分不进账龄各档：页外的，或那一行没带时刻的。 */
export function unagedCountOf(reading: QueueReading): number {
  return reading.kind === 'count' ? Math.max(0, reading.total - reading.since.length) : 0;
}

// —— 归谁办、谁排前面。

export interface QueueDuty {
  /** 办这支队列要的运营决定，持其一即办得了。 */
  readonly decisions?: readonly string[];
  /** 办法是登配置（批准、发布、补参数）：要登记册配置写。 */
  readonly registryWrite?: boolean;
  /** 要哪种授予由租户在审批规则里定的动作：给写口的路径，按后端那张入口对照判，不在这里抄一个能力面。 */
  readonly entry?: string;
}

export interface DutyStanding {
  mayMakeDecision: (decision: string) => boolean;
  mayWriteRegistry: boolean;
  mayCallEntry: (endpoint: string) => boolean;
}

/** 这支队列归不归这个人办。授予没答出时两个判读都答「可以」，于是算归他——不知道就摆，同各页入口的口径。 */
export function queueIsMine(duty: QueueDuty, standing: DutyStanding): boolean {
  if (duty.registryWrite && standing.mayWriteRegistry) return true;
  if (duty.entry !== undefined && standing.mayCallEntry(duty.entry)) return true;
  return (duty.decisions ?? []).some((decision) => standing.mayMakeDecision(decision));
}

export interface QueueLine<Spec> {
  spec: Spec;
  reading: QueueReading;
}

/** 有件数的几行谁在上面：最久的那件等得越久越靠前；答不出等了多久的排在答得出的后面，彼此按件数。 */
export function byUrgency<Spec>(lines: readonly QueueLine<Spec>[], now: number): QueueLine<Spec>[] {
  return [...lines].sort((left, right) => {
    const leftWait = longestWaitOf(left.reading, now);
    const rightWait = longestWaitOf(right.reading, now);
    if (leftWait !== null && rightWait !== null) return rightWait - leftWait;
    if (leftWait !== null) return -1;
    if (rightWait !== null) return 1;
    return (right.reading.kind === 'count' ? right.reading.total : 0) - (left.reading.kind === 'count' ? left.reading.total : 0);
  });
}

export interface QueueGroups<Spec> {
  /** 有件数的，已按急缓排好。 */
  waiting: QueueLine<Spec>[];
  empty: Spec[];
  loading: Spec[];
  /** 读不到的三种，各说各的。 */
  unconfigured: Spec[];
  denied: Spec[];
  unavailable: Spec[];
}

export function groupedQueues<Spec>(lines: readonly QueueLine<Spec>[], now: number): QueueGroups<Spec> {
  const groups: QueueGroups<Spec> = { waiting: [], empty: [], loading: [], unconfigured: [], denied: [], unavailable: [] };
  for (const line of lines) {
    switch (line.reading.kind) {
      case 'count':
        if (line.reading.total > 0) groups.waiting.push(line);
        else groups.empty.push(line.spec);
        break;
      default:
        groups[line.reading.kind].push(line.spec);
    }
  }
  groups.waiting = byUrgency(groups.waiting, now);
  return groups;
}

/** 页头那一句：这个人现在有几件事、最久的等了多久。还有队列没读完时先不下结论。 */
export function standingSentence<Spec>(groups: QueueGroups<Spec>, now: number): string {
  if (groups.loading.length > 0) return '正在看有什么在等你处理…';
  const total = groups.waiting.reduce((sum, line) => sum + (line.reading.kind === 'count' ? line.reading.total : 0), 0);
  const unread = groups.unconfigured.length + groups.denied.length + groups.unavailable.length;
  if (total === 0) {
    return unread === 0 ? '现在没有在等你处理的事' : `读到的队列里没有在等你处理的事，另有 ${unread} 支队列没读到`;
  }
  const waits = groups.waiting.map((line) => longestWaitOf(line.reading, now)).filter((wait): wait is number => wait !== null);
  const count = `${total}${groups.waiting.some((line) => line.reading.kind === 'count' && line.reading.atLeast) ? '+' : ''}`;
  if (waits.length === 0) return `有 ${count} 件事在等你处理`;
  const lowerBound = groups.waiting.some((line) => waitIsLowerBound(line.reading));
  return `有 ${count} 件事在等你处理，最久的一件${lowerBound ? '至少' : '已经'}等了 ${waitText(Math.max(...waits))}`;
}
