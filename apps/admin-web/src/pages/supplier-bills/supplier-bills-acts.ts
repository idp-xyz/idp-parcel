// 一张账单、一笔应付、一家等账单的供应商这会儿轮到谁、点哪一枚键（纯函数，node:test 直接跑）。通过与拒绝只由审核授权册上登的审核人
// 提交，超过升级金额的行由登的再批的人定付，持审核授予的别人也不行；挂争议不限。没有授予的看得到等谁，不给键。

import { gated, waits, type May, type NextAct, type Turn } from '../exceptions/exception-acts';
import { manualSupplierCostDecision, supplierBillAuditDecision, supplierBillDisputeDecision, supplierBillReceptionDecision } from '../operator-grants';
import type { AuditedPayableRecord, SupplierBillReceptionRecord, SupplierCostRecord } from '../settlement/api';
import { fundsApplicationDecision, fundsMappingDecision } from '../settlement/funds-decisions';
import { progressOf } from './supplier-bills-words';

export type BillAct = 'audit' | 'resolve' | 'auditor' | 'dispute' | 'again' | 'more';
export type PayableAct = 'collect';
export type WaitingAct = 'enter';
export type ManualAct = 'withdraw';
export interface Hands {
  may: May;
  /** 登录的是谁，「<发行方>#<sub>」；还没认出来是空。 */
  me: string | null;
  /** 操作者怎么叫：登了姓名的说姓名。 */
  nameOf: (operator: string) => string;
  /** 登不登得了结算参数：审核人定在那里。 */
  registers: boolean;
}

type Bill = Pick<SupplierBillReceptionRecord, 'supplierBillNumber' | 'progress' | 'auditor' | 'escalationApprover' | 'waitsFor' | 'replacedBy' | 'undecidedAmount' | 'openDisputeAmount' | 'auditAuthorityConfiguredNow'>;
const audit: NextAct<BillAct> = { act: 'audit', label: '审核', title: '逐行核：对上的一次通过，对不上的定付多少' };
const approve: NextAct<BillAct> = { act: 'audit', label: '再批', title: '超过升级金额的几行由你定付还是不付' };
const refuse: NextAct<BillAct> = { act: 'audit', label: '拒绝', title: '剩下的几行超过了升级金额，你付不了；不认的可以直接拒绝' };
const resolve: NextAct<BillAct> = { act: 'resolve', label: '再审争议', title: '和供应商核实完了，定争着的钱付还是不付' };
const mayJudge = ({ auditor, escalationApprover }: Bill, { me }: Hands) => !!me && (auditor === me || escalationApprover === me);
const myTurn = ({ waitsFor = [] }: Bill, { me }: Hands) => !!me && waitsFor.includes(me);
const mayResolve = (row: Bill, hands: Hands) => mayJudge(row, hands) && hands.may(supplierBillAuditDecision) && hands.may(supplierBillDisputeDecision);
function others({ auditor = '', escalationApprover, waitsFor = [] }: Bill, { nameOf }: Hands, what: string) {
  const people = waitsFor.length ? waitsFor : [auditor];
  const names = people.map(nameOf).join('、');
  if (people.length === 1 && people[0] === escalationApprover) return { waits: `等 ${names} 再批`, title: `剩下的几行超过了升级金额，付不付由 ${names} 定` };
  return { waits: `等 ${names} ${what}`, title: people.length > 1 ? `这家供应商的账单登记给 ${nameOf(auditor)} 审，超过升级金额的几行由 ${nameOf(escalationApprover ?? '')} 再批` : `这家供应商的账单登记给 ${names} 审，付不付只由这个人定` };
}

export function billTurn(row: Bill, hands: Hands): Turn<BillAct> {
  switch (progressOf(row)) {
    case 'AWAITING_AUDIT':
      return myTurn(row, hands) ? gated(hands.may, supplierBillAuditDecision, row.auditor === hands.me ? audit : approve) : others(row, hands, '审');
    case 'NO_AUDITOR':
      return hands.registers ? { act: 'auditor', label: '登审核人', title: '去「结算参数 › 供应商」定这家的账单由谁审' } : { waits: '等登审核人', title: '这家供应商的账单由谁审还没登；要由能登结算参数的同事办' };
    case 'DISPUTED':
      if (!myTurn(row, hands)) return others(row, hands, '再审');
      return mayResolve(row, hands) ? resolve : waits(hands.may(supplierBillAuditDecision) ? supplierBillDisputeDecision : supplierBillAuditDecision);
    default:
      return null;
  }
}
/** 除了轮到的那一步，这会儿还能办的。有了新版的那一张只留着看。 */
export function billAlso(row: Bill, hands: Hands, main?: BillAct): NextAct<BillAct>[] {
  if (progressOf(row) === 'REPLACED') return [];
  const { may } = hands;
  const acts: (NextAct<BillAct> | false)[] = [
    may(supplierBillReceptionDecision) && { act: 'more', label: '登追加账单', title: '供应商另开一张补收的，写明补的是这一张' },
    // 更正版是照账单号接上去的；早先没记下账单号的接不上。
    may(supplierBillReceptionDecision) && !!row.supplierBillNumber && { act: 'again', label: '登更正版', title: '供应商改了重发的，照同一个号登成新的一版；审过的结果跟着各行走' },
    row.openDisputeAmount !== '0' && mayResolve(row, hands) && resolve,
    progressOf(row) === 'AWAITING_AUDIT' && !!hands.me && row.auditor === hands.me && !myTurn(row, hands) && may(supplierBillAuditDecision) && refuse,
    row.undecidedAmount !== '0' && main !== 'audit' && may(supplierBillDisputeDecision) && { act: 'dispute', label: '挂争议', title: '不认的几行先挂起来，等和供应商核实' },
  ];
  return acts.flatMap((each) => (each && each.act !== main ? [each] : []));
}

const mayCollect = (may: May) => may(fundsApplicationDecision) || may(fundsMappingDecision);
export const payableTurn = ({ settled }: Pick<AuditedPayableRecord, 'settled'>, { may }: Hands): Turn<PayableAct> => (settled ? null : mayCollect(may) ? { act: 'collect', label: '去核销', title: '钱付给供应商以后，到「收付款核销」核到这笔应付上' } : waits(fundsApplicationDecision));
export const waitingTurn = ({ may }: Hands): Turn<WaitingAct> => gated(may, supplierBillReceptionDecision, { act: 'enter', label: '登账单', title: '收到这家的账单了，对着这些成本登进来' });
/** 登错了的撤下来；已经凭它审出应付的撤不下。 */
export const manualAlso = ({ progress }: Pick<SupplierCostRecord, 'progress'>, { may }: Pick<Hands, 'may'>): NextAct<ManualAct>[] =>
  (progress === 'AWAITING_BILL' || progress === 'ON_BILL') && may(manualSupplierCostDecision) ? [{ act: 'withdraw', label: '撤下', title: '登错了，或者供应商不收了；记录留着' }] : [];
