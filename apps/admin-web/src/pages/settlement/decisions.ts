import type { RegistrationResponseBody } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';

/** 账务的运营决定口。表单在客户费用页与对账单页各自那里，这里只管送出去；所属公司由系统按登录身份记下。 */
export type SettlementDecisionKind = 'charge-confirmation' | 'charge-adjustment' | 'statement-publication' | 'statement-void';

export const settlementDecisionEndpoints: Record<SettlementDecisionKind, string> = {
  'charge-confirmation': '/settlement-charge-confirmations',
  'charge-adjustment': '/settlement-charge-adjustments',
  'statement-publication': '/settlement-statement-publications',
  'statement-void': '/settlement-statement-voids',
};

/** 各口答复的中文。没收录的原样示出英文原名。 */
export const settlementDecisionOutcomeLabels: Record<string, string> = {
  CHARGE_NOT_CONFIRMED: '这笔费用还没有确认',
  STATEMENT_PUBLISHED: '已发布',
  EXISTING_STATEMENT: '这一期已经发布过',
  PUBLICATION_INTENT_CONFLICT: '与已发布的内容不一致',
  STATEMENT_IMBALANCE: '申明总额与费用合计对不上',
  NO_CHARGE_IN_PERIOD: '本期没有可出账的费用',
  STATEMENT_CUT_UNCONFIGURED: '截单安排还没有登记',
  NUMBERING_RULE_COLLISION: '单号规则撞号，请先调整编号规则',
  DOCUMENT_NUMBER_TOO_LONG: '带上法人代码后单号太长，请先把编号格式改短',
  STATEMENT_VOIDED: '已作废',
  ALREADY_VOIDED: '此前已经作废',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  SETTLEMENT_MOMENT_UNCONFIGURED: '这一步的结算时点还没有登记',
  SETTLEMENT_MOMENT_NOT_ACCEPTED: '这一步的结算时点没有放行',
};

export function submitSettlementDecision(kind: SettlementDecisionKind, snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(settlementDecisionEndpoints[kind], snapshot);
}
