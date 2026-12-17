// 办理一项追偿的判读与措辞：走到哪一步、下一步该谁做什么、最晚哪天、每一次通知与索赔走到哪、能接着记什么、各口的答复怎么说。
// 码一律取后端封闭词（domain 的 RecoveryStepKind、RecoveryMilestone、RecoveryReceipt、RecoveryAnswer 与 application 的各结果词），
// 查不到的码原样露出来。纯函数，node:test 直接跑；取数与摆放在 RecoveriesWorkbench.tsx 与 RecoveryDetail.tsx。
//
// 期限过了只说过了，不替人下结论：对方可以不按期限拒赔，也可以同意延期，认不认由它答。

import { formatInstant } from '../moment';
import { formatMoney } from '../settlement/money';
import type { RecoveryDueRecord, RecoveryMatterRecord } from './case-api';
import type {
  AgreedDeadlinesRecord,
  RecoveryActionRecord,
  RecoveryDeadlineRecord,
  RecoveryDecisionResponseBody,
  RecoveryDescriptionRecord,
} from './recovery-api';

export const noticeStep = 'PRELIMINARY_NOTICE';
export const assertionStep = 'FORMAL_ASSERTION';
export const recoverySteps: readonly string[] = [noticeStep, assertionStep];

export const recoveryMilestoneScope = 'claim-recovery';
export const recoveryAnswerScope = 'recovery-answer';

/** 一步的名字；通知只是先告诉对方出了事，不能当作已经提出索赔。 */
export const recoveryStepLabels: Readonly<Record<string, string>> = { [noticeStep]: '先行通知', [assertionStep]: '正式索赔' };

/** 期限句子里的动词。 */
const stepVerbs: Readonly<Record<string, string>> = { [noticeStep]: '通知对方', [assertionStep]: '提出索赔' };

export function recoveryStepLabel(kind: string): string {
  return recoveryStepLabels[kind] ?? kind;
}

// ---- 期限 ----

const dayMs = 86_400_000;

/** 剩这么多天起算快到了，只用来把那一行亮出来；期限本身由协议与对方定。 */
const soonDays = 3;

export type DueStanding = 'OVERDUE' | 'SOON' | 'AHEAD';

export function dueStanding(at: string, now: Date): DueStanding {
  const left = Date.parse(at) - now.getTime();
  if (left <= 0) return 'OVERDUE';
  return left <= soonDays * dayMs ? 'SOON' : 'AHEAD';
}

export function daysLeftText(at: string, now: Date): string {
  const left = Date.parse(at) - now.getTime();
  if (left <= 0) return '已经过了';
  return left < dayMs ? '不到一天了' : `还有 ${Math.floor(left / dayMs)} 天`;
}

/** 「2026-12-20 00:00 前通知对方，还有 2 天」。期限只到分钟：它多半就是某天结束的那一刻。 */
export function dueText(due: RecoveryDueRecord, now: Date): string {
  return `${formatInstant(due.at, { precision: 'minute' })} 前${stepVerbs[due.kind] ?? due.kind}，${daysLeftText(due.at, now)}`;
}

const receiptTexts: Readonly<Record<string, string>> = { SENT: '发出就算', DELIVERED: '送达才算', ACKNOWLEDGED: '对方确认收到才算' };
export const recoveryReceiptOptions = Object.entries(receiptTexts).map(([value, label]) => ({ value, label }));

const startTexts: Readonly<Record<string, string>> = { SERVICE: '它承运或办理的那天', DELIVERY: '签收那天' };

/** 一个期限凭什么定在这一天。 */
export function deadlineBasisText(deadline: RecoveryDeadlineRecord): string {
  const counts = receiptTexts[deadline.metBy] ?? deadline.metBy;
  switch (deadline.source) {
    case 'AGREEMENT':
      return `协议约定从${startTexts[deadline.startsFrom ?? ''] ?? deadline.startsFrom ?? '起算日'}（${deadline.startedAt ? formatInstant(deadline.startedAt, { precision: 'day' }) : '—'}）数起 ${deadline.days ?? '—'} 天，${counts}`;
    case 'EXTENDED':
      return `对方同意延期：${deadline.basis}；${counts}`;
    default:
      return `照「${deadline.basis}」登的，${counts}`;
  }
}

