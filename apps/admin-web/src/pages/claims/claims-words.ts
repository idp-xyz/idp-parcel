// 索赔与追偿页上怎么说（纯函数，node:test 直接跑）：各队是什么、走到哪了旁边补哪一句、最晚哪天。

import { labelFor, statusEntryFor } from '../../vocabulary/status';
import { formatInstant } from '../moment';
import type { Pill } from '../operations/handling-units';
import type { CompensationDecisionRecord } from '../settlement/claim-compensation-api';
import { compensationProgressScope } from '../settlement/claim-compensation-words';
import { formatMoney } from '../settlement/money';
import type { ClaimItemRecord, RecoveryDueRecord, RecoveryMatterRecord } from '../visibility/case-api';
import { claimStageScope } from '../visibility/claim-stages';
import { collectionText, daysLeftText, dueStanding, recoveryStepVerb } from '../visibility/recovery-handling';
import { recoveryStageScope } from '../visibility/recovery-stages';
import type { ClaimShow, ClaimTask } from './claims-address';

const stageScopes: Readonly<Record<ClaimShow, string>> = { claims: claimStageScope, compensations: compensationProgressScope, recoveries: recoveryStageScope };
export const pillOf = (code: string, scope: string): Pill => {
  const { label, tone } = statusEntryFor(code, scope);
  return { label, tone };
};
export const stagePill = (show: ClaimShow, stage: string): Pill => pillOf(stage, stageScopes[show]);
export const stageOptions = (show: ClaimShow, stages: readonly string[]) => stages.map((value) => ({ value, label: labelFor(value, stageScopes[show]) }));

export const taskWords: Readonly<Record<ClaimTask, { text: string; unit: string; why: string; none: string }>> = {
  screen: { text: '要核资格', unit: '项', why: '客户提了索赔，定能不能受理；补充期限过了的，定再宽限几天、往下审还是不予受理', none: '没有要核资格的索赔' },
  conclude: { text: '要认定责任', unit: '项', why: '受理了，定我方该不该赔', none: '没有要认定责任的索赔' },
  compensate: { text: '要核定赔付', unit: '项', why: '责任认定了，定赔多少、怎么给', none: '没有要核定赔付的索赔' },
  pay: { text: '赔付要付款', unit: '笔', why: '核定了另行付款，等财务付给客户、再核销', none: '没有等付款的赔付' },
  recover: { text: '追偿要办的', unit: '项', why: '定该要多少、赶在期限前提出、补材料，被拒了的定再提还是不追；最急的在前', none: '没有要办的追偿' },
  collect: { text: '追偿要收款', unit: '项', why: '对方认可了，等收到钱、再核销', none: '没有等收款的追偿' },
};

const minute = (at: string) => formatInstant(at, { precision: 'minute' });

// ── 索赔 ──

export const claimName = ({ documentNumber, itemId }: Pick<ClaimItemRecord, 'documentNumber' | 'itemId'>): string => documentNumber ?? itemId;
export function claimNote({ stage, supplementDeadline, conclusion, reviewBy, withdrawnAt }: Pick<ClaimItemRecord, 'stage' | 'supplementDeadline' | 'conclusion' | 'reviewBy' | 'withdrawnAt'>, now: number): string {
  const verdict = conclusion ? labelFor(conclusion) : '';
  switch (stage) {
    case 'AWAITING_SCREEN':
      // 还带着补充期限的，是客户补齐了材料、等我方回来重核的那一种。
      return supplementDeadline ? '材料收齐了，要重核' : '';
    case 'AWAITING_SUPPLEMENT':
      return supplementDeadline ? `要在 ${minute(supplementDeadline)} 前补齐` : '';
    case 'SUPPLEMENT_OVERDUE':
      return supplementDeadline ? `说好 ${minute(supplementDeadline)} 前补齐，没有补齐` : '';
    case 'AWAITING_COMPENSATION':
      return verdict;
    case 'CONCLUDED':
      return [verdict, reviewBy && Date.parse(reviewBy) > now ? `客户可在 ${minute(reviewBy)} 前申请复核` : ''].filter(Boolean).join('，');
    case 'WITHDRAWN':
      return withdrawnAt ? `${minute(withdrawnAt)} 撤回的` : '';
    default:
      return '';
  }
}
/** 赔了多少；还没核定的是空。 */
export const paidText = ({ compensation }: Pick<ClaimItemRecord, 'compensation'>): string => (!compensation ? '' : compensation.amountMinor === '0' ? '不赔' : formatMoney(compensation.amountMinor, compensation.currency));

// ── 赔付 ──

export function compensationNote({ progress, statement, paidMinor, currency }: Pick<CompensationDecisionRecord, 'progress' | 'statement' | 'paidMinor' | 'currency'>): string {
  switch (progress) {
    case 'PARTLY_PAID':
      return `已付 ${formatMoney(paidMinor, currency)}`;
    case 'AWAITING_STATEMENT':
      return '出下一张对账单时带走';
    case 'ON_STATEMENT':
      return statement ?? '';
    case 'SUPERSEDED':
      return '后来又核定过一次，这次不作数';
    default:
      return '';
  }
}

// ── 追偿 ──

export const recoveryNote = (row: Pick<RecoveryMatterRecord, 'stage' | 'amount' | 'acceptedMinor' | 'collectedMinor'>): string => (row.stage === 'AWAITING_PAYMENT' || row.stage === 'RECOVERED' ? (collectionText(row) ?? '') : '');
const dueTones = { OVERDUE: 'bad', SOON: 'warn', AHEAD: 'muted' } as const;
/** 最晚哪天、还剩几天；没有期限的是空。 */
export function dueOf(due: RecoveryDueRecord | undefined, now: Date): { pill: Pill; note: string } | null {
  return due ? { pill: { label: daysLeftText(due.at, now), tone: dueTones[dueStanding(due.at, now)] }, note: `${minute(due.at)} 前${recoveryStepVerb(due.kind)}` } : null;
}
