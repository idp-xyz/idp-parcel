// 一张单这会儿轮到谁、点哪一枚键（纯函数，node:test 直接跑）。没有授予的看得到等谁，不给键。

import { labelFor } from '../../vocabulary/status';
import { customsCaseClosureDecision, customsDeclarationSubmissionDecision, customsManualLodgementDecision, customsResultEntryDecision, customsSubmissionAuthorizationDecision } from '../operator-grants';
import type { CaseStep, CustomsCaseBody } from './api';
import { activeUnits, releasedAtOf, type Prepared } from './case-plan';

export type CaseAct = 'declare' | 'receipt' | 'close';
export interface NextAct {
  /** 空着的不是一张表单：看右栏里的缘故。 */
  act?: CaseAct;
  label: string;
  title: string;
}
type May = (decision: string) => boolean;
const waits = (decision: string): { waits: string; title: string } => ({ waits: `等${labelFor(decision)}`, title: `要由有「${labelFor(decision)}」授予的同事办` });
export type Turn = NextAct | { waits: string; title: string } | null;
export function turnOf(record: Pick<CustomsCaseBody, 'nextStep'>, may: May, prepared?: Prepared | null): Turn {
  const gated = (decision: string, act: NextAct): Turn => (may(decision) ? act : waits(decision));
  switch (record.nextStep) {
    case 'REVIEW':
      return { label: '看缘故', title: '打开看海关是怎么答的' };
    case 'DECLARE': {
      const ready = !!prepared?.readiness && !prepared.readiness.revokedAt;
      const authorized = !!prepared?.authority && !prepared.authority.revokedAt;
      if (ready && !authorized && !may(customsDeclarationSubmissionDecision)) return gated(customsSubmissionAuthorizationDecision, { act: 'declare', label: '授权', title: '资料核对过了，授权提交' });
      if (ready && !authorized && !may(customsSubmissionAuthorizationDecision)) return waits(customsSubmissionAuthorizationDecision);
      return gated(customsDeclarationSubmissionDecision, { act: 'declare', label: '申报', title: '核对资料、授权、提交，一次办完' });
    }
    case 'LODGE':
      return gated(customsManualLodgementDecision, { act: 'receipt', label: '登递交', title: '在线下递给海关或报关行了，记一笔' });
    case 'AWAIT_RECEIPT':
      return gated(customsResultEntryDecision, { act: 'receipt', label: '录回执', title: '照海关或报关行给的回执录' });
    case 'CLOSE':
      return gated(customsCaseClosureDecision, { act: 'close', label: '关单', title: '核对完就关' });
    default:
      return null;
  }
}
export const actOf = (turn: Turn): CaseAct | undefined => (turn && 'act' in turn ? turn.act : undefined);
/**
 * 除了轮到的那一步，这会儿还能办的：一张单分几批报时各批走到的步不一样，有一批要人看、有货没报完，别的批照样能往下办。`next` 是
 * 下一批要报的，没有是空。关单在放行了、要人看、有货没报时都给：退运、没收或不报了的单也要关得掉。
 */
export function alsoOf(record: Pick<CustomsCaseBody, 'nextStep' | 'units' | 'closure'>, may: May, next: Prepared | null): NextAct[] {
  if (record.closure) return [];
  const main = actOf(turnOf(record, may, next));
  const waiting = activeUnits(record).filter(({ submission }) => submission);
  const steps: CaseStep[] = [
    ...(next ? (['DECLARE'] as const) : []),
    ...(waiting.some((unit) => !releasedAtOf({ units: [unit] })) ? [waiting.some(({ submission }) => !submission?.attempts.some(({ sendFact }) => sendFact)) ? ('LODGE' as const) : ('AWAIT_RECEIPT' as const)] : []),
    ...(releasedAtOf(record) || record.nextStep === 'REVIEW' || next ? (['CLOSE'] as const) : []),
  ];
  return steps.flatMap((nextStep) => {
    const turn = turnOf({ nextStep }, may, next);
    return turn && 'act' in turn && turn.act && turn.act !== main ? [turn] : [];
  });
}
