// 一笔客户费用这会儿轮到谁、点哪一枚键（纯函数，node:test 直接跑）。没有授予的看得到等谁，不给键。

import { gated, type May, type NextAct, type Turn } from '../exceptions/exception-acts';
import type { CustomerChargeRecord } from '../settlement/api';

export const chargeConfirmationDecision = 'CHARGE_CONFIRMATION';
export const chargeAdjustmentDecision = 'CHARGE_ADJUSTMENT_REGISTRATION';

export type ChargeAct = 'confirm' | 'adjust' | 'rate' | 'condition';
export interface Hands {
  may: May;
  /** 登不登得了配置：收费比例与确认条件都定在费用项目上。 */
  registers: boolean;
}
const atFeeItem = (hands: Hands, act: NextAct<ChargeAct>): Turn<ChargeAct> => (hands.registers ? act : { waits: '等定费用项目', title: '要由能登记费用项目的同事办' });

export function chargeTurn({ progress }: Pick<CustomerChargeRecord, 'progress'>, hands: Hands): Turn<ChargeAct> {
  switch (progress) {
    case 'READY':
      return gated(hands.may, chargeConfirmationDecision, { act: 'confirm', label: '确认', title: '确认了才进得了对账单' });
    case 'RATE_MISSING':
      return atFeeItem(hands, { act: 'rate', label: '定比例', title: '去「费用项目」定没签收的收几成，定好再回来确认' });
    case 'CONDITION_MISSING':
      return atFeeItem(hands, { act: 'condition', label: '定几时算数', title: '去「费用项目」定这一项几时算数' });
    default:
      return null;
  }
}
/** 确认过的才谈得上调整；没确认的，价算错了会重新预估。 */
export const chargeAlso = ({ stage }: Pick<CustomerChargeRecord, 'stage'>, { may }: Hands): NextAct<ChargeAct>[] => (stage === 'CONFIRMED' && may(chargeAdjustmentDecision) ? [{ act: 'adjust', label: '登记调整', title: '重新计价差了多少、给客户让多少，加在这笔费用上；原来的不改' }] : []);
