import { chargeSummary } from './agreement-terms';
import { serviceNames, attachmentLabels } from './agreement-management';
// 发布前给人读的「正文要点」（票 party-commercial-uiux/19）。
//
// 「将要发布」卡（publication-summary.ts）只复述版本信息；正文各册形状不同，格子又多，发布不能撤回，人在按下去之前最该
// 再读一遍的恰恰是正文里写了什么。这里从表单此刻组出的那份载荷里，按册取出几条白话要点：谁、对什么、怎么约定。它只是
// 复述，不判任何门、不替服务端校验；表单格子、预览逐格问题与内容摘要都照旧。
//
// 编码一律换成词表里的中文，词表里没有的原样显示（服务端新增一格时宁可露出原词，也不归进已有的说法）。引用别的对象的写
// 「名称（标识）」：批准的人认名称，标识留着去对册。
// 纯函数，node:test 直接跑。

import { purchasePlanPinText } from './purchase-plan-pin';
import { formatInstant } from '../moment';
import { currencyLabel } from '../refdata-names';
import {
  authorityLevelLabels,
  authorizedActionLabels,
  cancellationPartyLabels,
  commercialDirectionLabels,
  controlFailureDispositionLabels,
  controlKindLabels,
  controlRequirementLabels,
  creditRatioBaseLabels,
  jointPassConditionLabels,
  labelOf,
  planBindingConversionLabels,
  serviceFormLabels,
  settlementMethodLabels,
  taxDispositionLabels,
} from './presentation';
import { claimCompensationText } from './claim-compensation-terms';
import { supplierLiabilityLines } from './supplier-liability-terms';
import { claimDeadlineText, inClaimOrder, minimumMaterialsText } from './claim-deadline-terms';
import { sellPriceArrangementText } from './customer-contract-form';
import { ruleCategoryLabels } from './acceptance-rule-package-form';
import type {
  AcceptanceRulePackageBodyPayload,
  AuthorizationRuleBodyPayload,
  CommercialPublicationPayload,
  CreditPolicyBodyPayload,
  CustomerContractBodyPayload,
  CustomerServiceRuleBodyPayload,
  DeliveryConditionPayload,
  PreAcceptanceFinancialControlPolicyBodyPayload,
  PricePolicyBodyPayload,
  SettlementPolicyBodyPayload,
} from './publication-draft-api';
import type { PublicationFact } from './publication-summary';
import { emptyNameDirectory, nameWithId, partyWithId, type NameDirectory } from './ref-links';

const none = '无';

function listOrNone(items: readonly string[] | undefined): string {
  return items && items.length > 0 ? items.join('、') : none;
}

function range(startsAt: string, endsAt: string | undefined, timeZone: string): string {
  return `${formatInstant(startsAt, { timeZone })} → ${endsAt ? formatInstant(endsAt, { timeZone }) : '持续有效'}`;
}

// 一版只带取消目录或授予之一：带了授予就复述授予，不再写一行「取消授权：未声明」把人引去补目录。
function authorizationRuleBodyFacts(body: AuthorizationRuleBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  const grant = body?.authorityGrant;
  if (grant) {
    return [
      { label: '授予动作', value: labelOf(authorizedActionLabels, grant.action) },
      { label: '授给', value: `${partyWithId(names, grant.legalEntity)} 名下的 ${labelOf(authorityLevelLabels, grant.level)}` },
      { label: '授予范围', value: nameWithId(names.scopes, grant.scope) },
      { label: '授予区间', value: range(grant.effectiveStartsAt, grant.effectiveEndsAt, timeZone) },
    ];
  }
  const rows = body?.cancellationAuthority;
  return [
    {
      label: '取消授权',
      value: rows ? rows.map((row) => `${labelOf(cancellationPartyLabels, row.party)}：${row.rule}`).join('；') : '未声明',
    },
  ];
}

function deliveryConditionFacts(dc: DeliveryConditionPayload | undefined, layer: string, names: NameDirectory): PublicationFact[] {
  const named = (reference: string) => names.references.get(reference) ?? reference;
  if (!dc) return [{ label: layer, value: '没有写' }];
  const facts: PublicationFact[] = [
    { label: `${layer}：交付方式`, value: listOrNone(dc.methods.map(named)) },
    { label: `${layer}：谁可以收件`, value: named(dc.recipientScopeRule) },
    { label: `${layer}：交付证明`, value: named(dc.proofOfDeliveryRule) },
  ];
  if (dc.tightens)
    facts.push({
      label: `${layer}：比哪一版产品更严`,
      value: `${nameWithId(names.serviceProducts, dc.tightens.objectId)} ${dc.tightens.version}`,
    });
  return facts;
}

