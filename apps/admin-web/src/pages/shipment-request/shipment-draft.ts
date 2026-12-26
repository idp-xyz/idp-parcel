// 运单页那几张表单送出去的是什么、答回来怎么说。纯逻辑，不带 React，node:test 直接钉。
//
// 一张表单可以连着办几件（一次取消几件包裹、一次给几件定去向）：各件各算各的，一件没成不拦后面的；断了、登录过期、没有权限才整张停下。

import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import {
  cancelParcel,
  completeManualReview,
  completePostIntakeDisposition,
  decideCancellationOrderConflict,
  decidePostIntakeDisposition,
  disposeShipmentRequest,
  findPostIntakeManualItemsOfParcel,
  findShipmentRequestView,
  handleControlReleaseRefusal,
  registerPostIntakeManualItemResult,
  rejectShipmentRequest,
  supplementShipmentRequest,
  withdrawShipmentRequest,
  type AuthorizedDispositionChoice,
  type AuthorizedDispositionQueueEntry,
  type CancellationOrderConflictRow,
  type CancellationResponseBody,
  type CancellationOrderDecision,
  type ControlReleaseRefusalAction,
  type ControlReleaseRefusalRow,
  type ManualItemOutcome,
  type OnBehalfSupplementDraft,
  type PostIntakeCompletionOutcomeKind,
  type PostIntakeDirection,
  type PostIntakeDispositionChainEntry,
  type PostIntakeDispositionDecisionDraft,
  type PostIntakeDispositionDecisionResponseBody,
  type PostIntakeDispositionRequestRow,
  type PostIntakeManualItemRow,
  type ShipmentRequestDetail,
  type ShipmentRequestSummary,
} from './api';
import { cancellationDraftOf, withdrawalDraftOf, type OnBehalfInstruction } from './on-behalf';
import { actionLabel, completionDraftOf, completionLabel, directionLabel, manualItemKeyOf, manualOutcomeLabel, manualResultDraftOf, ownerLabel } from './post-intake-disposition';
import { requestAcceptanceRerun, rerunOutcomeText, type StalledAcceptanceEntry } from './stalled-acceptance';
import { problemMessage } from './words';

/** 一件办下来：成没成、怎么说。`stop` 的是没有答案，后面的几件先不办。 */
export interface Reading {
  done: boolean;
  text: string;
  stop?: boolean;
  /** 没成，但已经有了定论：再按一次也不会变，不再送。 */
  over?: boolean;
  /** 停下来了，但答复是有的：这一件没收，后面几件都靠它。 */
  refused?: boolean;
  /** 在门口就被挡下来的（没登录、没授予）：这一次没收；上一次没等到答复的，还是说不准。 */
  barred?: boolean;
  /** 逐条列出来的缘故。 */
  lines?: readonly string[];
  /** 记在哪一笔面单交易上：点开它看现在怎样。 */
  transaction?: string;
  /** 停在哪一次比价上；`parcels` 是那一次送的几件，接着定的时候还是它们。 */
  decision?: string;
  parcels?: readonly string[];
  /** 办出来的那一张的号：办好以后接着打开它。 */
  opens?: string;
}
export interface ShipmentJob {
  key: string;
  /** 一张表单办几件时，这一件叫什么。 */
  name?: string;
  /** 送的内容；没等到答复、内容又没变的那一次重送沿用原来的时刻。 */
  content: unknown;
  run: (at: string) => Promise<Reading>;
}
export interface Settled extends Reading {
  key: string;
  name?: string;
  content: string;
  at: string;
  /** 送出去过、没等到答复：说不准登没登上。 */
  unsure?: boolean;
}

