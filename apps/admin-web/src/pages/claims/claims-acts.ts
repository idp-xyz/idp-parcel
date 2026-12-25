// 一项索赔、一次赔付、一项追偿这会儿轮到谁、点哪一枚键（纯函数，node:test 直接跑）。没有授予的看得到等谁，不给键。

import { gated, waits, type May, type NextAct, type Turn } from '../exceptions/exception-acts';
import {
  claimCompensationDecision,
  claimConclusionDecision,
  claimRecordOnBehalfDecision,
  claimReviewDecision,
  claimRulingDecision,
  claimScreeningDecision,
  recoveryAmountDecision,
  recoveryClosureDecision,
  recoveryHandlingDecision,
} from '../operator-grants';
import { fundsApplicationDecision, fundsMappingDecision } from '../settlement/funds-decisions';
import type { ClaimItemRecord, RecoveryMatterRecord } from '../visibility/case-api';
import type { RecoveryDescriptionRecord } from '../visibility/recovery-api';
import { assertionStep, noticeStep, recoveryAttempts, stillOwed } from '../visibility/recovery-handling';

export type ClaimAct = 'screen' | 'material' | 'extend' | 'conclude' | 'review' | 'compensate' | 'withdraw' | 'recover';
export type RecoveryAct = 'value' | 'claim' | 'notice' | 'follow' | 'answer' | 'deadline' | 'collect' | 'close';
type ClaimStanding = Pick<ClaimItemRecord, 'stage' | 'supplementDeadline' | 'reviewBy' | 'compensation'>;

/** 还在办、材料还有用、客户还撤得回的几步。 */
export const openClaimStages: readonly string[] = ['AWAITING_SCREEN', 'AWAITING_SUPPLEMENT', 'SUPPLEMENT_OVERDUE', 'AWAITING_CONCLUSION'];
const material: NextAct<ClaimAct> = { act: 'material', label: '登材料', title: '客户交来的材料登上，齐了再核资格' };

export function claimTurn({ stage, supplementDeadline }: ClaimStanding, may: May): Turn<ClaimAct> {
  switch (stage) {
    case 'AWAITING_SCREEN':
      return may(claimScreeningDecision) || may(claimRulingDecision) ? { act: 'screen', label: supplementDeadline ? '重核资格' : '核资格', title: '五件事核一遍，定能不能受理' } : waits(claimScreeningDecision);
    case 'AWAITING_SUPPLEMENT':
      return may(claimScreeningDecision) ? material : null;
    case 'SUPPLEMENT_OVERDUE':
      return gated(may, claimRulingDecision, { act: 'screen', label: '定怎么办', title: '客户没有按期补齐：再宽限几天、按现有材料往下审，还是不予受理' });
    case 'AWAITING_CONCLUSION':
      return gated(may, claimConclusionDecision, { act: 'conclude', label: '认定责任', title: '受理了，定我方该不该赔' });
    case 'AWAITING_COMPENSATION':
      return gated(may, claimCompensationDecision, { act: 'compensate', label: '核定赔付', title: '定赔多少、怎么给' });
    default:
      return null;
  }
}
/** 除了轮到的那一步，这会儿还能办的。 */
export function claimAlso({ stage, reviewBy, compensation }: ClaimStanding, may: May, now: number, main?: ClaimAct): NextAct<ClaimAct>[] {
  const open = openClaimStages.includes(stage);
  const concluded = stage === 'AWAITING_COMPENSATION' || stage === 'CONCLUDED';
  const all: (NextAct<ClaimAct> | false)[] = [
    may(recoveryHandlingDecision) && { act: 'recover', label: '向责任方追偿', title: '责任在供应商或别人一方的，立一项向它追；不用等这项索赔办完' },
    open && may(claimRecordOnBehalfDecision) && { act: 'withdraw', label: '替客户撤回', title: '客户说不索赔了，照原件记' },
    open && may(claimScreeningDecision) && material,
    stage === 'AWAITING_SUPPLEMENT' && (may(claimScreeningDecision) || may(claimRulingDecision)) && { act: 'screen', label: '重核资格', title: '合同、名单或规则改过的，不用等材料齐，先把五件事重核一遍' },
    stage === 'AWAITING_SUPPLEMENT' && may(claimRulingDecision) && { act: 'extend', label: '延长期限', title: '给客户再宽限几天补材料' },
    concluded && !!reviewBy && Date.parse(reviewBy) > now && may(claimReviewDecision) && { act: 'review', label: '复核', title: '客户不服结论、在期限内申请复核的' },
    // 责任结论变过的停在「待核定赔付」，轮到的就是它，不在这里另给一枚。
    stage === 'CONCLUDED' && !!compensation && may(claimCompensationDecision) && { act: 'compensate', label: '改定赔付', title: '赔多少定错了的，重新核定' },
  ];
  return all.filter((each): each is NextAct<ClaimAct> => !!each && each.act !== main);
}

/** 去「收付款核销」登付款、核上：认款的和核销的都进得去。 */
const atFunds = (may: May, title: string): Turn<'collect'> => (may(fundsApplicationDecision) || may(fundsMappingDecision) ? { act: 'collect', label: '去核销', title } : waits(fundsApplicationDecision));
export const compensationTurn = ({ progress }: { progress: string }, may: May): Turn<'collect'> => (progress === 'AWAITING_PAYMENT' || progress === 'PARTLY_PAID' ? atFunds(may, '财务付了款的，到「收付款核销」登上、核到这一笔') : null);

