// 商业规则各册怎么填：哪几格必填、正文里照抄外面哪几格。载荷与路径在各册自己的 *-form.ts，表单骨架在 rule-form.ts。
import { creditPolicyFieldPaths, creditPolicyLocalProblems, creditPolicyPayloadOf, type CreditPolicyDraft } from './credit-policy-form';
import {
  controlPolicyFieldPaths,
  controlPolicyLocalProblems,
  controlPolicyPayloadOf,
  type ControlPolicyDraft,
} from './pre-acceptance-financial-control-policy-form';
import { pricePolicyFieldPaths, pricePolicyLocalProblems, pricePolicyPayloadOf, showsTaxClassification, type PricePolicyDraft } from './price-policy-form';
import { acceptanceRulePackageFieldPaths, acceptanceRulePackageLocalProblems, payloadOf as packagePayloadOf, sectionDeclared, type AcceptanceRulePackageDraft } from './acceptance-rule-package-form';
import { authorizationRuleFieldPaths, authorizationRuleLocalProblems, payloadOf as authorizationPayloadOf, type AuthorizationRuleDraft } from './authorization-rule-form';
import { deadlineRowNamesClaimKind, serviceRuleFieldPaths, serviceRuleLocalProblems, serviceRulePayloadOf, type ServiceRuleDraft } from './customer-service-rule-form';
import { linesOf } from './picked-lines';
import type { RuleBook, RuleShell } from './rule-form';

export const need = (value: string, path: string, text: string): Record<string, string> => (value.trim() ? {} : { [path]: text });

/** 同一张表里撞上的后一行：两行说同一件事，服务端整份不收。键空着的行还没填完，不算。 */
export function repeated(keys: readonly string[], path: (i: number) => string, word: string): Record<string, string> {
  const found: Record<string, string> = {};
  keys.forEach((key, i) => {
    const first = keys.indexOf(key);
    if (key && first < i) found[path(i)] = `和第 ${first + 1} ${word}重了，留一${word}`;
  });
  return found;
}
/** 几样都填了才成键。 */
export const keyOf = (...parts: readonly string[]) => (parts.every((part) => part.trim()) ? JSON.stringify(parts.map((part) => part.trim())) : '');

export const creditBook: RuleBook<CreditPolicyDraft> = {
  kind: 'CREDIT_POLICY',
  slot: (d) => keyOf(d.scope, d.legalEntity, d.authorityLevel, d.chargeType),
  payload: creditPolicyPayloadOf,
  local: creditPolicyLocalProblems,
  paths: () => creditPolicyFieldPaths,
  mirror: (d) => ({ ...d, bodyEffectiveStartsAt: d.effectiveStartsAt, bodyEffectiveEndsAt: d.effectiveEndsAt }),
  alias: { 'creditPolicy.effectiveStartsAt': 'effectiveStartsAt', 'creditPolicy.effectiveEndsAt': 'effectiveEndsAt', 'creditPolicy.limitMinor': 'creditPolicy.limit', 'creditPolicy.limitRatioBasisPoints': 'creditPolicy.limit' },
  missing: (d) => ({
    ...need(d.legalEntity, 'creditPolicy.legalEntity', '选哪家公司给的额度'),
    ...need(d.authorityLevel, 'creditPolicy.authorityLevel', '写明是哪一级的额度'),
    ...need(d.chargeType, 'creditPolicy.chargeType', '写明管哪类费用'),
    ...need(d.limitMinor + d.limitRatioBasisPoints, 'creditPolicy.limit', '写明额度；不给信用就填 0'),
    ...(d.limitRatioBasisPoints.trim() ? need(d.ratioBase, 'creditPolicy.ratioBase', '选按什么算比例') : {}),
  }),
};