/** 同一步的期限：此刻有效的是最后一版，先前各版新的在前。 */
export interface RecoveryDeadlineLine {
  kind: string;
  current: RecoveryDeadlineRecord;
  earlier: RecoveryDeadlineRecord[];
}

export function deadlineLines(deadlines: readonly RecoveryDeadlineRecord[]): RecoveryDeadlineLine[] {
  return recoverySteps.flatMap((kind) => {
    const versions = deadlines.filter((deadline) => deadline.kind === kind).reverse();
    return versions.length === 0 ? [] : [{ kind, current: versions[0], earlier: versions.slice(1) }];
  });
}

/** 协议此刻算得出、而这一项还没有记下的那几步：立项时还没签收的，签收之后在这里补上；协议算出的日子变了的也要重记。 */
export function deadlinesToCompute(matter: Pick<RecoveryDescriptionRecord, 'deadlines'>, agreed: AgreedDeadlinesRecord | undefined): RecoveryDeadlineRecord[] {
  const lines = deadlineLines(matter.deadlines);
  return (agreed?.deadlines ?? []).filter((computed) => {
    const current = lines.find((line) => line.kind === computed.kind)?.current;
    // 人登的与对方同意延的都比协议晚说一句，不拿协议的日子去顶它们。
    return current === undefined || (current.source === 'AGREEMENT' && Date.parse(current.at) !== Date.parse(computed.at));
  });
}

/** 协议没写、或还算不出日子时的一句；算得出的没有要说的。 */
export function agreedNote(agreed: AgreedDeadlinesRecord | undefined, underAgreement: boolean): string | null {
  if (!underAgreement || agreed === undefined) return null;
  switch (agreed.state) {
    case 'NOT_STATED':
      return '协议没有写这种损失最晚哪天要提。对方另外说过的，登一个期限。';
    case 'AWAITING_DELIVERY': {
      const notice = agreed.noticeDays ? `${agreed.noticeDays} 天内先通知、` : '';
      return `协议约定从${startTexts[agreed.startsFrom ?? ''] ?? '签收那天'}数起，${notice}${agreed.claimDays ?? '—'} 天内提出索赔。这件包裹还没有签收，签收之后回这里算出日子。`;
    }
    default:
      return null;
  }
}

// ---- 通知与索赔 ----

/** 一次通知或索赔：同一次的几步按先后。followUps 是此刻还能接着记的几步。 */
export interface RecoveryAttempt {
  kind: string;
  attempt: number;
  steps: RecoveryActionRecord[];
  followUps: string[];
}

/** 接着记的几步在按钮上的说法。 */
export const followUpLabels: Readonly<Record<string, string>> = {
  DELIVERED: '送到了',
  ACKNOWLEDGED: '对方确认收到',
  DELIVERY_FAILED: '没送到',
};

/** 与 domain.RecoveryMatter 的 RecordAction 同一套：没发出去的没有下文；对方确认了、或没送到的到头了；送到之后不会再没送到。 */
function followUpsOf(steps: readonly RecoveryActionRecord[]): string[] {
  const done = new Set(steps.map((step) => step.milestone));
  if (!done.has('SUBMITTED') || done.has('ACKNOWLEDGED') || done.has('DELIVERY_FAILED')) return [];
  return done.has('DELIVERED') ? ['ACKNOWLEDGED'] : ['DELIVERED', 'ACKNOWLEDGED', 'DELIVERY_FAILED'];
}