/** 一件一件办。办成了的不再送；答出「没成」的往下走；没有答案的停在那里，再按一次从它接着。 */
export async function runShipmentJobs(jobs: readonly ShipmentJob[], pressed: string, landed: Map<string, Settled>, going: () => boolean = () => true, step: (at: number) => void = () => undefined): Promise<string> {
  for (const [index, job] of jobs.entries()) {
    if (!going()) return '';
    const content = JSON.stringify(job.content);
    const before = landed.get(job.key);
    if ((before?.done || before?.over) && before.content === content) continue;
    const at = before?.stop && before.content === content ? before.at : pressed;
    step(index + 1);
    const reading = await job.run(at);
    const unsure = !reading.done && !!(reading.barred ? before?.unsure && before.content === content : reading.stop && !reading.refused);
    landed.set(job.key, { ...reading, key: job.key, name: job.name, content, at, ...(unsure ? { unsure } : {}) });
    if (reading.stop) return reading.text;
  }
  return '';
}

/** 没有业务答案的几种。 */
export function unread(answer: Exclude<ApiResult<unknown>, { kind: 'outcome' }>, problems: Readonly<Record<string, string>> = {}): Reading {
  const barred = (text: string): Reading => ({ done: false, stop: true, barred: true, text });
  switch (answer.kind) {
    case 'callerProblem':
      return { done: false, text: problems[answer.code] ?? problems[String(answer.status)] ?? problemMessage(answer.code) };
    case 'loginRequired':
      return barred('登录过期了，重新登录后再试。');
    case 'notGranted':
      return barred('你没有办这件事的权限，请管理员在「操作者与授予」里授予。');
    case 'unconfigured':
      return barred('这台管理台还没接上操作者登录渠道，请部署的人配置后再试。');
    default:
      return { done: false, stop: true, text: '没有等到答复。再按一次接着办，办过的不会重复。' };
  }
}
export type Said = Reading | string;
/** 有答案的按结果码说；只写一句话的算没成。认不得的码照实报出来，不当成办好了。 */
export function read<Body extends { outcome: string }>(answer: ApiResult<Body>, words: Readonly<Record<string, Said | ((body: Body) => Said)>>, problems?: Readonly<Record<string, string>>): Reading {
  if (answer.kind !== 'outcome') return unread(answer, problems);
  const found = words[answer.body.outcome];
  const said = typeof found === 'function' ? found(answer.body) : found;
  if (said === undefined) return { done: false, text: `系统答了一个这一页不认得的结果（${answer.body.outcome}）。刷新看看这一票现在怎样。` };
  return typeof said === 'string' ? { done: false, text: said } : said;
}
export const good = (text: string): Reading => ({ done: true, text });
const decided = (kind?: string) => (kind ? `（${labelFor(kind)}）` : '');

const newVersion = '客户已经交了新的一版，你看的这一版不作数了。关掉重新打开，照新的来。';
const raced = '刚才有别人也在改这一票，这次没记上。再按一次。';
const gone = '清单上已经没有这一笔了，可能刚被别人办了。刷新看看。';

// ── 没受理的 ──
/** 授权册上一条都没登，和登了两条说不清照哪一条：都要配置员去商业规则里补齐，再按多少次都一样。 */
const unregistered = (what: string, action: string) => `公司还没登记谁可以${what}，系统不替公司默认。请配置员在「商业规则 › 授权规则」里授权「${action}」。`;
/** 公司登过授权规则，里头却没有这一样：是缺一条授权，不是这个人不行（人不行答的是另一种）。 */
const withheld = (action: string) => `公司现行的授权规则里没有「${action}」这一条，这一票办不了。请配置员在「商业规则 › 授权规则」里补上。`;
const doubled = (action: string) => `「${action}」同时有两条授权在用，说不清照哪一条。请配置员在「商业规则 › 授权规则」里停掉一条。`;
type Request = Pick<ShipmentRequestSummary, 'shipmentRequestId' | 'submissionVersionId'>;
/** 版本取人看到的那一版：客户换了新版以后，照旧页面点下去的那一笔不会签到新版头上。 */
export const reviewedJob = ({ shipmentRequestId, submissionVersionId }: Request, reason: string): ShipmentJob => {
  const draft = { shipmentRequestId, submissionVersionId, reason: reason.trim() };
  return {
    key: 'reviewed',
    content: draft,
    run: async () =>
      read(await completeManualReview(draft), {
        RECORDED: good('记下了。系统接着判断能不能受理，过几秒看结果。'),
        ALREADY_COMPLETED: good('这一版已经有人记过了，没有再记一次。'),
        TASK_ALREADY_CLOSED: (body) => `这一票已经有结果了${decided(body.decisionKind)}，不用再复核。`,
        VERSION_SUPERSEDED: newVersion,
        REVISION_CONFLICT: raced,
        NOT_AUTHORIZED: withheld('人工复核'),
        AUTHORITY_RULES_NOT_CONFIGURED: unregistered('复核', '人工复核'),
        AUTHORITY_APPLICABILITY_CONFLICT: doubled('人工复核'),
      }),
  };
};
export const rejectJob = ({ shipmentRequestId }: Request, reason: string): ShipmentJob => {
  const draft = { shipmentRequestId, reason: reason.trim() };
  return {
    key: 'reject',
    content: draft,
    run: async () =>
      read(await rejectShipmentRequest(draft), {
        FORMED: good('已经拒绝。'),
        TASK_ALREADY_CLOSED: (body) => (body.decisionKind === 'REJECTED' ? good('这一票之前已经拒绝了，没有再记一次。') : `这一票已经有结果了${decided(body.decisionKind)}，拒绝不了。`),
        NOT_AUTHORIZED: withheld('主动拒绝'),
        UNDECIDED: '这次没定下来，不算拒绝。过一会儿再试。',
      }),
  };
};

