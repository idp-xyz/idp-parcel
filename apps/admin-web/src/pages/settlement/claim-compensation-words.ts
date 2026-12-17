// 索赔赔付核定的判读与措辞：那个数是怎么一步步来的、哪一步算不出来该怎么办、核定之后走到哪。算在服务端，这里只把它念出来。
// 码取后端封闭词，查不到的原样露出，不猜。纯函数，node:test 直接跑；摆放在 visibility/ClaimCompensationBlock.tsx 与赔付那一签。

import { compensationTermsText, noGoodsValue, percentText } from '../party/claim-compensation-terms';
import type {
  CompensationComputationRecord,
  CompensationDecisionRecord,
  CompensationDecisionResponseBody,
  CompensationFreightRecord,
  CompensationStandingRecord,
} from './claim-compensation-api';
import { formatMoney } from './money';
import { feeItemLabel } from './ops-refs';

export const compensationProgressScope = 'compensation-progress';

export const offsetMethod = 'OFFSET';
export const payoutMethod = 'PAYOUT';

export const compensationMethodLabels: Readonly<Record<string, string>> = {
  [offsetMethod]: '记进下一张对账单',
  [payoutMethod]: '另行付款给客户',
};

export function compensationMethodText(method: string): string {
  return compensationMethodLabels[method] ?? method;
}

// ---- 核定不了 ----

const holdTexts: Readonly<Record<string, string>> = {
  LIABILITY_PENDING: '认定责任之后再核定赔付。',
  PARCEL_UNRESOLVED: '找不到这件包裹所属的已受理运单，不知道该记进哪个客户账户。先核对包裹号，或确认运单已经受理。',
  SETTLEMENT_POLICY_NOT_ADOPTED: '这票运单受理时，客户合同没有带结算政策，不知道用什么币种、记进哪个账户，没法在这里核定。给合同补上结算政策之后，以后受理的运单就能核定。',
  SETTLEMENT_ACCOUNT_NOT_REGISTERED: '这个客户的应收账户还没有登记。到「结算参数」登记之后，回来重新读一次。',
};

/** 没有要核定的（责任不成立、先前也没赔过）答 null：责任结论那一段已经说清了，这里不再重复。 */
export function compensationHoldText(hold: string): string | null {
  return hold === 'NOTHING_DUE' ? null : (holdTexts[hold] ?? `现在核定不了（${hold}）。`);
}

// ---- 怎么算出来的 ----

/** 同一张计算单说给两处听：赔客户时照的是客户服务规则、退的是向客户收的费用；向供应商追偿时照的是它的协议、退的是它收的费用。 */
export interface ComputationVoice {
  rule: string;
  charged: string;
  noCharges: string;
}

export const customerVoice: ComputationVoice = {
  rule: '客户下单时适用的规则',
  charged: '已向客户收的费用',
  noCharges: '这件包裹没有向客户收过费用',
};

/** 走一步写一行：这一步叫什么、得出多少、凭什么。 */
export interface CompensationStep {
  label: string;
  value: string;
  note?: string;
}

const lossSourceNotes: Readonly<Record<string, string>> = { DECLARED: '客户下单时申报的货值', ENTERED: '核定的人照凭据填的' };
const weightSourceWords: Readonly<Record<string, string>> = { MEASURED: '称重', DECLARED: '客户申报' };

/** 汇率都是折成本位币的；本位币自己没有汇率，所以用到的币种里没有汇率的那一种就是它。 */
function rateNote(computation: CompensationComputationRecord): string | undefined {
  const used = [computation.loss?.currency, computation.terms?.currency, computation.currency];
  const base = used.find((currency) => currency && !computation.rates.some((rate) => rate.currency === currency)) ?? '本位币';
  const rates = computation.rates.map((rate) => `1 ${rate.currency} 折 ${rate.rate} ${base}`);
  return rates.length > 0 ? `按核定时的汇率，${rates.join('，')}` : undefined;
}