/** 规则包不绑合同时那一格的说法：它是本产品默认，不是缺了一格。 */
const productDefaultLabel = '不绑（本产品默认）';

function contractFacts(body: CustomerContractBodyPayload | undefined, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '合同正文', value: '未填' }];
  const { contractContent, preAcceptanceControl } = body;
  const bindings = (contractContent.bindings ?? []).map((binding) =>
    binding.policy
      ? `费用范围 ${binding.chargeScope}：按控制策略 ${binding.policy} 做`
      : `费用范围 ${binding.chargeScope}：不做（${binding.inapplicabilityBasis ?? '没写为什么'}）`,
  );
  const facts: PublicationFact[] = [
    { label: '客户账户', value: contractContent.customerAccount },
    { label: '接单规则包', value: contractContent.rulePackage ?? '没有指定，按服务产品选' },
  ];
  if (preAcceptanceControl) {
    const basis = preAcceptanceControl.notApplicableBasis ? `（${preAcceptanceControl.notApplicableBasis}）` : '';
    facts.push({
      label: '接单前的财务控制',
      value: `${labelOf(controlRequirementLabels, preAcceptanceControl.requirement)}${basis}`,
    });
  }
  // 整份合同不用做时没有约定表可言，不写一句「没有约定」让人以为漏了。
  if (preAcceptanceControl?.requirement !== 'NOT_APPLICABLE' || bindings.length > 0) {
    facts.push({ label: '按哪份控制策略做', value: bindings.length > 0 ? bindings.join('；') : '没有约定，按适用范围找控制策略' });
  }
  facts.push({ label: '向客户收费按什么价', value: sellPriceArrangementText(body.sellPriceArrangement) });
  return [...facts, ...deliveryConditionFacts(body.deliveryConditions, '合同单独约定的交付条件', names)];
}

export function agreementFacts(
  payload: CommercialPublicationPayload,
  timeZone: string,
  names: NameDirectory,
  presentation: 'preview' | 'panel' = 'preview',
): PublicationFact[] {
  const body = payload.supplierAgreement;
  if (!body) return [{ label: '协议内容', value: '未填' }];
  // 表单上范围与有效期只填一次，版本那几行已经说过；受控批文分开写、两处不一样时才另列，算成本与委托运输认的是这两行。
  const ownScope = body.scope !== payload.scope;
  const ownPeriod = body.effectiveStartsAt !== payload.effectiveStartsAt || body.effectiveEndsAt !== payload.effectiveEndsAt;
  return [
    ...(body.profile
      ? [
          ...(presentation === 'panel'
            ? []
            : [
                { label: '协议名称', value: body.profile.name },
                { label: '外部合同号', value: body.profile.contractNumber || '未填写' },
              ]),
          { label: '采购服务', value: serviceNames(body.profile.services) },
          {
            label: '到期提醒',
            value: body.effectiveEndsAt ? (body.profile.reminderDays ? '提前 ' + body.profile.reminderDays + ' 天' : '已关闭') : '长期有效',
          },
          ...(presentation === 'panel' ? [] : (body.profile.documents ?? [])).map((d, i) => ({
            label: attachmentLabels[d.kind] + ' ' + (i + 1),
            value: [d.fileName, d.libraryIndex, d.sha256].join(' · '),
          })),
        ]
      : []),
    { label: '供应商', value: partyWithId(names, body.supplier) },
    { label: '签约主体', value: partyWithId(names, body.legalEntity) },
    // 批准与发布前要看清是随价卡调价还是锁定某一版：锁定的那一版收尾后，这份协议之下的采购评价就选不到卡。
    {
      label: '采购价格表',
      value: [body.purchasePlan, ...(body.additionalPurchasePlans ?? [])].map((plan) => purchasePlanPinText(plan)).join('、'),
    },
    ...(ownScope ? [{ label: '算成本用的适用范围', value: nameWithId(names.scopes, body.scope) }] : []),
    ...(ownPeriod ? [{ label: '委托运输时认的有效期', value: range(body.effectiveStartsAt, body.effectiveEndsAt, timeZone) }] : []),
    { label: '计费条件', value: chargeSummary(body) },
    { label: '责任与索赔条款', value: supplierLiabilityLines(body.liability, names.references).join('。') || '未约定' },
  ];
}

