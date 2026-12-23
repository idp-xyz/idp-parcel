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
  finalOutcomeLabels,
  intakeSourceLabels,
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
import { contractProductsText, sellPriceArrangementText } from './customer-contract-form';
import {
  amendmentAllowanceLabels,
  amendmentIntentLabels,
  amendmentStageLabels,
  checkGroupLabels,
  durationText,
  judgmentTypeLabels,
  manualReviewLabels,
  ruleCategoryLabels,
  validityAnchorLabels,
} from './acceptance-rule-package-form';
import { creditLimitText, creditRatioText } from './credit-amount';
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

/** 正文里也记着范围与起止的册：和外面几行一样就不再说一遍，不一样才单列。 */
interface Shell {
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
}
function ownRange(shell: Shell, body: Partial<Shell>, timeZone: string, names: NameDirectory): PublicationFact[] {
  const same = (a?: string, b?: string) => (a ? Date.parse(a) : 0) === (b ? Date.parse(b) : 0);
  return [
    ...(body.scope !== undefined && body.scope !== shell.scope ? [{ label: '正文写的范围', value: nameWithId(names.scopes, body.scope) }] : []),
    ...(body.effectiveStartsAt && !(same(body.effectiveStartsAt, shell.effectiveStartsAt) && same(body.effectiveEndsAt, shell.effectiveEndsAt))
      ? [{ label: '正文写的有效期', value: range(body.effectiveStartsAt, body.effectiveEndsAt, timeZone) }]
      : []),
  ];
}

function range(startsAt: string, endsAt: string | undefined, timeZone: string): string {
  return `${formatInstant(startsAt, { timeZone })} → ${endsAt ? formatInstant(endsAt, { timeZone }) : '持续有效'}`;
}