/** 货损怎样一步步变成赔付额。算到哪停在哪：没算出来的后几步不摆。 */
export function goodsSteps(computation: CompensationComputationRecord): CompensationStep[] {
  const { terms, loss, goods } = computation;
  if (!terms || terms.basis === noGoodsValue || !loss) return [];
  const steps: CompensationStep[] = [
    { label: '货损', value: formatMoney(loss.amountMinor, loss.currency), ...(computation.lossSource ? { note: lossSourceNotes[computation.lossSource] } : {}) },
  ];
  if (!goods) return steps;
  const currency = goods.loss.currency;
  const money = (minor: string | undefined) => formatMoney(minor, currency);
  if (currency !== loss.currency) {
    steps.push({ label: `折成 ${currency}`, value: money(goods.loss.amountMinor), ...noteOf(rateNote(computation)) });
  }
  if (terms.deductibleMinor && terms.deductibleMinor !== '0') {
    steps.push({ label: `减免赔 ${money(terms.deductibleMinor)}`, value: money(goods.afterDeductibleMinor) });
  }
  steps.push({ label: `赔 ${percentText(terms.ratioBasisPoints)}`, value: money(goods.afterRatioMinor) });
  if (goods.capMinor !== undefined) {
    const { weight } = computation;
    steps.push({
      label: goods.capByWeight ? `每公斤最多 ${money(terms.kilogramCapMinor)}` : '每件最多',
      value: money(goods.capMinor),
      ...(goods.capByWeight && weight ? { note: `这件重 ${weight.kilograms} 公斤（${weightSourceWords[weight.source] ?? weight.source}）` } : {}),
    });
  }
  if (computation.goodsMinor !== null) {
    steps.push({
      label: '应赔货值',
      value: formatMoney(computation.goodsMinor, computation.currency),
      ...(computation.currency === currency ? {} : noteOf(rateNote(computation))),
    });
  }
  return steps;
}

function noteOf(note: string | undefined): { note?: string } {
  return note === undefined ? {} : { note };
}

function chargedSteps(freight: readonly CompensationFreightRecord[], voice: ComputationVoice = customerVoice): CompensationStep[] {
  return freight.map((charge) => {
    const standing = !charge.confirmed ? '，还没有确认' : (charge.sharedWith ?? 1) > 1 ? `，${charge.sharedWith} 件共担` : '';
    return { label: voice.charged, value: formatMoney(charge.netMinor, charge.currency), note: `${feeItemLabel(charge.feeItem)}${standing}` };
  });
}

/** 没有规则可照、金额全由人填时，把手边有的数摆出来：下单时申报的货值，和为这件包裹已经收的费用。 */
export function referenceSteps(
  standing: Pick<CompensationStandingRecord, 'computation' | 'declaredValue'>,
  voice: ComputationVoice = customerVoice,
): CompensationStep[] {
  const { computation, declaredValue } = standing;
  if (!computation || computation.terms) return [];
  return [
    ...(declaredValue ? [{ label: '下单时申报的货值', value: formatMoney(declaredValue.amountMinor, declaredValue.currency) }] : []),
    ...chargedSteps(computation.freight, voice),
  ];
}

/** 运费退多少：先说这件包裹收了哪几笔，再说退几成。规则不退运费时没有这一段。 */
export function freightSteps(computation: CompensationComputationRecord, voice: ComputationVoice = customerVoice): CompensationStep[] {
  const refund = computation.terms?.freightRefundBasisPoints ?? 0;
  if (refund === 0) return [];
  const { freight } = computation;
  const steps = chargedSteps(freight, voice);
  if (computation.freightMinor !== null) {
    steps.push({
      label: `运费退 ${percentText(refund)}`,
      value: formatMoney(computation.freightMinor, computation.currency),
      ...(freight.length === 0 ? { note: voice.noCharges } : {}),
    });
  }
  return steps;
}

const declaredAbsenceTexts: Readonly<Record<string, string>> = {
  NOT_DECLARED: '规则按申报货值赔，这件包裹下单时没有申报货值。照客户给的凭据填货损金额，系统接着算。',
  NOT_ALLOCATED: '规则按申报货值赔，这票的货值是按整票申报的，没有分到这一件。照凭据填这一件的货损金额，系统接着算。',
  MIXED_CURRENCIES: '规则按申报货值赔，这件包裹里的货用了不止一种币种申报。照凭据填一个货损金额，系统接着算。',
};