function rulePackageFacts(body: AcceptanceRulePackageBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '规则包正文', value: '未填' }];
  const main = body.rulePackageBody;
  const rules = main.rules ?? [];
  const byCategory = new Map<string, number>();
  for (const rule of rules) byCategory.set(rule.category, (byCategory.get(rule.category) ?? 0) + 1);
  const sections: [string, boolean][] = [
    ['接受判断时点策略', (body.asOfPolicies ?? []).length > 0],
    ['接受内容', body.acceptanceContent !== undefined],
    ['收寄来源与资质', body.intakeQualification !== undefined],
    ['终局规则', (body.finalRules ?? []).length > 0],
    ['面单有效期', body.finalRuleValidity !== undefined],
    ['资料修订允许', body.sourceDataAmendment !== undefined],
  ];
  return [
    { label: '服务产品', value: nameWithId(names.serviceProducts, main.serviceProduct) },
    { label: '客户合同', value: main.contract ?? productDefaultLabel },
    { label: '公司主体', value: partyWithId(names, main.legalEntity) },
    { label: '规则适用范围', value: nameWithId(names.scopes, main.scope) },
    { label: '规则适用区间', value: range(main.effectiveStartsAt, main.effectiveEndsAt, timeZone) },
    {
      label: '规则引用',
      value:
        rules.length === 0
          ? '没有引用任何规则'
          : `共 ${rules.length} 条：${[...byCategory].map(([category, count]) => `${labelOf(ruleCategoryLabels, category)} ${count} 条`).join('、')}`,
    },
    { label: '已声明的内容', value: listOrNone(sections.filter(([, declared]) => declared).map(([name]) => name)) },
    {
      label: '未声明的内容',
      value: `${listOrNone(sections.filter(([, declared]) => !declared).map(([name]) => name))}（整节留空即未声明，不是「无」）`,
    },
  ];
}

function controlPolicyFacts(body: PreAcceptanceFinancialControlPolicyBodyPayload | undefined, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '策略正文', value: '未填' }];
  return [
    { label: '共同通过条件', value: labelOf(jointPassConditionLabels, body.jointPassCondition) },
    ...body.controls.map((item, index) => ({
      label: `控制项 ${index + 1}`,
      value:
        `${item.order === undefined ? '' : `第 ${item.order} 位：`}${labelOf(controlKindLabels, item.control)} × 费用范围 ${item.chargeScope}` +
        `；不通过则${labelOf(controlFailureDispositionLabels, item.onFailure)}；责任 ${partyWithId(names, item.responsibility)}`,
    })),
  ];
}

function priceFacts(body: PricePolicyBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '价格政策正文', value: '未填' }];
  const facts: PublicationFact[] = [
    { label: '政策方向', value: labelOf(commercialDirectionLabels, body.direction) },
    { label: '价格方案', value: `${body.pricingPlan}（方案方向 ${labelOf(commercialDirectionLabels, body.planDirection)}）` },
    { label: '方案转换', value: labelOf(planBindingConversionLabels, body.conversion) },
    {
      label: '定价方案绑定',
      value: '这是留痕，不决定选卡。包裹的销售价按客户合同的销售价格来源选卡。',
    },
    { label: '政策适用范围', value: nameWithId(names.scopes, body.scope) },
    { label: '政策有效区间', value: range(body.effectiveStartsAt, body.effectiveEndsAt, timeZone) },
  ];
  if (body.caliber) {
    const tax = labelOf(taxDispositionLabels, body.caliber.taxDisposition);
    facts.push({ label: '价格口径', value: body.caliber.taxClassification ? `${tax}（${body.caliber.taxClassification}）` : tax });
    if (body.caliber.fx) {
      facts.push({
        label: '外币口径',
        value:
          `报价类型 ${body.caliber.fx.quoteType}；取值时点 ${names.references.get(body.caliber.fx.asOfSemantics) ?? body.caliber.fx.asOfSemantics}；` +
          `时点策略版本 ${body.caliber.fx.asOfPolicyVersion}`,
      });
    }
  } else {
    facts.push({ label: '价格口径', value: '未声明' });
  }
  return facts;
}

