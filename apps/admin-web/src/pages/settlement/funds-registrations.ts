// 收付款核销页「登记收付款」签的两张表单：登记一笔、更正一笔。纯 TypeScript，node:test 直接测。形状以
// internal/settlementaccounting/adapters/registrationjson 的 ExternalFundsFactFromJSON 与 ExternalFundsFactCorrectionFromJSON 为准。
// 版本不让人填：首次登记就是第一版，更正接在这笔钱当前的那一版之后，两处都由页面算出来——填错了服务端只会答回指不对。

import type { GuidedFormDefinition, GuidedFormValues, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { currentRefdataNames, type RefdataNames } from '../refdata-names';
import {
  fundsCorrectionOutcomeLabels,
  fundsRegistrationEndpoints,
  fundsRegistrationOutcomeLabels,
  type ExternalFundsFactRecord,
} from './api';
import { FundsAmountError, minorAmountOf, postShaped } from './funds-decisions';
import { formatMoney } from './money';

/** 收付款种类的封闭集，词与 domain.FundsFactKind 同字。括号里说钱往哪走：登错方向的那笔映射不到它该去的地方。 */
export const fundsFactKindOptions: readonly GuidedSelectOption[] = [
  { value: 'RECEIPT_CONFIRMED', label: '到账（客户或责任方付来的钱）' },
  { value: 'PAYMENT_CONFIRMED', label: '已付出（付供应商、赔客户、缴税的钱）' },
  { value: 'FUNDS_RETURNED', label: '资金退回（退给客户的余款，或付出去又被退回的钱）' },
  { value: 'PAYMENT_FAILED', label: '付款失败（没有钱动过，只留个记录）' },
];

const firstVersion = 'v1';

/** 接在当前那一版之后的版本号：末尾是数字就加一，不是就补上第二版的后缀。 */
export function fundsFactVersionAfter(current: string): string {
  const numbered = /^(.*?)(\d+)$/.exec(current);
  return numbered ? `${numbered[1]}${BigInt(numbered[2]) + 1n}` : `${current}-2`;
}

function amountMinorOf(raw: unknown, currency: string, names: RefdataNames): number {
  const amountMinor = minorAmountOf(String(raw ?? ''), currency, names);
  if (amountMinor === undefined) throw new FundsAmountError(`金额换不成 ${currency || '所填币种'} 的最小单位：核对币种与小数位`);
  return amountMinor;
}

function currencySuggestions(names: RefdataNames): GuidedSelectOption[] {
  return [...names.currencies].map(([value, label]) => ({ value, label }));
}

export function fundsFactForm(facts: readonly ExternalFundsFactRecord[], names: RefdataNames = currentRefdataNames()): GuidedFormDefinition {
  const sources = [...new Set(facts.map((fact) => fact.source))].map((source) => ({ value: source, label: source }));
  return {
    fields: [
      { path: 'kind', label: '这笔钱是', kind: 'select', required: true, options: fundsFactKindOptions },
      { path: 'factRef', label: '银行流水号', kind: 'text', required: true, hint: '照回单上的流水号或支付单号填；同一个号只登一次' },
      {
        path: 'sourceRef',
        label: '哪个账户或支付系统',
        kind: 'text',
        required: true,
        suggestions: sources,
        hint: '这笔记录出自哪里；以前用过的能直接挑',
      },
      { path: 'currency', label: '币种', kind: 'text', required: true, suggestions: currencySuggestions(names), placeholder: '如 CNY' },
      { path: 'amount', label: '金额', kind: 'decimal', required: true, hint: '照回单填，如 182.00；付出去的钱也填正数' },
      { path: 'payerRef', label: '付款人', kind: 'text', hint: '回单上的付款方；没有可以不填' },
      { path: 'occurredAt', label: '到账或付款时间', kind: 'datetime', required: true, hint: '银行记录的时间，不是现在' },
    ],
  };
}

export function fundsFactPayload(values: GuidedFormValues, names: RefdataNames = currentRefdataNames()): Record<string, unknown> {
  const { amount, ...rest } = values;
  const currency = String(values.currency ?? '').trim().toUpperCase();
  return { ...rest, currency, amountMinor: amountMinorOf(amount, currency, names), version: firstVersion };
}

export function fundsCorrectionForm(facts: readonly ExternalFundsFactRecord[]): GuidedFormDefinition {
  return {
    fields: [
      {
        path: 'factRef',
        label: '更正哪一笔',
        kind: 'select',
        required: true,
        options: facts.map((fact) => ({ value: fact.fact, label: `${fact.fact} · 现在是 ${formatMoney(fact.amount, fact.currency)}` })),
        hint: '这里没有的，先在「收付款」里搜出来点一下',
      },
      { path: 'amount', label: '正确的金额', kind: 'decimal', hint: '填改正之后的整个金额，不是差额；币种不变。金额没错就空着' },
      { path: 'payerRef', label: '补上付款人', kind: 'text', hint: '登的时候没写付款人的才补得上；写过的不能改' },
      { path: 'correctedAt', label: '更正时间', kind: 'datetime', required: true, hint: '银行或支付系统更正的时间，不早于原来的到账或付款时间' },
    ],
  };
}

export function fundsCorrectionPayload(
  values: GuidedFormValues,
  facts: readonly ExternalFundsFactRecord[],
  names: RefdataNames = currentRefdataNames(),
): Record<string, unknown> {
  const fact = facts.find((candidate) => candidate.fact === values.factRef);
  if (fact === undefined) throw new FundsAmountError('没有找到要更正的那笔收付款：先在「收付款」里点中它');
  const amount = String(values.amount ?? '').trim();
  const payer = String(values.payerRef ?? '').trim();
  if (!amount && !payer) throw new FundsAmountError('金额和付款人至少填一样');
  return {
    factRef: fact.fact,
    corrects: fact.version,
    version: fundsFactVersionAfter(fact.version),
    // 只补付款人的，金额照册上现在这一版交。
    amountMinor: amount ? amountMinorOf(amount, fact.currency, names) : Number(fact.amount),
    correctedAt: values.correctedAt,
    ...(payer ? { payerRef: payer } : {}),
  };
}

/** 更正口比登记口多带的两格：已经核销的多出来多少（最小货币单位），以及哪几个结算账户的余额没有跟着重算。 */
export interface FundsCorrectionAnswer extends RegistrationResponseBody {
  overAppliedMinor?: number;
  unreconciledScopes?: readonly { legalEntity: string; account: string; currency: string }[];
}

/**
 * 更正成立之后还要人去收拾的事。两格缺席即没有这件事，不替服务端补一句；也不说「余额已重新算好」——没有核到任何账户的
 * 钱没有余额可算，账对不平的那几个账户恰恰没有重算。撤销哪一笔由人定，系统不代撤。
 */
export function fundsCorrectionWarnings(answer: FundsCorrectionAnswer, currency: string, names: RefdataNames = currentRefdataNames()): string[] {
  const warnings: string[] = [];
  if (answer.overAppliedMinor !== undefined && answer.overAppliedMinor > 0) {
    const excess = formatMoney(String(answer.overAppliedMinor), currency, currency, names);
    warnings.push(`已经核销的比更正后的金额多出 ${excess}。到「核销」里撤销核多了的那一笔，再按新金额重新核。`);
  }
  const scopes = answer.unreconciledScopes ?? [];
  if (scopes.length > 0) {
    const named = scopes.map((scope) => `${scope.account}（${scope.legalEntity}，${scope.currency}）`).join('、');
    warnings.push(`这几个结算账户的账对不平，余额还是更正之前的数：${named}。先核对记在它们名下的核销与调整；对平之后，下一次核销或更正会把余额重新算过来。`);
  }
  return warnings;
}

/** 「登记收付款」签的两口。facts 是此刻读回的那几笔：给来源作候选，也给更正挑是哪一笔。 */
export function fundsRegistrationTargets(facts: readonly ExternalFundsFactRecord[]): RegistrationTarget[] {
  const registration = fundsRegistrationEndpoints['external-funds-fact'];
  const correction = fundsRegistrationEndpoints['external-funds-fact-correction'];
  return [
    {
      id: 'external-funds-fact',
      label: '登记一笔',
      title: '登记一笔收付款',
      endpoint: `POST ${registration}`,
      form: fundsFactForm(facts),
      snapshotHint: '照银行回单登记实际收到或付出的钱。登记只是记下这笔钱，它付的是哪张单、哪笔应付，接着在「核销」里认定。',
      submit: postShaped(registration, (snapshot) => fundsFactPayload(snapshot as GuidedFormValues)),
      outcomeLabels: fundsRegistrationOutcomeLabels,
    },
    {
      id: 'external-funds-fact-correction',
      label: '更正',
      title: '更正一笔收付款',
      endpoint: `POST ${correction}`,
      form: fundsCorrectionForm(facts),
      snapshotHint: '能改金额，能补上原来没写的付款人；原来那一版留在历史里。流水号、种类、币种或时间登错了，那是另一笔收付款，请另行登记。',
      submit: async (snapshot) => {
        const answer = await postShaped(correction, (values) => fundsCorrectionPayload(values as GuidedFormValues, facts))(snapshot);
        if (answer.kind !== 'outcome') return answer;
        const currency = facts.find((fact) => fact.fact === (snapshot as GuidedFormValues).factRef)?.currency ?? '';
        return { ...answer, body: { ...answer.body, pageWarnings: fundsCorrectionWarnings(answer.body, currency) } };
      },
      outcomeLabels: fundsCorrectionOutcomeLabels,
    },
  ];
}

/** 点中一笔收付款时更正那张带进去的格。 */
export function fundsCorrectionPrefill(fact: ExternalFundsFactRecord | undefined): Record<string, GuidedFormValues | undefined> {
  return fact ? { 'external-funds-fact-correction': { factRef: fact.fact } } : {};
}