// 一版只带取消目录或授予之一：带了授予就复述授予，不再写一行「谁能取消：没有写」把人引去补目录。
function authorizationRuleBodyFacts(shell: Shell, body: AuthorizationRuleBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  const grant = body?.authorityGrant;
  if (grant) {
    return [
      { label: '授权办哪件事', value: labelOf(authorizedActionLabels, grant.action) },
      { label: '由哪一级办', value: labelOf(authorityLevelLabels, grant.level) },
      { label: '哪家公司的单', value: partyWithId(names, grant.legalEntity) },
      ...ownRange(shell, grant, timeZone, names),
    ];
  }
  const rows = body?.cancellationAuthority;
  return [
    {
      label: '谁能取消',
      value: rows ? rows.map((row) => `${labelOf(cancellationPartyLabels, row.party)}：${row.rule}`).join('；') : '没有写',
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
const productDefaultLabel = '不限，这个产品没有专门规则包的合同都用它';

function contractFacts(body: CustomerContractBodyPayload | undefined, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '合同正文', value: '未填' }];
  const { contractContent, preAcceptanceControl } = body;
  const bindings = (contractContent.bindings ?? []).map((binding) =>
    binding.policy
      ? `费用范围 ${binding.chargeScope}：按控制策略 ${binding.policy} 做`
      : `费用范围 ${binding.chargeScope}：不做（${binding.inapplicabilityBasis ?? '没写为什么'}）`,
  );
  const facts: PublicationFact[] = [
    { label: '客户账户', value: names.accounts ? nameWithId(names.accounts, contractContent.customerAccount) : contractContent.customerAccount },
    { label: '可用产品', value: contractProductsText(contractContent.serviceProducts, (id) => nameWithId(names.serviceProducts, id)) },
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

function rulePackageFacts(shell: Shell, body: AcceptanceRulePackageBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '规则包正文', value: '未填' }];
  const { rulePackageBody: main, acceptanceContent: content, intakeQualification: intake, finalRuleValidity: validity, sourceDataAmendment: amendment } = body;
  const named = (reference: string) => names.references.get(reference) ?? reference;
  const rules = (main.rules ?? []).map((rule) => `${labelOf(ruleCategoryLabels, rule.category)}：${named(rule.reference)}`);
  const asOf = (body.asOfPolicies ?? []).map((row) => `${labelOf(judgmentTypeLabels, row.judgment)}按「${named(row.semantics)}」（${row.policyVersion}）`);
  const finals = (body.finalRules ?? []).map((row) => `${labelOf(finalOutcomeLabels, row.outcome)}算${row.finalKind}`);
  const sections: [string, string | null][] = [
    ['接单时查', content ? `${listOrNone((content.applicableGroups ?? []).map((group) => labelOf(checkGroupLabels, group)))}；${labelOf(manualReviewLabels, content.manualReview)}` : null],
    ['各项判断按哪个时点算', asOf.length ? asOf.join('；') : null],
    ['收件条件', intake ? `${listOrNone((intake.sources ?? []).map((source) => labelOf(intakeSourceLabels, source)))}；${intake.qualifications?.length ? `必须满足 ${intake.qualifications.join('、')}` : '没有别的条件'}` : null],
    ['什么结果算完结', finals.length ? finals.join('；') : null],
    ['面单多久失效', validity ? `${labelOf(validityAnchorLabels, validity.anchor)}起 ${durationText(validity.duration)}` : null],
    [
      '接单后改资料',
      amendment
        ? [
            ...(amendment.rules ?? []).map(
              (row) => `${row.dataGroup}（${labelOf(amendmentStageLabels, row.stage)}）${labelOf(amendmentIntentLabels, row.intent)}：${labelOf(amendmentAllowanceLabels, row.allowance)}`,
            ),
            amendment.closed ? '没写到的一律不让改' : '没写到的转人工复核',
          ].join('；')
        : null,
    ],
  ];
  return [
    { label: '哪个产品', value: nameWithId(names.serviceProducts, main.serviceProduct) },
    { label: '只给哪份合同用', value: main.contract ?? productDefaultLabel },
    { label: '哪家公司接单', value: partyWithId(names, main.legalEntity) },
    ...ownRange(shell, main, timeZone, names),
    { label: '要满足的规则', value: rules.length ? rules.join('；') : '一条也没有' },
    ...sections.flatMap(([label, value]) => (value === null ? [] : [{ label, value }])),
    ...(sections.some(([, value]) => value === null) ? [{ label: '没写的几段', value: sections.flatMap(([label, value]) => (value === null ? [label] : [])).join('、') }] : []),
  ];
}

function controlPolicyFacts(body: PreAcceptanceFinancialControlPolicyBodyPayload | undefined, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '策略正文', value: '未填' }];
  return [
    { label: '怎样算通过', value: labelOf(jointPassConditionLabels, body.jointPassCondition) },
    ...[...body.controls].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((item, index) => ({
      label: `第 ${index + 1} 项`,
      value:
        `${item.chargeScope} 做${labelOf(controlKindLabels, item.control)}` +
        `；不通过就${labelOf(controlFailureDispositionLabels, item.onFailure)}，${partyWithId(names, item.responsibility)}负责`,
    })),
  ];
}

function priceFacts(shell: Shell, body: PricePolicyBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '价格政策正文', value: '未填' }];
  const facts: PublicationFact[] = [
    { label: '定的是哪种价', value: labelOf(commercialDirectionLabels, body.direction) },
    { label: '用哪份价格表', value: `${body.pricingPlan}（${labelOf(commercialDirectionLabels, body.planDirection)}）` },
    ...(body.planDirection === body.direction && body.conversion === 'NONE' ? [] : [{ label: '怎么换算', value: labelOf(planBindingConversionLabels, body.conversion) }]),
    { label: '算价时怎么用', value: '只留作依据。包裹卖多少，按客户合同上写的价格来源取价格表。' },
    ...ownRange(shell, body, timeZone, names),
  ];
  if (body.caliber) {
    const tax = labelOf(taxDispositionLabels, body.caliber.taxDisposition);
    facts.push({ label: '含不含税', value: body.caliber.taxClassification ? `${tax}（${body.caliber.taxClassification}）` : tax });
    if (body.caliber.fx) {
      facts.push({
        label: '外币怎么折',
        value: `用牌价 ${body.caliber.fx.quoteType}，按「${names.references.get(body.caliber.fx.asOfSemantics) ?? body.caliber.fx.asOfSemantics}」的时点取（规则版本 ${body.caliber.fx.asOfPolicyVersion}）`,
      });
    }
  } else {
    facts.push({ label: '含不含税', value: '没有写' });
  }
  return facts;
}