function settlementFacts(body: SettlementPolicyBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '结算政策正文', value: '未填' }];
  return [
    { label: '结算方式', value: labelOf(settlementMethodLabels, body.method) },
    { label: '公司主体', value: partyWithId(names, body.legalEntity) },
    { label: '相对方', value: partyWithId(names, body.counterparty) },
    { label: '客户合同', value: `${body.contract.objectId} ${body.contract.version}` },
    { label: '费用范围', value: body.chargeScope },
    { label: '币种', value: currencyLabel(body.currency) },
    { label: '政策有效区间', value: range(body.effectiveStartsAt, body.effectiveEndsAt, timeZone) },
  ];
}

function creditLimit(body: CreditPolicyBodyPayload): string {
  if (body.limitMinor !== undefined) return `${body.limitMinor}（最小货币单位）`;
  if (body.limitRatioBasisPoints !== undefined) {
    const percent = body.limitRatioBasisPoints / 100;
    return `${percent}%（基数：${body.ratioBase ? labelOf(creditRatioBaseLabels, body.ratioBase) : '未填'}）`;
  }
  return '未填';
}

function creditFacts(body: CreditPolicyBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '信用政策正文', value: '未填' }];
  return [
    { label: '公司主体', value: partyWithId(names, body.legalEntity) },
    { label: '授权层级', value: labelOf(authorityLevelLabels, body.authorityLevel) },
    { label: '费用类型', value: body.chargeType },
    { label: '额度', value: creditLimit(body) },
    { label: '政策有效区间', value: range(body.effectiveStartsAt, body.effectiveEndsAt, timeZone) },
  ];
}

function serviceRuleFacts(body: CustomerServiceRuleBodyPayload | undefined, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '规则正文', value: '未填' }];
  const target = body.serviceProduct
    ? `服务产品 ${nameWithId(names.serviceProducts, body.serviceProduct)}`
    : body.customerContract
      ? `客户合同 ${body.customerContract}`
      : '未填';
  return [
    { label: '适用对象', value: target },
    { label: '责任方', value: partyWithId(names, body.responsible) },
    { label: '规则适用范围', value: nameWithId(names.scopes, body.scope) },
    {
      label: '索赔期限',
      value:
        body.claimDeadlines.length === 0
          ? none
          : inClaimOrder(body.claimDeadlines)
              .map((row) => claimDeadlineText(row, names.references))
              .join('；'),
    },
    {
      label: '最低材料',
      value:
        body.minimumMaterials.length === 0 ? none : body.minimumMaterials.map((row) => minimumMaterialsText(row, names.references)).join('；'),
    },
    { label: '赔付规则', value: body.claimCompensations?.map((row) => claimCompensationText(row, names.references)).join('。') || none },
  ];
}

/** 按册取这一份载荷的正文要点；没有可复述的返回空数组。`names` 是按标识查名称的目录，查不到照显标识或引用串。 */
export function publicationBodySummary(
  payload: CommercialPublicationPayload,
  timeZone: string,
  names: NameDirectory = emptyNameDirectory,
): PublicationFact[] {
  switch (payload.kind) {
    case 'SERVICE_PRODUCT':
      return [
        { label: '名称', value: payload.serviceProduct?.name || '没有写，发布以后再登' },
        { label: '服务形态', value: payload.serviceProduct?.form ? labelOf(serviceFormLabels, payload.serviceProduct.form) : '没有写，发布以后再登' },
        ...deliveryConditionFacts(payload.serviceProduct?.deliveryConditions, '交付条件', names),
      ];
    case 'CUSTOMER_CONTRACT':
      return contractFacts(payload.customerContract, names);
    case 'SUPPLIER_AGREEMENT':
      return agreementFacts(payload, timeZone, names);
    case 'ACCEPTANCE_RULE_PACKAGE':
      return rulePackageFacts(payload.acceptanceRulePackage, timeZone, names);
    case 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY':
      return controlPolicyFacts(payload.preAcceptanceFinancialControlPolicy, names);
    case 'PRICE_RULE':
      return priceFacts(payload.pricePolicy, timeZone, names);
    case 'SETTLEMENT_POLICY':
      return settlementFacts(payload.settlementPolicy, timeZone, names);
    case 'CREDIT_POLICY':
      return creditFacts(payload.creditPolicy, timeZone, names);
    case 'AUTHORIZATION_RULE':
      return [
        { label: '价格政策', value: payload.references?.PRICE_RULE ?? '不指名' },
        ...authorizationRuleBodyFacts(payload.authorizationRule, timeZone, names),
      ];
    case 'CUSTOMER_SERVICE_RULE':
      return serviceRuleFacts(payload.customerServiceRule, names);
  }
}