/** 正文的范围空着就跟业务范围；旧版两处本来不同的，照原样各记各的。 */
export const priceBook: RuleBook<PricePolicyDraft> = {
  kind: 'PRICE_RULE',
  slot: (d) => keyOf(d.direction, d.policyScope),
  payload: pricePolicyPayloadOf,
  local: pricePolicyLocalProblems,
  paths: () => pricePolicyFieldPaths,
  mirror: (d) => ({
    ...d,
    policyScope: d.policyScope || d.scope,
    policyEffectiveStartsAt: d.effectiveStartsAt,
    policyEffectiveEndsAt: d.effectiveEndsAt,
    taxClassification: showsTaxClassification(d) ? d.taxClassification : '',
  }),
  innerScope: { path: 'pricePolicy.scope', of: (d) => d.policyScope },
  alias: { 'pricePolicy.effectiveStartsAt': 'effectiveStartsAt', 'pricePolicy.effectiveEndsAt': 'effectiveEndsAt' },
  missing: (d) => ({
    ...need(d.direction, 'pricePolicy.direction', '选定的是卖价、买价还是内部价'),
    ...need(d.pricingPlan, 'pricePolicy.pricingPlan', '选一份价格表，或写下它的编号@版本'),
    ...need(d.planDirection, 'pricePolicy.planDirection', '选这份价格表是卖价、买价还是内部价'),
    ...need(d.conversion, 'pricePolicy.conversion', '方向不同，选怎么换算'),
    ...need(d.taxDisposition, 'pricePolicy.caliber.taxDisposition', '选价格含不含税'),
    ...(d.taxDisposition && showsTaxClassification(d) ? need(d.taxClassification, 'pricePolicy.caliber.taxClassification', '写明按哪个税务分类') : {}),
    ...(d.fxQuoteType || d.fxAsOfSemantics || d.fxAsOfPolicyVersion
      ? {
          ...need(d.fxQuoteType, 'pricePolicy.caliber.fx.quoteType', '写明用哪种牌价'),
          ...need(d.fxAsOfSemantics, 'pricePolicy.caliber.fx.asOfSemantics', '选按哪个时点取汇率'),
          ...need(d.fxAsOfPolicyVersion, 'pricePolicy.caliber.fx.asOfPolicyVersion', '写明时点规则的版本'),
        }
      : {}),
  }),
};

/** 控制项按摆的先后执行，顺序号不用人填。 */
export const ordered = (d: ControlPolicyDraft): ControlPolicyDraft => ({ ...d, controls: d.controls.map((row, i) => ({ ...row, order: String(i + 1) })) });
export const controlBook: RuleBook<ControlPolicyDraft> = {
  kind: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
  slot: (d) => keyOf(d.scope),
  payload: controlPolicyPayloadOf,
  local: (d, zone) => controlPolicyLocalProblems(ordered(d), zone),
  // 顺序按摆的先后，没有自己的格。
  paths: (d) => controlPolicyFieldPaths(d).filter((path) => !path.endsWith('.order')),
  mirror: ordered,
  missing: (d) => {
    const root = 'preAcceptanceFinancialControlPolicy';
    const rows = d.controls.map((row, i) => {
      const path = `${root}.controls[${i}]`;
      return {
        ...need(row.control, `${path}.control`, '选做哪种控制'),
        ...need(row.chargeScope, `${path}.chargeScope`, '写明管哪项费用'),
        ...need(row.onFailure, `${path}.onFailure`, '选不通过怎么办'),
        ...need(row.responsibility, `${path}.responsibility`, '写明没通过由谁负责'),
      };
    });
    const twins = repeated(d.controls.map((row) => keyOf(row.control, row.chargeScope)), (i) => `${root}.controls[${i}]`, '项');
    return Object.assign(need(d.jointPassCondition, `${root}.jointPassCondition`, '选怎样算通过'), d.controls.length ? {} : { [`${root}.controls`]: '至少加一项控制' }, twins, ...rows);
  },
};