/** 还没提出索赔的几步：期限还管得着下一步。 */
export const beforeClaiming: readonly string[] = ['AMOUNT_PENDING', 'TO_CLAIM', 'MATERIALS_WANTED'];
const finish: NextAct<RecoveryAct> = { act: 'close', label: '结束', title: '收齐了，结束这一项' };
const giveUp: NextAct<RecoveryAct> = { act: 'close', label: '不追了', title: '写明缘故，结束这一项' };
const notify: NextAct<RecoveryAct> = { act: 'notice', label: '先通知对方', title: '约定了要先通知，这个期限不等金额算完' };
const follow: NextAct<RecoveryAct> = { act: 'follow', label: '送到没有', title: '通知发出去了，送到了才算赶上期限' };
/** 册上那一行不带动作，只知道通知的期限还没赶上；详情带着，发过了的就该回来记送到没有。 */
export function recoveryTurn({ stage, nextDeadline, actions = [] }: Pick<RecoveryMatterRecord, 'stage' | 'nextDeadline'> & Partial<Pick<RecoveryDescriptionRecord, 'actions'>>, may: May, now = Date.now()): Turn<RecoveryAct> {
  switch (stage) {
    case 'AMOUNT_PENDING':
      if (nextDeadline?.kind === noticeStep && Date.parse(nextDeadline.at) > now && may(recoveryHandlingDecision)) {
        const sent = recoveryAttempts(actions).filter(({ kind }) => kind === noticeStep);
        return sent.some(({ followUps }) => followUps.length > 0) ? follow : notify;
      }
      return gated(may, recoveryAmountDecision, { act: 'value', label: '核定金额', title: '照协议算该向对方要多少' });
    case 'TO_CLAIM':
      return gated(may, recoveryHandlingDecision, { act: 'claim', label: '提出索赔', title: '在外面向对方提出以后，到这里记下来' });
    case 'MATERIALS_WANTED':
      return gated(may, recoveryHandlingDecision, { act: 'claim', label: '再提一次', title: '对方要的补齐了，再提一次' });
    case 'REFUSED':
      return !may(recoveryHandlingDecision) && may(recoveryClosureDecision) ? giveUp : gated(may, recoveryHandlingDecision, { act: 'claim', label: '再提一次', title: '对方拒赔的理由站不住的，补上凭据再提' });
    case 'AWAITING_ANSWER':
      return may(recoveryHandlingDecision) ? { act: 'answer', label: '记答复', title: '对方怎么答的，照原件记' } : null;
    case 'AWAITING_PAYMENT':
      return atFunds(may, '收到的钱、从它账单里扣下的，到「收付款核销」登上、核到这一项');
    case 'RECOVERED':
      return may(recoveryClosureDecision) ? finish : null;
    default:
      return null;
  }
}
/** 还能不能向对方提：结束了的不提，对方已经认可的不提。 */
export const claimable = ({ stage, closure }: Pick<RecoveryDescriptionRecord, 'stage' | 'closure'>) => !closure && stage !== 'AWAITING_PAYMENT' && stage !== 'RECOVERED';
export const submittedBefore = ({ actions }: Pick<RecoveryDescriptionRecord, 'actions'>) => actions.some(({ milestone }) => milestone === 'SUBMITTED');
export function recoveryAlso(matter: RecoveryDescriptionRecord, may: May, main?: RecoveryAct): NextAct<RecoveryAct>[] {
  if (matter.closure) return [];
  const handles = may(recoveryHandlingDecision);
  const attempts = recoveryAttempts(matter.actions);
  const open = claimable(matter);
  const did = (step: string) => attempts.some(({ kind }) => kind === step);
  const all: (NextAct<RecoveryAct> | false)[] = [
    may(recoveryClosureDecision) && !stillOwed(matter) && (matter.stage === 'RECOVERED' ? finish : giveUp),
    handles && (beforeClaiming.includes(matter.stage) || (open && matter.deadlines.some(({ met }) => !met))) && { act: 'deadline', label: '期限', title: '登一个最晚的日子，或者记下对方同意的延期' },
    // 正式索赔提过以后不再摆通知：它本身就告诉了对方，通知的期限也照它算。
    handles && open && !did(assertionStep) && { ...notify, label: did(noticeStep) ? '又通知了一次' : notify.label, title: '先告诉对方出了事、保留追偿的权利；不算提出索赔' },
    handles && open && attempts.some(({ followUps }) => followUps.length > 0) && { ...follow, title: '发出去的那一次，后来送到没有、对方确认了没有' },
    handles && submittedBefore(matter) && { act: 'answer', label: '记答复', title: '对方怎么答的，照原件记' },
    open && may(recoveryAmountDecision) && { act: 'value', label: matter.amount ? '改定金额' : '核定金额', title: '该向对方要多少' },
    handles && open && { act: 'claim', label: did(assertionStep) ? '再提一次' : '提出索赔', title: '在外面向对方提出以后，到这里记下来' },
  ];
  return all.filter((each): each is NextAct<RecoveryAct> => !!each && each.act !== main);
}

/** 几项一起提的是同一封函，写给项数最多的那一家；一样多的照排在前面的。 */
export function partyToWrite(matters: readonly Pick<RecoveryMatterRecord, 'counterparty'>[]): string | undefined {
  const count = (party: string) => matters.filter(({ counterparty }) => counterparty === party).length;
  return matters.reduce<string | undefined>((best, { counterparty }) => (best !== undefined && count(best) >= count(counterparty) ? best : counterparty), undefined);
}