export const dispositionWords: Record<AuthorizedDispositionChoice, string> = { REJECT: '拒绝这一票', CUSTOMER_SUPPLEMENT: '让客户补' };
export const restrictedJob = ({ shipmentRequestId, submissionVersionId }: AuthorizedDispositionQueueEntry, choice: AuthorizedDispositionChoice, reason: string): ShipmentJob => {
  const draft = { shipmentRequestId, submissionVersionId, choice, reason: reason.trim() };
  const money = (body: { compensationReference?: string; controlReleaseNotAccepted?: boolean }) =>
    body.controlReleaseNotAccepted ? '占着的钱结算那边没有放掉，记进了「占着的钱没放」。' : body.compensationReference ? '占着的钱还在放，系统会接着办。' : '';
  return {
    key: 'restricted',
    content: draft,
    run: async () =>
      read(await disposeShipmentRequest(draft), {
        RECORDED: (body) => good((choice === 'REJECT' ? '已经拒绝。' : '转成等客户补资料了。钱到账以后系统不会自己重判：在「补充资料」里请它重新判断。') + money(body)),
        ALREADY_DISPOSED: (body) => (body.dispositionChoice === choice ? good('之前已经这样定过了，没有再记一次。') : `之前已经有人定过了${body.dispositionChoice ? `：${dispositionWords[body.dispositionChoice]}` : ''}，这次没有记。`),
        TASK_ALREADY_CLOSED: (body) => `这一票已经有结果了${decided(body.decisionKind)}，不用再定。`,
        VERSION_SUPERSEDED: newVersion,
        NOT_WAITING_ON_DISPOSITION: '这一票现在不在等人定去向，这次没有记。刷新看它停在哪。',
        REVISION_CONFLICT: raced,
        NOT_AUTHORIZED: withheld('付款检查没过时定去向'),
        AUTHORITY_RULES_NOT_CONFIGURED: unregistered('定去向', '付款检查没过时定去向'),
        AUTHORITY_APPLICABILITY_CONFLICT: doubled('付款检查没过时定去向'),
      }),
  };
};

export const rerunJob = (row: StalledAcceptanceEntry, reason: string): ShipmentJob => ({
  key: 'rerun',
  content: [row.shipmentRequestId, row.submissionVersionId, reason.trim()],
  run: async () => {
    const answer = await requestAcceptanceRerun(row, reason);
    if (answer.kind !== 'outcome') return unread(answer);
    return { done: answer.body.outcome === 'ACCEPTANCE_RERUN_REQUESTED', text: rerunOutcomeText(answer.body) };
  },
});