/** 算不出来的每一处：为什么、怎么往下办。填了数照样能核定，只是要写依据。 */
export function compensationBlockTexts(standing: Pick<CompensationStandingRecord, 'computation' | 'declaredValueAbsence'>): string[] {
  const { computation } = standing;
  if (!computation) return [];
  return computation.blocks.map((block) => {
    switch (block) {
      case 'NO_TERMS':
        return '客户下单时适用的客户服务规则没有写这一类索赔怎么赔。照合同填金额、写明依据。以后要系统算，给客户服务规则补上赔付规则，发布新的一版。';
      case 'LOSS_MISSING':
        return (
          declaredAbsenceTexts[standing.declaredValueAbsence ?? ''] ??
          '规则按凭据证明的货值赔。照发票、采购单这类凭据填货损金额，系统接着算。'
        );
      case 'RATE_MISSING':
        return '要折算的币种没有今天能用的汇率。到「汇率与燃油费率」登记这一期再来，或者照合同自己折好填进去。';
      case 'WEIGHT_MISSING':
        return '规则按每公斤封顶，这件包裹没有称重，下单时也没有申报重量。自己算出上限再填。';
      case 'FREIGHT_UNCONFIRMED':
        return '规则要退运费，这件包裹还有费用没有确认。先到「费用明细」确认，或者自己填要退多少。';
      case 'FREIGHT_SHARED':
        return '规则要退运费，这件包裹有几件共担的费用，没有分到件。自己填这一件要退多少。';
      default:
        return `有一部分算不出来（${block}），自己填这一部分。`;
    }
  });
}

export function compensationRuleText(computation: CompensationComputationRecord): string | null {
  return computation.terms ? compensationTermsText(computation.terms) : null;
}

// ---- 进对账单 ----

/** 单上的赔付是从客户要付的里头减；从客户收回多给的那种是加回去。 */
export function deductionText(amountMinor: string, currency: string): string {
  return amountMinor.startsWith('-') ? formatMoney(amountMinor.slice(1), currency) : `-${formatMoney(amountMinor, currency)}`;
}

/** 这个账户还没进单的：检索按片段命中，账户与币种要一字不差地再认一遍。 */
export function unbilledCompensationsOf(rows: readonly CompensationDecisionRecord[], account: string, currency: string): CompensationDecisionRecord[] {
  return rows.filter((row) => row.account === account && row.currency === currency);
}

export function unbilledNote(rows: readonly Pick<CompensationDecisionRecord, 'entryMinor'>[], currency: string, carried: boolean): string {
  const total = rows.reduce((sum, row) => sum + BigInt(row.entryMinor), 0n);
  const moved = total < 0n ? `加上 ${formatMoney((-total).toString(), currency)}` : `减掉 ${formatMoney(total.toString(), currency)}`;
  return carried
    ? `这 ${rows.length} 笔随这张单带走，单上的应付比费用合计${moved}。`
    : `这 ${rows.length} 笔不会进这张单。要一起带走，勾上「把还没出账的调整与赔付随这张单带走」。`;
}

// ---- 核定 ----

const minorOf = (word: string | null): bigint => BigInt(word ?? '0');

/** 先前各次里已经给出去的合计（最小币单位）。没给出去的这次会整笔替掉，不算。 */
export function deliveredBefore(decisions: readonly Pick<CompensationDecisionRecord, 'delivered' | 'supersededBy' | 'entryMinor'>[]): bigint {
  return decisions.filter((decision) => decision.delivered && !decision.supersededBy).reduce((sum, decision) => sum + minorOf(decision.entryMinor), 0n);
}

/** 这次为什么要写依据；照规则算、一个字没改的第一次核定不用。 */
export function compensationReasonAsk(
  standing: Pick<CompensationStandingRecord, 'computation'> & { decisions: readonly unknown[] },
  goodsMinor: bigint | null,
  freightMinor: bigint | null,
): string | null {
  const { computation, decisions } = standing;
  if (decisions.length > 0) return '这是改定，写明为什么改。';
  if (!computation || computation.goodsMinor === null || computation.freightMinor === null) return '有一部分不是系统算的，写明金额怎么来的。';
  if (computation.lossSource === 'ENTERED') return '货损是你填的，写明凭什么，例如发票号、检验结果。';
  if ((goodsMinor !== null && goodsMinor !== minorOf(computation.goodsMinor)) || (freightMinor !== null && freightMinor !== minorOf(computation.freightMinor))) {
    return '和系统算的不一样，写明为什么。';
  }
  return null;
}

const refusalTexts: Readonly<Record<string, string>> = {
  LOSS_CURRENCY_UNKNOWN: '认不出货损的币种。',
  LOSS_OVER_DECLARED_VALUE: '规则按客户申报的货值赔，货损不能高于申报货值，也不能换币种。',
  LOSS_NOT_USED: '规则不赔货值，不用填货损。',
  REASON_REQUIRED: '这次要写依据。',
  LIABILITY_NOT_ESTABLISHED: '责任不成立，只能核定为不赔。',
  RECOVERY_CANNOT_BE_PAID_OUT: '这次是从客户收回，只能记进对账单。',
  NOTHING_TO_PAY_OUT: '这次没有要再给客户的，给付方式选记进对账单。',
  UNCHANGED: '和上一次核定的一样，没有要改的。',
  INVALID_AMOUNT: '金额不成立，或者先前已经给出去的那一笔记在另一个账户上。',
};

