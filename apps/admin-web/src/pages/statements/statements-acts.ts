// 一张对账单、一户没出账的钱这会儿轮到谁、点哪一枚键（纯函数，node:test 直接跑）。没有授予的看得到等谁，不给键。

import { gated, waits, type May, type NextAct, type Turn } from '../exceptions/exception-acts';
import { statementDisputeRegistrationDecision, statementDisputeResolutionDecision } from '../operator-grants';
import type { CustomerStatementRecord, UnbilledAccountRecord } from '../settlement/api';
import { fundsApplicationDecision, fundsMappingDecision } from '../settlement/funds-decisions';
import { progressOf } from './statements-words';

export const statementPublicationDecision = 'STATEMENT_PUBLICATION';
export const statementVoidDecision = 'STATEMENT_VOID';

export type StatementAct = 'resolve' | 'collect' | 'dispute' | 'void' | 'paper';
export type AccountAct = 'issue' | 'moment';
export interface Hands {
  may: May;
  /** 登不登得了结算参数：截单出账在那里放行。 */
  registers: boolean;
}

type Row = Pick<CustomerStatementRecord, 'progress' | 'disputes' | 'voidedAt' | 'settled' | 'totalAmount' | 'lineCount'>;
const collect = ({ totalAmount }: Row): NextAct<StatementAct> => ({ act: 'collect', label: '去核销', title: totalAmount.startsWith('-') ? '钱退给客户以后，到「收付款核销」核到这张单上' : '收到钱以后，到「收付款核销」核到这张单上' });
const mayCollect = (may: May) => may(fundsApplicationDecision) || may(fundsMappingDecision);

export function statementTurn(row: Row, may: May): Turn<StatementAct> {
  switch (progressOf(row)) {
    case 'DISPUTED':
      return gated(may, statementDisputeResolutionDecision, { act: 'resolve', label: '处理争议', title: '核实以后定认不认；认的另登调整，单上的金额不改' });
    case 'OUTSTANDING':
      return mayCollect(may) ? collect(row) : waits(fundsApplicationDecision);
    default:
      return null;
  }
}
/** 除了轮到的那一步，这会儿还能办的。作废了的单照样登得了作废以前提的争议，照样印得出来留底。 */
export function statementAlso(row: Row, may: May, main?: StatementAct): NextAct<StatementAct>[] {
  const open = !row.voidedAt;
  const acts: (NextAct<StatementAct> | false)[] = [
    open && may(statementVoidDecision) && { act: 'void', label: '作废', title: '单子出错了要重出；原来的单留着，上面的费用回到没出账' },
    row.lineCount > 0 && may(statementDisputeRegistrationDecision) && { act: 'dispute', label: '登记争议', title: '客户不认单上的哪几笔' },
    open && !row.settled && mayCollect(may) && collect(row),
    { act: 'paper', label: '给客户的一份', title: '打印、存成 PDF，或者下载逐笔的表格' },
  ];
  return acts.flatMap((each) => (each && each.act !== main ? [each] : []));
}

export function accountTurn({ autoCut }: Pick<UnbilledAccountRecord, 'autoCut'>, { may, registers }: Hands): Turn<AccountAct> {
  if (autoCut !== 'NO_MOMENT') return gated(may, statementPublicationDecision, { act: 'issue', label: '出单', title: '不等到点，现在就出一张' });
  return registers ? { act: 'moment', label: '去放行', title: '到期截单出账还没放行，到点与手工都出不了单。去「结算参数 › 全公司」放行' } : { waits: '等放行出账', title: '到期截单出账还没放行，出不了单；要由能登结算参数的同事办' };
}