// ── 占着的钱 ──
export const releaseWords: Record<ControlReleaseRefusalAction, string> = { RELEASE_AT_SETTLEMENT: '现在放掉', MARK_HANDLED: '已经处理过，只记一笔' };
export const releaseJob = ({ shipmentRequestId, submissionVersionId, controlResultId }: ControlReleaseRefusalRow, action: ControlReleaseRefusalAction, basis: string): ShipmentJob => {
  const draft = { shipmentRequestId, submissionVersionId, controlResultId, action, basis: basis.trim() };
  return {
    key: 'release',
    content: draft,
    run: async () =>
      read(
        await handleControlReleaseRefusal(draft),
        {
          HANDLED: good(action === 'RELEASE_AT_SETTLEMENT' ? '占着的钱放掉了。' : '记下了，这一笔不再列出来。'),
          ALREADY_HANDLED: (body) => good(`这一笔已经处理过了${body.handledAt ? `（${body.handlingKind === 'MARKED_HANDLED' ? '标记已处理' : '放掉了'}，${formatInstant(body.handledAt)}）` : ''}，没有再记一次。`),
          RELEASE_NOT_SETTLED: '结算那边这次没说放没放掉，什么都没记。过一会儿再试。',
          RELEASE_REFUSED_AGAIN: '结算那边又没让放，什么都没记；再试还是一样。先在结算那边弄清原因、手工放掉，再选「已经处理过」。',
        },
        { SHIPMENT_REQUEST_NOT_VISIBLE: gone },
      ),
  };
};

// ── 收寄以后定去向 ──
export const directionHints: Record<PostIntakeDirection, string> = {
  CONTINUE: '照原来的送，客户的要求不办',
  INTERCEPT: '先扣在网点，等下一步',
  REDIRECT: '换一个目的地接着送',
  RETURN: '退回去',
  TERMINATE_SERVICE: '不送也不退：销毁、弃件',
};
/** 去向定下以后要谁去办。 */
const ownersOf = (body: PostIntakeDispositionDecisionResponseBody) => (body.decision?.ownerRequests ?? []).map(({ owner, action }) => `${ownerLabel(owner)}要${actionLabel(action)}`).join('，');
const decidedAs = (body: PostIntakeDispositionDecisionResponseBody) => (body.decision ? `第 ${body.decision.version} 次，${directionLabel(body.decision.direction)}` : '');
function directionJob(key: string, name: string | undefined, draft: PostIntakeDispositionDecisionDraft): ShipmentJob {
  const sameAs = (body: PostIntakeDispositionDecisionResponseBody) => body.decision?.direction === draft.direction && (body.decision?.destination ?? '') === (draft.destination ?? '');
  return {
    key,
    name,
    content: draft,
    run: async () =>
      read(
        await decidePostIntakeDisposition(draft),
        {
          DECIDED: (body) => good(`定了${directionLabel(draft.direction)}${ownersOf(body) ? `，接着${ownersOf(body)}` : ''}。`),
          ALREADY_DECIDED: good('之前已经这样定过了，没有再记一次。'),
          REQUEST_ALREADY_ANSWERED: (body) => (sameAs(body) ? good('之前已经这样定过了，没有再记一次。') : `这个要求已经有人定过了${body.decision ? `（${decidedAs(body)}）` : ''}，这次没有记。`),
          PREDECESSOR_MOVED: (body) => `你打开以后又有人定过了${body.decision ? `（${decidedAs(body)}）` : ''}，这次没有记。关掉重新打开，照最新的再定。`,
          BOUNDARY_NOT_CROSSED: '这件货还没收寄，不用定去向。要停就取消它。',
          FINAL_OUTCOME_STANDS: '这件货已经签收、退到、取消或终止了，去向改不了，这次没有记。',
        },
        { POST_INTAKE_DISPOSITION_REQUEST_NOT_VISIBLE: gone },
      ),
  };
}
const toward = (direction: PostIntakeDirection, destination: string) => (direction === 'REDIRECT' ? { destination: destination.trim() } : {});
/** 回应客户的要求：几件一起定，各记各的。 */
export const directionJobs = (rows: readonly PostIntakeDispositionRequestRow[], nameOf: (parcelId: string) => string, direction: PostIntakeDirection, destination: string, basis: string): ShipmentJob[] =>
  rows.map((row) =>
    directionJob(`stop|${row.parcelId}|${row.requestKey}`, rows.length > 1 ? nameOf(row.parcelId) : undefined, {
      parcel: row.parcelId,
      supersedes: row.currentVersion,
      direction,
      requestKey: row.requestKey,
      ...toward(direction, destination),
      basis: basis.trim(),
    }),
  );