const lossRefusalTexts: Readonly<Record<string, string>> = {
  CURRENCY_UNKNOWN: refusalTexts.LOSS_CURRENCY_UNKNOWN,
  OVER_DECLARED: refusalTexts.LOSS_OVER_DECLARED_VALUE,
  NOT_USED: refusalTexts.LOSS_NOT_USED,
};

export function lossRefusalText(refusal: string): string {
  return lossRefusalTexts[refusal] ?? `填的货损不成立（${refusal}）。`;
}

export const compensationDecided = 'COMPENSATION_DECIDED';

/** 一次核定的答复说成话。 */
export function compensationAnswerText(body: CompensationDecisionResponseBody): string {
  switch (body.outcome) {
    case compensationDecided: {
      const latest = latestDecision(body.standing?.decisions ?? []);
      return latest ? `赔付已核定：${decidedAmountText(latest)}。` : '赔付已核定。';
    }
    case 'COMPENSATION_STALE':
      return '刚才责任结论变了，或者有别人核定过这一项，这次没有记下。已经换成最新的内容，看过之后再定。';
    case 'COMPENSATION_HELD':
      return `没有记下。${compensationHoldText(body.standing?.hold ?? '') ?? '责任不成立，没有要赔的。'}`;
    case 'NOT_ACCEPTED':
      return `没有记下。${refusalTexts[body.refusal ?? ''] ?? body.refusal ?? '内容没有写全，请核对。'}`;
    default:
      return `系统答复 ${body.outcome}。`;
  }
}

// ---- 核定过的 ----

export function latestDecision(decisions: readonly CompensationDecisionRecord[]): CompensationDecisionRecord | undefined {
  return decisions.reduce<CompensationDecisionRecord | undefined>((latest, decision) => (!latest || decision.sequence > latest.sequence ? decision : latest), undefined);
}

/** 「赔 50.00 CNY，另退运费 32.00 CNY」；两样都是零说不赔。 */
export function decidedAmountText(decision: Pick<CompensationDecisionRecord, 'goodsMinor' | 'freightMinor' | 'currency'>): string {
  const goods = decision.goodsMinor === '0' ? null : `赔货值 ${formatMoney(decision.goodsMinor, decision.currency)}`;
  const freight = decision.freightMinor === '0' ? null : `退运费 ${formatMoney(decision.freightMinor, decision.currency)}`;
  return [goods, freight].filter(Boolean).join('，') || '不赔';
}

/** 这一次记进账的与核定的合计不同时说清差在哪：改定之后只补差额，或把多给的收回来。 */
export function entryNote(decision: Pick<CompensationDecisionRecord, 'entryMinor' | 'totalMinor' | 'currency'>): string | null {
  if (decision.entryMinor === decision.totalMinor) return null;
  const entry = minorOf(decision.entryMinor);
  const amount = formatMoney((entry < 0n ? -entry : entry).toString(), decision.currency);
  if (entry === 0n) return '先前给的已经够了，这次没有再给或收回的。';
  return entry > 0n ? `先前已经给出去一部分，这次再给 ${amount}。` : `先前多给了，这次从客户收回 ${amount}。`;
}

/** 走到哪、下一步该谁做什么。 */
export function progressText(decision: Pick<CompensationDecisionRecord, 'progress' | 'statement' | 'paidMinor' | 'entryMinor' | 'currency' | 'compensation'>): string {
  switch (decision.progress) {
    case 'AWAITING_STATEMENT':
      return '还没有进对账单。给这个客户出下一张对账单时勾上「把还没出账的调整与赔付随这张单带走」，就记进去了。';
    case 'ON_STATEMENT':
      return `已记进对账单 ${decision.statement ?? ''}。`;
    case 'AWAITING_PAYMENT':
      return `等财务付款。付了之后到「收付款核销」登记这笔付款，核到客户赔付 ${decision.compensation}。`;
    case 'PARTLY_PAID':
      return `已付 ${formatMoney(decision.paidMinor, decision.currency)}，共 ${formatMoney(decision.entryMinor, decision.currency)}，其余等财务付。`;
    case 'PAID':
      return '已经付给客户。';
    case 'SUPERSEDED':
      return '后来又核定过一次，这一次没有给出去，不作数了。';
    case 'NOTHING_TO_GIVE':
      return '没有要给或收回的。';
    default:
      return decision.progress;
  }
}