/** 新的一次在前。 */
export function recoveryAttempts(actions: readonly RecoveryActionRecord[]): RecoveryAttempt[] {
  const attempts = new Map<string, RecoveryActionRecord[]>();
  for (const action of actions) {
    const key = `${action.kind}/${action.attempt}`;
    attempts.set(key, [...(attempts.get(key) ?? []), action]);
  }
  return [...attempts.values()].reverse().map((steps) => ({ kind: steps[0].kind, attempt: steps[0].attempt, steps, followUps: followUpsOf(steps) }));
}

/**
 * 期限要送达或对方确认才算，而东西已经发出去、还没记下送到：差的是回来记一笔，不是再发一次。通知的期限，正式索赔送到了也算，
 * 与 domain.RecoveryMatter 的 DeadlineMet 同一条。
 */
export function receiptOwed(deadline: RecoveryDeadlineRecord, attempts: readonly RecoveryAttempt[]): string | null {
  if (deadline.met) return null;
  const pending = attempts.some(
    (attempt) => (attempt.kind === deadline.kind || (deadline.kind === noticeStep && attempt.kind === assertionStep)) && attempt.followUps.includes(deadline.metBy),
  );
  if (!pending) return null;
  return deadline.metBy === 'ACKNOWLEDGED' ? '已经发出，还没记下对方确认收到。确认了就在下面那一次里记一笔，才算赶上。' : '已经发出，还没记下送到。送到了就在下面那一次里记一笔，才算赶上。';
}

/** 最早一次发出去的时刻；一次都没发出去时没有，也就还没有答复可记。 */
export function firstSubmittedAt(actions: readonly RecoveryActionRecord[]): string | undefined {
  return actions
    .filter((action) => action.milestone === 'SUBMITTED')
    .map((action) => action.occurredAt)
    .sort((left, right) => Date.parse(left) - Date.parse(right))[0];
}

function momentProblem(at: string, what: string, now: Date, notBefore?: string): string | null {
  if (at === '') return `请填${what}。`;
  if (Date.parse(at) > now.getTime()) return `${what}晚于现在，请核对。`;
  if (notBefore !== undefined && Date.parse(at) < Date.parse(notBefore)) return `${what}早于上一步（${formatInstant(notBefore)}），请核对。`;
  return null;
}

export interface RecoverySubmissionForm {
  sent: boolean;
  channel: string;
  content: string;
  reference: string;
  occurredAt: string;
}

export function submissionBlockedReason(form: RecoverySubmissionForm, now: Date): string | null {
  if (form.channel.trim() === '') return '请写怎么发的，例如邮件、对方的索赔系统。';
  if (form.content.trim() === '') return '请写发了什么，例如索赔函和哪几样附件。';
  return momentProblem(form.occurredAt, form.sent ? '发出的时间' : '没发出去的时间', now);
}

export function followUpBlockedReason(attempt: RecoveryAttempt, occurredAt: string, now: Date): string | null {
  return momentProblem(occurredAt, '时间', now, attempt.steps[attempt.steps.length - 1]?.occurredAt);
}

// ---- 对方答复 ----

export const recoveryAnswerCodes = ['UNDER_REVIEW', 'MORE_INFORMATION', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'REJECTED'] as const;

export interface RecoveryAnswerForm {
  answer: string;
  /** 部分认可的数，已换成最小单位；没填或读不成时是 null。 */
  acceptedMinor: bigint | null;
  reference: string;
  respondedAt: string;
  replyBy: string;
}