/** 改去向：照打开时的那一次接着往下定，不带客户的要求，算我们自己定的。 */
export const redirectJob = (parcelId: string, chain: readonly PostIntakeDispositionChainEntry[], direction: PostIntakeDirection, destination: string, basis: string): ShipmentJob =>
  directionJob('redirect', undefined, { parcel: parcelId, supersedes: chain.reduce((latest, entry) => Math.max(latest, entry.version), 0), direction, ...toward(direction, destination), basis: basis.trim() });

export const completeJob = (parcelId: string, chain: readonly PostIntakeDispositionChainEntry[], outcome: PostIntakeCompletionOutcomeKind, evidence: string, occurredAt: string): ShipmentJob => {
  const draft = completionDraftOf(parcelId, chain, outcome, evidence, occurredAt);
  return {
    key: 'complete',
    content: draft,
    run: async () =>
      read(await completePostIntakeDisposition(draft), {
        COMPLETION_REGISTERED: good(`登好了：${completionLabel(outcome)}。这件货到此为止，收不收钱照计费规则算。`),
        COMPLETION_CORRECTED: good('照这次填的更正了，上一次登的留着。'),
        ALREADY_REGISTERED: good('一样的结果之前登过了，没有再记一次。'),
        NO_DISPOSITION: '这件货还没定去向，先定了再登。',
        DISPOSITION_MOVED: '你打开以后去向又改过，这次没有记。关掉重新打开再登。',
        OUTCOME_DOES_NOT_FIT_DISPOSITION: '这个结果和现在的去向对不上，这次没有记。比如退运路上丢了：先把去向改成终止服务，再登丢失。',
        OCCURRENCE_TIME_NOT_ACCEPTED: '办完的时间不对：不能晚于现在，退到的时间也不能早于定退运那一刻。',
        FINAL_OUTCOME_STANDS: (body) => `这件货已经有结果了${body.final ? `（${labelFor(body.final.outcome)}）` : ''}，这次没有记。签收是登错的，先到「运输」的派送里撤销那次签收。`,
        FINAL_RULE_UNCONFIGURED: '这一票用的接单规则包没登终局规则，这件货收不了尾，这次没有记。请配置员在规则包里登上。',
        FINAL_RULE_NOT_DECLARED: '这一票用的接单规则包没写这种结果算不算终局，这次没有记。请配置员在规则包里补上。',
      }),
  };
};

export const itemJob = (row: PostIntakeManualItemRow, outcome: ManualItemOutcome, note: string, node: string): ShipmentJob => {
  const draft = manualResultDraftOf(row, outcome, note, node);
  return {
    key: 'item',
    content: draft,
    run: async () => {
      const answer = await registerPostIntakeManualItemResult(draft);
      if (answer.kind === 'outcome') return good(answer.status === 201 ? `记下了：${manualOutcomeLabel(outcome)}。${outcome === 'UNABLE' ? '原因写在运单上，请定去向的人看看要不要改去向。' : ''}` : '一样的结果之前登过了，没有再记一次。');
      if (answer.kind === 'callerProblem' && answer.status === 409) {
        // 登过了：可能是自己没等到答复的那一次，也可能是别人。照册上现在的说，不猜是谁。
        const now = await findPostIntakeManualItemsOfParcel(row.parcelId);
        const kept = now.kind === 'outcome' ? now.body.items.find((item) => manualItemKeyOf(item) === manualItemKeyOf(row))?.result : undefined;
        if (kept?.outcome === outcome) return good(`之前已经登过${manualOutcomeLabel(kept.outcome)}了，照那一次写的：${kept.note}`);
        if (kept) return { done: false, text: `这一项已经登成了${manualOutcomeLabel(kept.outcome)}（${kept.note}），这次没有记。` };
      }
      return unread(answer, {
        POST_INTAKE_MANUAL_ITEM_NOT_VISIBLE: gone,
        GOODS_ELSEWHERE: '货不在你选的那个网点，这次没有记。关掉重新打开，看清货在哪再登；办不了就登「办不了」。',
        NODE_NOT_STATED: '要选在哪个网点办的。',
        409: '这一项已经登过另一个结果，这次没有记。刷新看现在的结果。',
      });
    },
  };
};

