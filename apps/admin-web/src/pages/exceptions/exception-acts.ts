// 一条信号、一件案件这会儿轮到谁、点哪一枚键（纯函数，node:test 直接跑）。没有授予的看得到等谁，不给键。

import { labelFor } from '../../vocabulary/status';
import {
  customerDisclosureAuthorizationDecision,
  customerDisclosureDecision,
  customerNotificationDecision,
  exceptionCaseClosureDecision,
  exceptionCaseMergeDecision,
  exceptionCaseTakeUpDecision,
  recoveryHandlingDecision,
  signalEpisodeEndDecision,
} from '../operator-grants';
import type { ExceptionCaseRecord, SignalEpisodeRecord } from '../visibility/case-api';

export type SignalAct = 'establish' | 'attach' | 'end' | 'notify';
export type CaseAct = 'takeUp' | 'close' | 'merge' | 'recover';
export interface NextAct<Act> {
  act: Act;
  label: string;
  title: string;
}
export type Turn<Act> = NextAct<Act> | { waits: string; title: string } | null;
export type May = (decision: string) => boolean;
export const waits = (decision: string) => ({ waits: `等${labelFor(decision)}`, title: `要由有「${labelFor(decision)}」授予的同事办` });
export const gated = <Act>(may: May, decision: string, act: NextAct<Act>): Turn<Act> => (may(decision) ? act : waits(decision));
export const actOf = <Act>(turn: Turn<Act>): Act | undefined => (turn && 'act' in turn ? turn.act : undefined);

const establish: NextAct<SignalAct> = { act: 'establish', label: '立案', title: '要有人办的，立一件案件交给责任组' };
const attach: NextAct<SignalAct> = { act: 'attach', label: '并入案件', title: '和办着的一件是同一回事，并进去一起办' };
const end: NextAct<SignalAct> = { act: 'end', label: '结束', title: '已经过去了，写明凭什么，结束掉' };

/** 对客户走到的这一步该谁办；不用办的是空。 */
export function noticeTurn({ notice }: Pick<SignalEpisodeRecord, 'notice'>, may: May): Turn<SignalAct> {
  switch (notice?.stage) {
    case 'NOT_JUDGED':
      return gated(may, customerDisclosureDecision, { act: 'notify', label: '看要不要说', title: '照规则看这条要不要告诉客户' });
    case 'AWAITING_AUTHORIZATION':
      return gated(may, customerDisclosureAuthorizationDecision, { act: 'notify', label: '确认能说', title: '规则要有人确认过才能告诉客户' });
    case 'TO_SEND':
    case 'SEND_FAILED':
      return gated(may, customerNotificationDecision, { act: 'notify', label: '告诉客户', title: '电话、邮件告诉了记一笔，或者由系统发' });
    default:
      return null;
  }
}
/** 要复核的那一步，几种办法里这个人办得了的头一种。 */
export function signalTurn(row: Pick<SignalEpisodeRecord, 'step' | 'endedAt'>, may: May): Turn<SignalAct> {
  if (row.step !== 'REVIEW' && row.step !== 'ATTACH') return null;
  const [first, second] = row.step === 'REVIEW' ? [establish, attach] : [attach, establish];
  const need = { establish: exceptionCaseTakeUpDecision, attach: exceptionCaseMergeDecision } as const;
  const decisionOf = (act: NextAct<SignalAct>) => need[act.act as keyof typeof need];
  return [first, second].find((act) => may(decisionOf(act))) ?? (may(signalEpisodeEndDecision) ? end : waits(decisionOf(first)));
}
/** 除了轮到的那一步，这会儿还能办的。归了案件的不再立、不再并；结束过的不再结束；过去了、规则说不用立的照样立得了。 */
export function signalAlso(row: Pick<SignalEpisodeRecord, 'step' | 'case' | 'endedAt' | 'notice'>, may: May, main?: SignalAct): NextAct<SignalAct>[] {
  const notify = noticeTurn(row, may);
  return [
    ...(!row.case && may(exceptionCaseTakeUpDecision) ? [establish] : []),
    ...(!row.case && may(exceptionCaseMergeDecision) ? [attach] : []),
    ...(!row.endedAt && may(signalEpisodeEndDecision) ? [end] : []),
    ...(notify && 'act' in notify ? [notify] : []),
  ].filter(({ act }) => act !== main);
}
export function caseTurn({ phase }: Pick<ExceptionCaseRecord, 'phase'>, may: May): Turn<CaseAct> {
  switch (phase) {
    case 'AWAITING_RESPONSE':
      return gated(may, exceptionCaseTakeUpDecision, { act: 'takeUp', label: '接单', title: '这件我来办' });
    case 'IN_PROGRESS':
      return gated(may, exceptionCaseClosureDecision, { act: 'close', label: '关闭案件', title: '处理完了，写明怎么处理的' });
    default:
      return null;
  }
}
/** 还没接单的也关得了：不用办的、看错了的，接了再关是多一道。 */
export function caseAlso({ phase }: Pick<ExceptionCaseRecord, 'phase'>, may: May): NextAct<CaseAct>[] {
  const open = phase !== 'CLOSED';
  return [
    ...(open && phase !== 'IN_PROGRESS' && may(exceptionCaseClosureDecision) ? [{ act: 'close' as const, label: '关闭案件', title: '不用办的，写明缘故关掉' }] : []),
    ...(open && may(exceptionCaseMergeDecision) ? [{ act: 'merge' as const, label: '并到别的案件', title: '和另一件是同一回事，并过去一起办' }] : []),
    ...(may(recoveryHandlingDecision) ? [{ act: 'recover' as const, label: '向责任方追偿', title: '责任在供应商或别人一方的，关不关案件都可以追' }] : []),
  ];
}