/** 从册上一版开出新版：外面几格从今天起，正文照抄；正文范围和版本范围一样的就空着跟着走。 */
export function openedFrom<D extends RuleShell>(draft: D, of: { scope: string; today: string }): D {
  return { ...draft, version: '', scope: draft.scope || of.scope, effectiveStartsAt: of.today, effectiveEndsAt: '' };
}

/** 哪个动作该由哪一级办：办的时候按这一级去对，写错一个字就对不上，所以选了动作就替人填好。资料修订由公司自己定。 */
export const levelFor = (action: string) => (action === 'WAREHOUSE_FULFILLMENT_AGENCY' ? 'WAREHOUSE_FULFILLMENT_AGENT' : ['MANUAL_REVIEW', 'ACTIVE_REJECTION', 'AUTHORIZED_DISPOSITION', 'CONTROLLED_CLOSURE', 'REOPENING'].includes(action) ? 'OPERATION_DECISION_HOLDER' : '');
export const authorizationBook: RuleBook<AuthorizationRuleDraft> = {
  kind: 'AUTHORIZATION_RULE',
  // 一个范围里只认一份「谁能取消」，写的是不是同一方都一样。
  slot: (d) => (d.body === 'grant' ? keyOf(d.grant.action, d.grant.legalEntity, d.grant.level, d.grant.scope) : d.rows.some((row) => row.party.trim()) ? keyOf('取消', d.scope) : ''),
  payload: authorizationPayloadOf,
  local: authorizationRuleLocalProblems,
  paths: authorizationRuleFieldPaths,
  mirror: (d) => ({ ...d, grant: { ...d.grant, scope: d.grant.scope || d.scope, effectiveStartsAt: d.effectiveStartsAt, effectiveEndsAt: d.effectiveEndsAt } }),
  innerScope: { path: 'authorizationRule.authorityGrant.scope', of: (d) => d.grant.scope },
  alias: { 'authorizationRule.authorityGrant.effectiveStartsAt': 'effectiveStartsAt', 'authorizationRule.authorityGrant.effectiveEndsAt': 'effectiveEndsAt' },
  missing: (d) => {
    const root = 'authorizationRule';
    if (d.body === 'grant')
      return {
        ...need(d.grant.action, `${root}.authorityGrant.action`, '选授权办哪件事'),
        ...need(d.grant.legalEntity, `${root}.authorityGrant.legalEntity`, '选哪家公司的单'),
        ...need(d.grant.level, `${root}.authorityGrant.level`, '写明由哪一级办'),
      };
    const rows = d.rows.map((row, i) => ({ row, path: `${root}.cancellationAuthority[${i}]` })).filter(({ row }) => row.party.trim() || row.rule.trim());
    if (!rows.length && !d.pricePolicy.trim()) return { [d.rows.length ? `${root}.cancellationAuthority[0].party` : root]: '写明谁能取消；只给价格政策授权的，在下面选' };
    return Object.assign(repeated(d.rows.map((row) => keyOf(row.party)), (i) => `${root}.cancellationAuthority[${i}]`, '行'), ...rows.map(({ row, path }) => ({ ...need(row.party, `${path}.party`, '选谁能取消'), ...need(row.rule, `${path}.rule`, '写明依据哪条规则') })));
  },
};