export function answerBlockedReason(
  form: RecoveryAnswerForm,
  matter: Pick<RecoveryDescriptionRecord, 'amount' | 'collectedMinor' | 'actions'>,
  now: Date,
): string | null {
  const { amount } = matter;
  if (form.answer === '') return '请选对方怎么答的。';
  const accepts = form.answer === 'ACCEPTED' || form.answer === 'PARTIALLY_ACCEPTED';
  if (accepts && amount === undefined) return '应追偿金额还没有核定，说不出对方认可的是哪个数。先核定，再记这次答复。';
  if (form.answer === 'PARTIALLY_ACCEPTED' && amount !== undefined) {
    if (form.acceptedMinor === null) return '请填对方认可多少。';
    if (form.acceptedMinor <= 0n || form.acceptedMinor >= BigInt(amount.totalMinor)) {
      return `部分认可的数要大于 0、小于应追偿的 ${formatMoney(amount.totalMinor, amount.currency)}；全部认可的选「全部认可」，一分不认的选「拒赔」。`;
    }
  }
  const accepted = form.answer === 'ACCEPTED' ? BigInt(amount?.totalMinor ?? '0') : form.answer === 'PARTIALLY_ACCEPTED' ? (form.acceptedMinor ?? 0n) : 0n;
  if ((accepts || form.answer === 'REJECTED') && accepted < BigInt(matter.collectedMinor)) return belowCollected;
  if (form.reference.trim() === '') return '请填对方答复的原件：邮件主题、来函编号或存档编号。';
  return momentProblem(form.respondedAt, '对方答复的时间', now, firstSubmittedAt(matter.actions));
}

const belowCollected = '已经收回的钱比这次认可的多。先到「收付款核销」撤掉多核的，再记这次答复。';

// ---- 钱 ----

/** 「已收回 100.00 CNY，还差 200.00 CNY」；对方还没认可时没有这一句。 */
export function collectionText(matter: Pick<RecoveryMatterRecord, 'amount' | 'acceptedMinor' | 'collectedMinor'>): string | null {
  const { amount, acceptedMinor, collectedMinor } = matter;
  if (amount === undefined || acceptedMinor === undefined) return null;
  const left = BigInt(acceptedMinor) - BigInt(collectedMinor);
  const collected = formatMoney(collectedMinor, amount.currency);
  return left <= 0n ? `已收回 ${collected}，收齐了` : `已收回 ${collected}，还差 ${formatMoney(left.toString(), amount.currency)}`;
}

/** 对方认可的钱还没收齐：此时不能结束。 */
export function stillOwed(matter: Pick<RecoveryDescriptionRecord, 'acceptedMinor' | 'collectedMinor'>): boolean {
  return matter.acceptedMinor !== undefined && BigInt(matter.acceptedMinor) > BigInt(matter.collectedMinor);
}

// ---- 下一步 ----

/** 列表「下一步」那一格：轮到谁、做什么。期限另有一列，不在这里重复。 */
export function recoveryNextStep(row: Pick<RecoveryMatterRecord, 'stage' | 'amount' | 'acceptedMinor' | 'collectedMinor'>): string {
  switch (row.stage) {
    case 'AMOUNT_PENDING':
      return '核定该向对方要多少';
    case 'TO_CLAIM':
      return '向对方提出索赔';
    case 'AWAITING_ANSWER':
      return '等对方答复';
    case 'MATERIALS_WANTED':
      return '补齐材料，再提一次';
    case 'AWAITING_PAYMENT':
      return collectionText(row) ?? '等对方付款';
    case 'REFUSED':
      return '定再提一次，还是不追了';
    default:
      return '—';
  }
}

// ---- 各口的答复 ----

export const recoveryRecorded = 'RECOVERY_RECORDED';
export const recoveryAlreadyOpen = 'RECOVERY_ALREADY_OPEN';