function settlementFacts(shell: Shell, body: SettlementPolicyBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '结算政策正文', value: '未填' }];
  return [
    { label: '结算方式', value: labelOf(settlementMethodLabels, body.method) },
    { label: '公司主体', value: partyWithId(names, body.legalEntity) },
    { label: '相对方', value: partyWithId(names, body.counterparty) },
    { label: '客户合同', value: `${body.contract.objectId} ${body.contract.version}` },
    { label: '费用范围', value: body.chargeScope },
    { label: '币种', value: currencyLabel(body.currency) },
    ...ownRange(shell, { effectiveStartsAt: body.effectiveStartsAt, effectiveEndsAt: body.effectiveEndsAt }, timeZone, names),
  ];
}

function creditLimit(body: CreditPolicyBodyPayload): string {
  if (body.limitMinor !== undefined) return creditLimitText(body.limitMinor);
  if (body.limitRatioBasisPoints !== undefined) return creditRatioText(body.limitRatioBasisPoints, body.ratioBase);
  return '未填';
}

function creditFacts(shell: Shell, body: CreditPolicyBodyPayload | undefined, timeZone: string, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '信用政策正文', value: '未填' }];
  return [
    { label: '公司主体', value: partyWithId(names, body.legalEntity) },
    { label: '额度等级', value: labelOf(authorityLevelLabels, body.authorityLevel) },
    { label: '管哪类费用', value: body.chargeType },
    { label: '额度', value: creditLimit(body) },
    ...ownRange(shell, { effectiveStartsAt: body.effectiveStartsAt, effectiveEndsAt: body.effectiveEndsAt }, timeZone, names),
  ];
}

function serviceRuleFacts(shell: Shell, body: CustomerServiceRuleBodyPayload | undefined, names: NameDirectory): PublicationFact[] {
  if (!body) return [{ label: '规则正文', value: '未填' }];
  const target = body.serviceProduct
    ? `服务产品 ${nameWithId(names.serviceProducts, body.serviceProduct)}`
    : body.customerContract
      ? `客户合同 ${body.customerContract}`
      : '未填';
  const empty = body.customerContract ? '沿用产品上的规定' : '没有写';
  return [
    { label: '给谁定', value: target },
    { label: '由谁负责', value: partyWithId(names, body.responsible) },
    ...ownRange(shell, { scope: body.scope }, '', names),
    {
      label: '几天内要提',
      value:
        body.claimDeadlines.length === 0
          ? empty
          : inClaimOrder(body.claimDeadlines)
              .map((row) => claimDeadlineText(row, names.references))
              .join('；'),
    },
    {
      label: '至少要交什么',
      value:
        body.minimumMaterials.length === 0 ? empty : body.minimumMaterials.map((row) => minimumMaterialsText(row, names.references)).join('；'),
    },
    { label: '赔多少', value: body.claimCompensations?.map((row) => claimCompensationText(row, names.references)).join('。') || empty },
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
      return rulePackageFacts(payload, payload.acceptanceRulePackage, timeZone, names);
    case 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY':
      return controlPolicyFacts(payload.preAcceptanceFinancialControlPolicy, names);
    case 'PRICE_RULE':
      return priceFacts(payload, payload.pricePolicy, timeZone, names);
    case 'SETTLEMENT_POLICY':
      return settlementFacts(payload, payload.settlementPolicy, timeZone, names);
    case 'CREDIT_POLICY':
      return creditFacts(payload, payload.creditPolicy, timeZone, names);
    case 'AUTHORIZATION_RULE':
      return [
        ...authorizationRuleBodyFacts(payload, payload.authorizationRule, timeZone, names),
        ...(payload.references?.PRICE_RULE ? [{ label: '给哪条价格政策授权', value: payload.references.PRICE_RULE }] : []),
      ];
    case 'CUSTOMER_SERVICE_RULE':
      return serviceRuleFacts(payload, payload.customerServiceRule, names);
  }
}