export const serviceBook: RuleBook<ServiceRuleDraft> = {
  kind: 'CUSTOMER_SERVICE_RULE',
  slot: (d) => keyOf(d.scope, d.appliesTo, d.appliesToId),
  payload: serviceRulePayloadOf,
  local: serviceRuleLocalProblems,
  paths: (d) => [...serviceRuleFieldPaths(d), 'customerServiceRule'],
  mirror: (d) => ({ ...d, ruleScope: d.ruleScope || d.scope }),
  innerScope: { path: 'customerServiceRule.scope', of: (d) => d.ruleScope },
  missing: (d) => {
    const root = 'customerServiceRule';
    return Object.assign(
      need(d.appliesTo, `${root}.applicability`, '选按产品定还是按合同定'),
      d.appliesTo ? need(d.appliesToId, `${root}.${d.appliesTo}`, d.appliesTo === 'serviceProduct' ? '选哪个产品' : '选哪份合同') : {},
      need(d.responsible, `${root}.responsible`, '写明由谁负责'),
      d.claimDeadlines.length + d.minimumMaterials.length + d.claimCompensations.length ? {} : { [root]: '期限、材料、赔付至少写一样' },
      // 首次索赔可以给某一种索赔单列一行，其余两种期限不分索赔类型。
      repeated(d.claimDeadlines.map((row) => (row.kind ? JSON.stringify([row.kind, deadlineRowNamesClaimKind(row) ? row.claimKind : '']) : '')), (i) => `${root}.claimDeadlines[${i}]`, '种'),
      repeated(d.minimumMaterials.map((row) => keyOf(row.claimKind)), (i) => `${root}.minimumMaterials[${i}]`, '种'),
      repeated(d.claimCompensations.map((row) => JSON.stringify([row.claimKind])), (i) => `${root}.claimCompensations[${i}]`, '条'),
      ...d.claimDeadlines.map((row, i) => ({
        ...need(row.kind, `${root}.claimDeadlines[${i}].kind`, '选哪种期限'),
        ...need(row.startEvent, `${root}.claimDeadlines[${i}].startEvent`, '选从哪件事起算'),
        ...need(row.days, `${root}.claimDeadlines[${i}].days`, '写明几天'),
        ...need(row.calendar, `${root}.claimDeadlines[${i}].calendar`, '选按哪个时区数天'),
      })),
      ...d.minimumMaterials.map((row, i) => ({
        ...need(row.claimKind, `${root}.minimumMaterials[${i}].claimKind`, '选哪种索赔'),
        ...(linesOf(row.materials).length ? {} : { [`${root}.minimumMaterials[${i}]`]: '至少选一样材料' }),
      })),
    );
  },
};