const refusalTexts: Readonly<Record<string, string>> = {
  PARCEL_NOT_FOUND: '认不出这件包裹，核对包裹号。',
  CLAIM_NOT_OF_PARCEL: '那项客户索赔索的不是这件包裹。',
  SUPPLIER_DID_NOT_SERVE: '没有查到这一家用这一版协议经手过这件包裹。重新查一次包裹再选。',
  INCOMPLETE: '内容没有写全，或时间对不上，请核对。',
  ALREADY_CLOSED: '这一项已经结束，不再往下记。还要追的，另外立一项。',
  AGREEMENT_STATES_NO_LIMIT: '协议没有写这一步最晚哪天，照往来文件登一个期限。',
  AWAITING_DELIVERY: '协议从签收那天数起，这件包裹还没有签收，算不出日子。',
  DEADLINE_NOT_LATER: '延期后的日子要晚于现在这个期限。',
  NO_DEADLINE_TO_EXTEND: '这一步还没有期限，谈不上延期；先登一个。',
  ATTEMPT_STEP_NOT_OPEN: '这一次已经有了结果，不能再往下记。要再提的，记一次新的。',
  NOT_SUBMITTED_YET: '还没有向对方发出过通知或索赔，没有答复可记。',
  AMOUNT_NOT_DECIDED: '应追偿金额还没有核定，说不出对方认可的是哪个数。先核定。',
  PARTIAL_AMOUNT_OUT_OF_RANGE: '部分认可的数要大于 0、小于应追偿金额。',
  BELOW_COLLECTED: belowCollected,
  ACCEPTED_AMOUNT_OUTSTANDING: '对方认可的钱还没有收齐，不能结束。',
};

/** 一步的答复说成话；办成了说 done 那一句。 */
export function recoveryDecisionText(body: RecoveryDecisionResponseBody, done: string): string {
  switch (body.outcome) {
    case recoveryRecorded:
      return done;
    case recoveryAlreadyOpen:
      return '这件包裹的这种损失已经在向这一家追，没有另立一项。';
    case 'RECOVERY_CHANGED':
      return '刚才有别人办过这一项，这次没有记下。已经换成最新的内容，看过之后再办。';
    case 'RECOVERY_NOT_FOUND':
      return '没有找到这一项追偿，刷新列表后再看。';
    case 'NOT_ACCEPTED':
      return `没有记下。${refusalTexts[body.refusal ?? ''] ?? body.refusal ?? '内容没有写全，请核对。'}`;
    default:
      return `系统答复 ${body.outcome}。`;
  }
}

// ---- 立项 ----

/** 凭别的依据追的那一种：不是经手这件包裹的供应商，或它的协议不管这件事。 */
export interface RecoveryOpeningForm {
  kind: string;
  /** 选中的那一家（供应商加协议）；otherParty 即不在经手名单里，下面几格由人填。 */
  candidate: string;
  counterparty: string;
  grounds: string;
  legalEntity: string;
  noticeBy: string;
  claimBy: string;
  metBy: string;
  deadlineBasis: string;
}

export const otherParty = 'OTHER';

export const emptyOpeningForm: RecoveryOpeningForm = {
  kind: '',
  candidate: '',
  counterparty: '',
  grounds: '',
  legalEntity: '',
  noticeBy: '',
  claimBy: '',
  metBy: 'SENT',
  deadlineBasis: '',
};

/** entersDeadlines：这一家没有能照着算的期限，表单摆出由人填的那几格。 */
export function openingBlockedReason(form: RecoveryOpeningForm, entersDeadlines: boolean): string | null {
  if (form.kind === '') return '请选是哪种损失。';
  if (form.candidate === '') return '请选向谁追。';
  if (form.candidate === otherParty) {
    if (form.counterparty === '') return '请选是哪一家。';
    if (form.grounds.trim() === '') return '请写凭什么向它追，例如保单号、事故认定书编号。';
    if (form.legalEntity === '') return '请选追回来的钱归哪个公司主体。';
  }
  if (entersDeadlines && (form.noticeBy !== '' || form.claimBy !== '')) {
    if (form.deadlineBasis.trim() === '') return '请写期限凭什么定的，例如保单条款、对方来函。';
    if (form.noticeBy !== '' && form.claimBy !== '' && Date.parse(form.noticeBy) > Date.parse(form.claimBy)) return '通知的期限晚于提出索赔的期限，请核对。';
  }
  return null;
}
