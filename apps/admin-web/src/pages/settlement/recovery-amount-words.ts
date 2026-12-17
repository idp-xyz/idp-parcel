// 应追偿金额的判读与措辞。计算单与赔客户那一张同一个形状，逐步怎么念取 claim-compensation-words.ts；这里只写向供应商要钱时不同的几句。
// 纯函数，node:test 直接跑；摆放在 visibility/RecoveryAmountBlock.tsx。

import type { ComputationVoice } from './claim-compensation-words';
import { lossRefusalText } from './claim-compensation-words';
import { formatMoney } from './money';
import type { RecoveryAmountDecisionRecord, RecoveryAmountDecisionResponseBody, RecoveryAmountStandingRecord } from './recovery-amount-api';

export const supplierVoice: ComputationVoice = {
  rule: '协议约定',
  charged: '它收的费用',
  noCharges: '没有查到它为这件包裹收过费用',
};

export const currencyRequiredHold = 'CURRENCY_REQUIRED';

/** 核定不了时的一句；要先选币种的那一种不在这里，表单照样摆出来。 */
export function recoveryAmountHoldText(hold: string): string {
  switch (hold) {
    case 'MATTER_CLOSED':
      return '这一项已经结束，金额不再改。';
    case 'ALREADY_ACCEPTED':
      return '对方已经照这个数认可了，金额不再改。对方改口的，先把新的答复记下来。';
    default:
      return `现在核定不了（${hold}）。`;
  }
}

const declaredAbsenceTexts: Readonly<Record<string, string>> = {
  NOT_DECLARED: '协议按申报货值赔，这件包裹下单时没有申报货值。照凭据填货损金额，系统接着算。',
  NOT_ALLOCATED: '协议按申报货值赔，这票的货值是按整票申报的，没有分到这一件。照凭据填这一件的货损金额，系统接着算。',
  MIXED_CURRENCIES: '协议按申报货值赔，这件包裹里的货用了不止一种币种申报。照凭据填一个货损金额，系统接着算。',
};

/** 算不出来的每一处：为什么、怎么往下办。填了数照样能核定，只是要写依据。 */
export function recoveryBlockTexts(standing: Pick<RecoveryAmountStandingRecord, 'matter' | 'computation' | 'declaredValueAbsence'>): string[] {
  return (standing.computation?.blocks ?? []).map((block) => {
    switch (block) {
      case 'NO_TERMS':
        return standing.matter.agreement
          ? '协议没有写这种损失赔多少。照合同原文自己算出金额、写明依据；以后要系统算，给协议补上赔多少的条款，发布新的一版。'
          : '这一项不凭供应商协议追，系统没有条款可照。照依据自己算出金额，写明怎么来的。';
      case 'LOSS_MISSING':
        return declaredAbsenceTexts[standing.declaredValueAbsence ?? ''] ?? '协议按证明的货值赔。照发票、采购单这类凭据填货损金额，系统接着算。';
      case 'RATE_MISSING':
        return '要折算的币种没有今天能用的汇率。到「汇率与燃油费率」登记这一期再来，或者照协议自己折好填进去。';
      case 'WEIGHT_MISSING':
        return '协议按每公斤封顶，这件包裹没有称重，下单时也没有申报重量。自己算出上限再填。';
      case 'FREIGHT_SHARED':
        return '协议要退运费，它收的费用是几件一起收的，没有分到件。自己填这一件要退多少。';
      default:
        return `有一部分算不出来（${block}），自己填这一部分。`;
    }
  });
}

const refusalTexts: Readonly<Record<string, string>> = {
  CURRENCY_UNKNOWN: '认不出选的币种。',
  LOSS_CURRENCY_UNKNOWN: '认不出货损的币种。',
  LOSS_OVER_DECLARED_VALUE: '协议按申报的货值赔，货损不能高于申报货值，也不能换币种。',
  LOSS_NOT_USED: '协议不赔货值，不用填货损。',
  REASON_REQUIRED: '这次要写依据。',
  NOTHING_TO_RECOVER: '算下来没有要追的。不追的，在下面结束这一项。',
  UNCHANGED: '和上一次核定的一样，没有要改的。',
  INVALID_AMOUNT: '金额不成立，请核对。',
};

const enteredLossRefusals: Readonly<Record<string, string>> = { OVER_DECLARED: refusalTexts.LOSS_OVER_DECLARED_VALUE, NOT_USED: refusalTexts.LOSS_NOT_USED };

export function recoveryLossRefusalText(refusal: string): string {
  return enteredLossRefusals[refusal] ?? lossRefusalText(refusal);
}

export const recoveryAmountDecided = 'RECOVERY_AMOUNT_DECIDED';

export function latestAmount(decisions: readonly RecoveryAmountDecisionRecord[]): RecoveryAmountDecisionRecord | undefined {
  return decisions.reduce<RecoveryAmountDecisionRecord | undefined>((latest, decision) => (!latest || decision.sequence > latest.sequence ? decision : latest), undefined);
}

/** 「追货值 50.00 CNY，追运费 32.00 CNY」。 */
export function recoveryAmountText(decision: Pick<RecoveryAmountDecisionRecord, 'goodsMinor' | 'freightMinor' | 'currency'>): string {
  const goods = decision.goodsMinor === '0' ? null : `追货值 ${formatMoney(decision.goodsMinor, decision.currency)}`;
  const freight = decision.freightMinor === '0' ? null : `追运费 ${formatMoney(decision.freightMinor, decision.currency)}`;
  return [goods, freight].filter(Boolean).join('，');
}

export function recoveryAmountAnswerText(body: RecoveryAmountDecisionResponseBody): string {
  switch (body.outcome) {
    case recoveryAmountDecided: {
      const latest = latestAmount(body.standing?.decisions ?? []);
      return latest ? `应追偿金额已核定：${formatMoney(latest.totalMinor, latest.currency)}` : '应追偿金额已核定';
    }
    case 'RECOVERY_AMOUNT_STALE':
      return '刚才有别人核定过这一项，这次没有记下。已经换成最新的内容，看过之后再定。';
    case 'RECOVERY_AMOUNT_HELD':
      return `没有记下。${body.standing?.hold === currencyRequiredHold ? '先选向对方要哪种币。' : recoveryAmountHoldText(body.standing?.hold ?? '')}`;
    case 'NOT_ACCEPTED':
      return `没有记下。${refusalTexts[body.refusal ?? ''] ?? body.refusal ?? '内容没有写全，请核对。'}`;
    default:
      return `系统答复 ${body.outcome}。`;
  }
}
