// 客户费用页两张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。

import type { RegistrationResponseBody } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { settlementDecisionOutcomeLabels, submitSettlementDecision } from '../settlement/decisions';
import { good, read, unread, type Reading, type Said, type ShipmentJob } from '../shipment-request/shipment-draft';

type Answer = RegistrationResponseBody & { outcome: string; undecidedReason?: string; cause?: string };
const refused = ({ cause }: Answer) => (cause ? `没有受理：${cause}。` : '没有受理：填的内容不成立。');
/** 时点没登、没放行的几种，各口答一样的词。 */
const shared: Readonly<Record<string, Said | ((body: Answer) => Said)>> = {
  SOURCE_NOT_ACCEPTED: refused,
  SETTLEMENT_MOMENT_UNCONFIGURED: `${settlementDecisionOutcomeLabels.SETTLEMENT_MOMENT_UNCONFIGURED}，去「结算参数」登上再来。`,
  SETTLEMENT_MOMENT_NOT_ACCEPTED: `${settlementDecisionOutcomeLabels.SETTLEMENT_MOMENT_NOT_ACCEPTED}，过了那个时点再来。`,
};
const undecided: Readonly<Record<string, string>> = {
  CONDITION_UNCONFIGURED: '这个费用项目还没登确认条件，去「结算参数 › 确认与对账」登上再来。',
  CONFIRMATION_FACTS_UNCONFIGURED: '这笔费用没有记下向谁收、记进哪个结算账户，确认不了。这几样是算出费用那一刻系统记的，页面上补不了，请系统管理员从后台补登。',
};
const later = '系统这会儿读不全要核的几样，没有确认。过一会儿再按一次。';

export function readConfirmation(answer: ApiResult<RegistrationResponseBody>): Reading {
  return read(answer as ApiResult<Answer>, {
    ...shared,
    CHARGE_CONFIRMED: good('确认了'),
    ALREADY_CONFIRMED: good('已经确认过了'),
    CHARGE_SUPERSEDED: { done: false, over: true, text: '这笔后来重新算过，以新的为准，不用确认。' },
    CONDITION_NOT_MET: '要等的事还没到，这会儿确认不了；到了系统会自己确认。',
    CONFIRM_UNDECIDED: ({ undecidedReason = '' }) => undecided[undecidedReason] ?? later,
  });
}
export const confirmJobs = (rows: readonly { charge: string; name: string }[]): ShipmentJob[] =>
  rows.map(({ charge, name }) => ({ key: charge, name, content: { charge }, run: async () => readConfirmation(await submitSettlementDecision('charge-confirmation', { charge })) }));

export interface AdjustmentPayload {
  /** 表单打开时起的标识：没等到答复再按一次还是同一笔。 */
  adjustment: string;
  charge: string;
  kind: 'PRICING_CORRECTION' | 'COMMERCIAL_CONCESSION';
  direction: 'DEBIT' | 'CREDIT';
  evaluation?: string;
  authorization?: string;
  originalCurrency: string;
  originalMinor: string;
  settlementCurrency: string;
  settlementMinor: string;
  conversion?: string;
}
export function readAdjustment(answer: ApiResult<RegistrationResponseBody>): Reading {
  if (answer.kind !== 'outcome') return unread(answer);
  return read(answer as ApiResult<Answer>, {
    ...shared,
    ADJUSTMENT_RECORDED: good('出下一张对账单时带走'),
    ALREADY_RECORDED: good('刚才那次已经记上了，没有重复记'),
    ADJUSTMENT_CONFLICT: '刚才那一次其实已经记上了，和现在填的不一样。关掉，在这笔费用上看记的是什么；还要改的再登一笔。',
    ADJUSTMENT_EXCEEDS_CHARGE: '减收超过了这笔费用此刻收的数，可能刚有别人也登了一笔。关掉重新打开，照新的来。',
    CHARGE_NOT_CONFIRMED: '这笔费用还没有确认，确认了才能调整。',
  });
}
export const adjustmentJob = (payload: AdjustmentPayload): ShipmentJob => ({ key: payload.adjustment, content: payload, run: async () => readAdjustment(await submitSettlementDecision('charge-adjustment', payload)) });
