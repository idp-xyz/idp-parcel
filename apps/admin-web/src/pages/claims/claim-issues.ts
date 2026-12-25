// 索赔与追偿几张表单逐格的对错（纯函数，node:test 直接跑）。对不对最后由服务端判，这里拦没填的、时间反了的。

import { formatInstant } from '../moment';
import { formatMoney } from '../settlement/money';
import type { RecoveryDescriptionRecord } from '../visibility/recovery-api';
import { firstSubmittedAt, otherParty, type RecoveryAttempt, type RecoveryOpeningForm } from '../visibility/recovery-handling';

export type Issues<Key extends string> = Partial<Record<Key, string>>;
export const wrongIn = (issues: Issues<string>): boolean => Object.values(issues).some(Boolean);
export const need = (value: string, text: string): string | undefined => (value.trim() ? undefined : text);

/** 已经发生的事是几时：不能晚于现在，不能早于前一步。`blank` 不给，就是空着按现在算。 */
export function pastIssue(value: string, now: number, { blank, floor }: { blank?: string; floor?: { at: string | undefined; text: string } } = {}): string | undefined {
  if (!value) return blank;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return '时间没填全';
  if (at > now + 60_000) return '不能晚于现在';
  return floor?.at && at < Date.parse(floor.at) ? `不能早于${floor.text}（${formatInstant(floor.at)}）` : undefined;
}
/** 照对方说的、约定的记一个期限：可以已经过了（补记的），延期的要晚于原来那一天。`blank` 不给，就是可以空着。 */
export function dueIssue(value: string, { blank, floor }: { blank?: string; floor?: string } = {}): string | undefined {
  if (!value) return blank;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return '时间没填全';
  return floor && at <= Date.parse(floor) ? `要晚于原来的 ${formatInstant(floor, { precision: 'minute' })}` : undefined;
}
/** 过了的不拦，说一声，免得是填错了。 */
export const passedHint = (value: string, now: number): string | undefined => (value && Date.parse(value) <= now ? '这一天已经过了；是补记的就照实填' : undefined);
/** 我方给客户的截止：还要晚于现在。 */
export function futureIssue(value: string, now: number, { blank, floor }: { blank?: string; floor?: string } = {}): string | undefined {
  return value && Date.parse(value) <= now ? '要晚于现在' : dueIssue(value, { blank, floor });
}

// ── 索赔 ──

export interface EntryDraft {
  contract: string;
  kind: string;
  applicant: string;
  submittedAt: string;
  original: string;
}
export const entryIssues = (draft: EntryDraft, now: number): Issues<keyof EntryDraft> => ({
  contract: need(draft.contract, '选客户合同'),
  kind: need(draft.kind, '选索赔类型'),
  applicant: need(draft.applicant, '填是谁代客户提的'),
  submittedAt: pastIssue(draft.submittedAt, now, { blank: '填客户什么时候提的' }),
  original: need(draft.original, '填客户原件的编号'),
});

// ── 追偿 ──

export interface SubmissionDraft {
  sent: 'yes' | 'no';
  channel: string;
  content: string;
  reference: string;
  occurredAt: string;
}
export const submissionIssues = (draft: SubmissionDraft, now: number): Issues<'channel' | 'content' | 'occurredAt'> => ({
  channel: need(draft.channel, '写怎么发的'),
  content: need(draft.content, '写发了什么'),
  occurredAt: pastIssue(draft.occurredAt, now),
});
export const followUpIssues = (draft: { milestone: string; occurredAt: string }, attempt: RecoveryAttempt | undefined, now: number): Issues<'milestone' | 'occurredAt'> => ({
  milestone: need(draft.milestone, '选后来怎么样了'),
  occurredAt: pastIssue(draft.occurredAt, now, { floor: { at: attempt?.steps[attempt.steps.length - 1]?.occurredAt, text: '上一步' } }),
});

export interface AnswerDraft {
  answer: string;
  /** 部分认可的数，已换成最小单位；没填或读不成的是 null。 */
  acceptedMinor: bigint | null;
  reference: string;
  respondedAt: string;
  replyBy: string;
}
export function answerIssues({ answer, acceptedMinor, reference, respondedAt, replyBy }: AnswerDraft, { amount, collectedMinor, actions }: Pick<RecoveryDescriptionRecord, 'amount' | 'collectedMinor' | 'actions'>, now: number): Issues<'answer' | 'accepted' | 'reference' | 'respondedAt' | 'replyBy'> {
  const partial = answer === 'PARTIALLY_ACCEPTED';
  const accepts = partial || answer === 'ACCEPTED';
  const collected = BigInt(collectedMinor);
  const taken = answer === 'ACCEPTED' ? BigInt(amount?.totalMinor ?? '0') : partial ? acceptedMinor : 0n;
  const below = (accepts || answer === 'REJECTED') && taken !== null && taken < collected;
  const outside = partial && amount && acceptedMinor !== null && (acceptedMinor <= 0n || acceptedMinor >= BigInt(amount.totalMinor));
  return {
    answer: !answer
      ? '选对方怎么答的'
      : accepts && !amount
        ? '应追偿金额还没有核定，说不出对方认可的是哪个数。先核定，再记这次答复'
        : below && !outside
          ? '已经收回的钱比这次认可的多。先到「收付款核销」撤掉多核的，再记'
          : undefined,
    accepted: !partial ? undefined : acceptedMinor === null ? '填对方认可多少' : outside ? `要大于 0、小于应追偿的 ${formatMoney(amount.totalMinor, amount.currency)}；全认的选「全部认可」，一分不认的选「拒赔」` : undefined,
    reference: need(reference, '填答复的原件'),
    respondedAt: pastIssue(respondedAt, now, { floor: { at: firstSubmittedAt(actions), text: '头一次发出去的时间' } }),
    replyBy: answer === 'MORE_INFORMATION' ? dueIssue(replyBy) : undefined,
  };
}

export const deadlineIssues = (draft: { at: string; basis: string }, current?: string): Issues<'at' | 'basis'> => ({
  at: dueIssue(draft.at, { blank: current ? '填延到什么时候' : '填最晚到什么时候', floor: current }),
  basis: need(draft.basis, current ? '写对方在哪里确认的' : '写期限凭什么定的'),
});

/** entersDeadlines：这一家没有能照着算的期限，表单摆出由人填的那几格。 */
export function openingIssues(form: RecoveryOpeningForm, entersDeadlines: boolean): Issues<'kind' | 'candidate' | 'counterparty' | 'grounds' | 'legalEntity' | 'noticeBy' | 'claimBy' | 'deadlineBasis'> {
  const other = form.candidate === otherParty;
  const dated = entersDeadlines && (form.noticeBy !== '' || form.claimBy !== '');
  const reversed = form.noticeBy !== '' && form.claimBy !== '' && Date.parse(form.noticeBy) > Date.parse(form.claimBy);
  return {
    kind: need(form.kind, '选是哪种损失'),
    candidate: need(form.candidate, '选向谁追'),
    counterparty: other ? need(form.counterparty, '选是哪一家') : undefined,
    grounds: other ? need(form.grounds, '写凭什么向它追') : undefined,
    legalEntity: other ? need(form.legalEntity, '选钱归哪个公司主体') : undefined,
    noticeBy: dated ? (dueIssue(form.noticeBy) ?? (reversed ? '通知的期限晚于提出索赔的期限' : undefined)) : undefined,
    claimBy: dated ? dueIssue(form.claimBy) : undefined,
    deadlineBasis: dated ? need(form.deadlineBasis, '写期限凭什么定的') : undefined,
  };
}
