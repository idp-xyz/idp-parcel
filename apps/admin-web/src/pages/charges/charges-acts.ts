// 一笔客户费用这会儿轮到谁、点哪一枚键（纯函数，node:test 直接跑）。没有授予的看得到等谁，不给键。

import { gated, type May, type NextAct, type Turn } from '../exceptions/exception-acts';
import type { CustomerChargeRecord } from '../settlement/api';

export const chargeConfirmationDecision = 'CHARGE_CONFIRMATION';
export const chargeAdjustmentDecision = 'CHARGE_ADJUSTMENT_REGISTRATION';

export type ChargeAct = 'confirm' | 'adjust' | 'rate' | 'condition';
export interface Hands {
  may: May;
  /** 登不登得了结算参数：收费比例与确认条件都登在那里。 */
  registers: boolean;
}
const atParameters = (hands: Hands, act: NextAct<ChargeAct>): Turn<ChargeAct> => (hands.registers ? act : { waits: '等登结算参数', title: '要由能登结算参数的同事办' });

export function chargeTurn({ progress }: Pick<CustomerChargeRecord, 'progress'>, hands: Hands): Turn<ChargeAct> {
  switch (progress) {
    case 'READY':
      return gated(hands.may, chargeConfirmationDecision, { act: 'confirm', label: '确认', title: '确认了才进得了对账单' });
    case 'RATE_MISSING':
      return atParameters(hands, { act: 'rate', label: '登比例', title: '去「结算参数 › 确认与对账」登「未签收收费比例」，登好再回来确认' });
    case 'CONDITION_MISSING':
      return atParameters(hands, { act: 'condition', label: '登条件', title: '去「结算参数 › 确认与对账」登「确认条件」' });
    default:
      return null;
  }
}
/** 确认过的才谈得上调整；没确认的，价算错了会重新预估。 */
export const chargeAlso = ({ stage }: Pick<CustomerChargeRecord, 'stage'>, { may }: Hands): NextAct<ChargeAct>[] => (stage === 'CONFIRMED' && may(chargeAdjustmentDecision) ? [{ act: 'adjust', label: '登记调整', title: '重新计价差了多少、给客户让多少，加在这笔费用上；原来的不改' }] : []);
