// 计价的两条职责规则：价卡发布审批（录入价卡草稿的人与批准的人）与参考复核（登记汇率、燃油费率、分区表的人与复核的人）。
// 各是一家公司一条，登了之后价卡草稿才批得了、参考取值才复核得了；没登时批准口与复核口都答未配置。登记与读回只对持操作者
// 接入管理授予的人开，判据同商业的审批规则（../party/approval-duty-rule.ts）。纯 TypeScript，node:test 直接测。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';

export type PricingDutyRuleKind = 'priceCardApproval' | 'referenceReview';

export const pricingDutyRuleKinds: readonly PricingDutyRuleKind[] = ['priceCardApproval', 'referenceReview'];

/** 册上的一条。registered 为假即未登记，其余两格缺席；requiredGrant 缺席即不另外要求。 */
export interface PricingDutyRuleReading {
  registered: boolean;
  requiresDistinctSubjects?: boolean;
  requiredGrant?: string;
}

export interface PricingDutyRulesBody {
  outcome: 'PRICING_DUTY_RULES_READ';
  priceCardApproval: PricingDutyRuleReading;
  referenceReview: PricingDutyRuleReading;
  /** 登记时可以要求的授予，由服务端给；页面据它摆选项，不抄第二份。 */
  grants: string[];
}

export function readPricingDutyRules(): Promise<ApiResult<PricingDutyRulesBody>> {
  return exchangeMasterData<PricingDutyRulesBody>('/pricing-duty-rules-administration');
}

export interface PricingDutyRulePayload {
  requiresDistinctSubjects: boolean;
  requiredGrant?: string;
}

const registrationPaths: Record<PricingDutyRuleKind, string> = {
  priceCardApproval: '/pricing-price-card-approval-duty-rule-registrations',
  referenceReview: '/pricing-reference-review-duty-rule-registrations',
};

export function registerPricingDutyRule(
  kind: PricingDutyRuleKind,
  payload: PricingDutyRulePayload,
): Promise<ApiResult<{ outcome: string }>> {
  return postMasterData<{ outcome: string }>(registrationPaths[kind], payload);
}

/** 两条规则各自的叫法：卡片标题、说明、两个角色的称呼与两个选项的注解。 */
export interface PricingDutyRuleCopy {
  title: string;
  description: string;
  maker: string;
  checker: string;
  distinctNote: string;
  sameNote: string;
}

export const pricingDutyRuleCopy: Readonly<Record<PricingDutyRuleKind, PricingDutyRuleCopy>> = {
  priceCardApproval: {
    title: '价卡发布的审批',
    description: '售价卡和成本卡的草稿，录入后要有人批准才能发布。这里定批准要守的规则；没登记时，价卡草稿谁也批不了。',
    maker: '录入的人',
    checker: '批准的人',
    distinctNote: '自己录入的价卡草稿不能自己批准，要另一位具有相应审批权限的同事来批。',
    sameNote: '录入的人可以自己批准。只有一位同事负责价格时选这个，否则没人批得了。',
  },
  referenceReview: {
    title: '汇率、燃油费率与分区表的复核',
    description:
      '登记的汇率、燃油费率、分区表和偏远档位表，要有人复核通过才参与计价。这里定复核要守的规则；没登记时，这些数值谁也复核不了。',
    maker: '登记的人',
    checker: '复核的人',
    distinctNote: '自己登记的数值不能自己复核，要另一位具有相应审批权限的同事来核。',
    sameNote: '登记的人可以自己复核。只有一位同事负责这些数值时选这个，否则没人复核得了。',
  },
};

/** 一句话说完这条规则。 */
export function pricingDutyRuleSentence(kind: PricingDutyRuleKind, rule: PricingDutyRulePayload, grantWords: (grant: string | undefined) => string): string {
  const copy = pricingDutyRuleCopy[kind];
  const separation = rule.requiresDistinctSubjects ? '必须是不同的人' : '可以是同一个人';
  const grant = rule.requiredGrant ? `；${copy.checker}另须持有${grantWords(rule.requiredGrant)}授予` : '';
  return `${copy.maker}与${copy.checker}${separation}${grant}`;
}

/** 登记之后看到的那一句。done 为假的都没有改动册上的东西。 */
export function pricingDutyRuleOutcomeNote(outcome: string): { done: boolean; text: string } {
  switch (outcome) {
    case 'RECORDED':
      return { done: true, text: '已登记。从现在起按这条规则办。' };
    case 'ALREADY_REGISTERED':
      return { done: true, text: '册上已经是这一条，没有重复登记。' };
    case 'CONTENT_CONFLICT':
      return { done: false, text: '没有登记：本公司已经登过另一条，请在审批规则页核对当前版本。' };
    case 'GRANT_NOT_HOLDABLE':
      return { done: false, text: '没有登记：要求的那一格授予没有人持得到，登了就谁也办不了。请从列表里另选。' };
    case 'NOT_ACCEPTED':
      return { done: false, text: '没有登记：这条规则立不住，请重新选。' };
    default:
      return { done: false, text: `后端答了一个这里不认识的结果（${outcome}），没有当成登上了。` };
  }
}