export const conflictWords: Record<CancellationOrderDecision, string> = { CANCELLATION_NOT_UPHELD: '取消不算数', BOUNDARY_FACT_REFERRED: '取消算数' };
export const conflictJob = (row: CancellationOrderConflictRow, decision: CancellationOrderDecision, basis: string): ShipmentJob => ({
  key: 'conflict',
  content: [row.parcelId, row.boundaryKind, row.boundaryRef, row.cancellation, decision, basis.trim()],
  run: async () =>
    read(
      await decideCancellationOrderConflict(row, decision, basis.trim()),
      {
        DECIDED: good(decision === 'CANCELLATION_NOT_UPHELD' ? '取消作废了。这件货转成「客户要停」，等着定去向。' : '取消照旧算数。收寄的记录留给登它的那一方更正。'),
        ALREADY_DECIDED: (body) => (!body.decisionKind || body.decisionKind === decision ? good('之前已经这样定过了，没有再记一次。') : `之前已经有人定过了：${conflictWords[body.decisionKind]}，这次没有记。`),
      },
      { CANCELLATION_ORDER_CONFLICT_NOT_VISIBLE: gone },
    ),
});

// ── 替客户办 ──
/** 换过原因再送会撞上自己上一次那一份：到运单上看它现在怎样，已经办成的照实说。 */
async function standingOf(shipmentRequestId: string): Promise<ShipmentRequestDetail | null> {
  const answer = await findShipmentRequestView(shipmentRequestId);
  return answer.kind === 'outcome' ? answer.body.request : null;
}
export const withdrawJob = (shipmentRequestId: string, instruction: OnBehalfInstruction): ShipmentJob => {
  const draft = withdrawalDraftOf(shipmentRequestId, instruction);
  const settled = async (otherwise: string): Promise<Reading> => {
    const now = await standingOf(shipmentRequestId);
    if (now?.state === 'WITHDRAWN') return good('这一票之前已经撤回了，没有再记一次。');
    return { done: false, text: now && now.state !== 'SUBMITTED' ? `这一票已经${labelFor(now.state)}，撤回不了。${now.state === 'ACCEPTED' ? '要停就取消包裹。' : ''}` : otherwise };
  };
  return {
    key: 'withdraw',
    content: draft,
    run: async () => {
      const answer = await withdrawShipmentRequest(draft);
      if (answer.kind === 'outcome' && answer.body.outcome === 'DECISION_ALREADY_FORMED') return settled('这一票已经有结果了，撤回不了。刷新看看。');
      if (answer.kind === 'outcome' && answer.body.outcome === 'SOURCE_CONFLICT') return settled('这一票之前提过一次撤回，写的原因和这次不一样，还没办成。把原因改回那一次的再按。');
      return read(answer, {
        FORMED: (body) =>
          good('撤回了，不再等受理。' + (body.controlReleaseNotAccepted ? '占着的钱结算那边没有放掉，记进了「占着的钱没放」。' : body.compensationReference ? '占着的钱还在放，系统会接着办。' : '')),
        NOT_AUTHORIZED: '按公司登的授权规则，这一票不能替客户撤回。',
        UNDECIDED: '这次没定下来，还没撤回。原样再按一次。',
      });
    },
  };
};