export const packageBook: RuleBook<AcceptanceRulePackageDraft> = {
  kind: 'ACCEPTANCE_RULE_PACKAGE',
  // 接单时不看公司：两份只有公司不同，照样选不出。
  slot: (d) => keyOf(d.scope, d.body.serviceProduct, d.body.contract || '不限'),
  payload: packagePayloadOf,
  local: acceptanceRulePackageLocalProblems,
  paths: acceptanceRulePackageFieldPaths,
  mirror: (d) => ({ ...d, body: { ...d.body, scope: d.body.scope || d.scope, effectiveStartsAt: d.effectiveStartsAt, effectiveEndsAt: d.effectiveEndsAt } }),
  innerScope: { path: 'acceptanceRulePackage.rulePackageBody.scope', of: (d) => d.body.scope },
  alias: { 'acceptanceRulePackage.rulePackageBody.effectiveStartsAt': 'effectiveStartsAt', 'acceptanceRulePackage.rulePackageBody.effectiveEndsAt': 'effectiveEndsAt' },
  missing: (d) => {
    const root = 'acceptanceRulePackage';
    const validity = d.finalRuleValidity;
    return Object.assign(
      need(d.body.serviceProduct, `${root}.rulePackageBody.serviceProduct`, '选哪个产品'),
      need(d.body.legalEntity, `${root}.rulePackageBody.legalEntity`, '选哪家公司接单'),
      ...d.body.rules.map((row, i) => ({
        ...need(row.category, `${root}.rulePackageBody.rules[${i}].category`, '选哪一类'),
        ...need(row.reference, `${root}.rulePackageBody.rules[${i}].reference`, '写明是哪条规则'),
      })),
      d.body.rules.length ? {} : { [`${root}.rulePackageBody`]: '至少写一条接单要满足的规则' },
      repeated(d.body.rules.map((row) => keyOf(row.category, row.reference)), (i) => `${root}.rulePackageBody.rules[${i}]`, '条'),
      repeated(d.asOfPolicies.map((row) => keyOf(row.judgment)), (i) => `${root}.asOfPolicies[${i}]`, '项'),
      repeated(d.intakeQualification.qualifications.map((row) => keyOf(row)), (i) => `${root}.intakeQualification.qualifications[${i}]`, '个'),
      repeated(d.finalRules.map((row) => keyOf(row.outcome)), (i) => `${root}.finalRules[${i}]`, '条'),
      repeated(d.sourceDataAmendment.rules.map((row) => keyOf(row.dataGroup, row.stage, row.intent)), (i) => `${root}.sourceDataAmendment.rules[${i}]`, '项'),
      d.sourceDataAmendment.closed === 'false' && !d.sourceDataAmendment.rules.length ? { [`${root}.sourceDataAmendment`]: '没写到的转人工复核，就至少写一项资料怎么改' } : {},
      ...d.intakeQualification.qualifications.map((row, i) => need(row, `${root}.intakeQualification.qualifications[${i}]`, '写明是什么条件，用不上就去掉')),
      ...d.asOfPolicies.map((row, i) => ({
        ...need(row.judgment, `${root}.asOfPolicies[${i}].judgment`, '选哪项判断'),
        ...need(row.semantics, `${root}.asOfPolicies[${i}].semantics`, '选按哪个时点'),
        ...need(row.policyVersion, `${root}.asOfPolicies[${i}].policyVersion`, '写明时点规则的版本'),
      })),
      sectionDeclared(d, 'acceptanceContent')
        ? {
            ...need(d.acceptanceContent.manualReview, `${root}.acceptanceContent.manualReview`, '选要不要人工复核'),
            ...(d.acceptanceContent.applicableGroups.length ? {} : { [`${root}.acceptanceContent`]: '至少勾一样要查的' }),
          }
        : {},
      sectionDeclared(d, 'intakeQualification') && !d.intakeQualification.sources.length ? { [`${root}.intakeQualification`]: '至少勾一种收件来源' } : {},
      ...d.finalRules.map((row, i) => ({
        ...need(row.outcome, `${root}.finalRules[${i}].outcome`, '选哪种结果'),
        ...need(row.finalKind, `${root}.finalRules[${i}].finalKind`, '写明算哪种完结'),
      })),
      sectionDeclared(d, 'finalRuleValidity')
        ? {
            ...need(validity.anchor, `${root}.finalRuleValidity.anchor`, '选从什么时候起算'),
            ...need(validity.duration, `${root}.finalRuleValidity.duration`, '写明多久'),
            ...(/^P(?=\d|T\d)(\d+D)?(T(\d+H)?(\d+M)?(\d+S)?)?$/.test(validity.duration.trim()) || !validity.duration.trim() ? {} : { [`${root}.finalRuleValidity.duration`]: '天和小时都填整数' }),
            ...(d.finalRules.length ? {} : { [`${root}.finalRuleValidity`]: '设了有效期，就要写明哪种结果算完结' }),
          }
        : {},
      sectionDeclared(d, 'sourceDataAmendment') ? need(d.sourceDataAmendment.closed, `${root}.sourceDataAmendment.closed`, '选没写到的怎么算') : {},
      ...d.sourceDataAmendment.rules.map((row, i) => ({
        ...need(row.dataGroup, `${root}.sourceDataAmendment.rules[${i}].dataGroup`, '写明哪项资料'),
        ...need(row.stage, `${root}.sourceDataAmendment.rules[${i}].stage`, '选到了哪一步'),
        ...need(row.intent, `${root}.sourceDataAmendment.rules[${i}].intent`, '选怎么改'),
        ...need(row.allowance, `${root}.sourceDataAmendment.rules[${i}].allowance`, '选让不让'),
      })),
    );
  },
};