const cancelPending: Readonly<Record<string, string>> = {
  AUTHORITY_UNCONFIGURED: '公司还没登记谁可以取消，系统不替公司默认。请配置员在「商业规则」里登取消的授权规则，再试也一样。',
  CARRIER_PICKUP_PENDING: '承运商收没收件还没确认，先不取消。等收件记录确认了再来。',
};
export const cancelJobs = (shipmentRequestId: string, parcels: readonly string[], nameOf: (parcelId: string) => string, instruction: OnBehalfInstruction): ShipmentJob[] =>
  parcels.map((parcelId) => ({
    key: `cancel|${parcelId}`,
    name: nameOf(parcelId),
    content: [parcelId, instruction.reason.trim(), instruction.original.trim()],
    run: async (at) => {
      const send = () => cancelParcel(cancellationDraftOf(shipmentRequestId, parcelId, instruction, new Date(at)));
      let answer = await send();
      if (unsent(answer)) {
        // 取消成立了、通知却没发出去：原样再交一次就是重发，不会取消两次。
        const again = await send();
        if (unsent(again)) return { done: false, text: '取消成立了，只是通知还没发出去。再按一次会重发，不会取消两次' };
        if (again.kind !== 'outcome') answer = again;
      }
      return withCancelStanding(
        read(answer, {
          PARCEL_CANCELLED: good('取消了，不再寄送'),
          DISPOSITION_PENDING: good('已经收寄，取消不了，转成「客户要停」等着定去向'),
          EXISTING_RESULT: (body) => (body.cancellationId ? good('之前已经取消了') : body.intakeVersion ? good('之前已经提过要停，等着定去向') : '之前提过一次取消，照规则没让取消'),
          CANCELLATION_REFUSED: '按现在的规则取消不了：没授权取消，或者承运商已经收件',
          CANCELLATION_UNDECIDED: (body) => cancelPending[body.pendingReason ?? ''] ?? '这次没定下来，还没取消。原样再按一次',
          REQUEST_CONFLICT: 'REQUEST_CONFLICT',
          REQUEST_NOT_ACCEPTED: '没有受理：缺了原因或时间',
          REQUEST_ENDED: '这一票已经撤回或拒绝，不用取消',
          REQUEST_AWAITING_DECISION: '这一票还没受理，用「撤回运单」',
          FINAL_OUTCOME_STANDS: '已经签收、退到、取消或终止了，取消不了',
        }),
        shipmentRequestId,
        parcelId,
      );
    },
  }));
const unsent = (answer: ApiResult<CancellationResponseBody>) => answer.kind === 'outcome' && !!answer.body.handoffReference;
async function withCancelStanding(reading: Reading, shipmentRequestId: string, parcelId: string): Promise<Reading> {
  if (reading.text !== 'REQUEST_CONFLICT') return reading;
  const parcel = (await standingOf(shipmentRequestId))?.declaredParcels.find((p) => p.parcelId === parcelId);
  if (parcel?.cancelledAt) return good('之前已经取消了');
  if (parcel?.stopRequestedAt) return good('之前已经提过要停，等着定去向');
  return { done: false, text: '这件之前提过一次取消，写的原因和这次不一样，结果照那一次' };
}

export const supplementJob = (draft: OnBehalfSupplementDraft): ShipmentJob => ({
  key: 'supplement',
  content: draft,
  run: async () =>
    read(await supplementShipmentRequest(draft), {
      SUPPLEMENT_RECORDED: good('补上了。系统照新的一版重新判断，过几秒看结果。'),
      SUPPLEMENT_ALREADY_HANDLED: good('这份资料之前已经补过了，没有再记一次。'),
      SUPPLEMENT_SOURCE_CONFLICT: '你打开的那一版上已经补过别的内容，这次没有记。关掉重新打开，照现在的再补。',
      SUPPLEMENT_BASIS_STALE: '这一票已经换了新的一版，这次没有记。关掉重新打开，照现在的再补。',
      SUPPLEMENT_BOUNDARY_CHANGED: '补资料不能多几件或少几件。包裹有变，另建一票。',
      SUPPLEMENT_DECISION_ALREADY_FORMED: (body) => `这一票已经有结果了${decided(body.decisionKind)}，补不了。`,
      SUPPLEMENT_UNDECIDED: '这次没记上，运单没动。原样再按一次。',
    }),
});
