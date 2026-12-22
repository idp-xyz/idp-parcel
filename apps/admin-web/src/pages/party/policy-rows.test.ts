import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { CommercialPolicyListResponseBody, SettlementPolicyRecord } from './api';
import { cancellationCell, kindColumns, policyColumns, policyKindHasVersionStatus, policyListConditions, pricePolicyCaliberCell, rowsOf } from './policy-rows';
import { emptyRefdataNames, setCurrentRefdataNames } from '../refdata-names';
import { emptyNameDirectory } from './ref-links';
import {
  commercialPolicyKinds,
  policyKindLabels,
  policyKindSources,
  registrationSnapshotHints,
} from './presentation';

const firstPage = { size: 200, next: null, total: null };

// 输入取后端 query_commercial_catalogue_test.go 里
// TestPoliciesEndpointTranscribesCreditLimitAsExactlyOneKey 钉住的两行：零金额（开放结束）与比例
// （带结束）。额度两键恰一在场是后端契约，零额度是合法声明——前端不得把 0 显示成缺席。
const creditPolicies: CommercialPolicyListResponseBody = {
  outcome: 'COMMERCIAL_POLICIES_LISTED',
  page: firstPage,
  kind: 'CREDIT_POLICY',
  policies: [
    {
      objectId: 'credit-zero',
      version: 'v1',
      legalEntity: 'legal-1',
      authorityLevel: 'level-commercial',
      chargeType: 'charge-freight',
      limitMinor: 0,
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      registeredAt: '2026-01-01T00:00:00Z',
    },
    {
      objectId: 'credit-ratio',
      version: 'v1',
      legalEntity: 'legal-1',
      authorityLevel: 'level-commercial',
      chargeType: 'charge-freight',
      limitRatioBasisPoints: 1500,
      ratioBase: 'POSTED_BALANCE',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      effectiveEndsAt: '2026-01-01T01:00:00Z',
      registeredAt: '2026-01-01T00:00:00Z',
    },
  ],
};

test('信用政策是第七本册：chip 词表与列集都有它', () => {
  ok(commercialPolicyKinds.includes('CREDIT_POLICY'));
  equal(policyKindLabels.CREDIT_POLICY, '信用政策');
  deepEqual(
    kindColumns.CREDIT_POLICY.map((column) => column.header),
    ['政策', '状态', '公司主体', '授权层级', '费用类型', '额度', '有效期', '登记时间'],
  );
});

// 票 admin-write-faces/03：册与发布类别码是两条分类轴，照册名抄类别码进发布快照会被拒。party-commercial-uiux/01
// 起，册说明只讲业务、不上类别码；对照只写在 JSON 发布签的提示里（下一条用例钉）。这里钉三件：每本册都有说明；
// 说明里没有类别码；没有自己版本的两本说清了随谁发布，否则「版本」列会被读成这一册自己的版本。
test('每本册都有一句业务说明，不出现发布类别码，随所属版本发布的两本说清随谁发布', () => {
  for (const kind of commercialPolicyKinds) {
    ok(policyKindSources[kind].trim().length > 0, `${kind} 缺册说明`);
    ok(!/[A-Z][A-Z_]{4,}/.test(policyKindSources[kind]), `${kind} 的册说明里有类别码`);
  }
  ok(policyKindSources.PRE_ACCEPTANCE_CONTROL.includes('随合同一起发布'));
  ok(policyKindSources.AS_OF_POLICY.includes('随接单规则包一起发布'));
});

test('发布签的提示句列出十个类别码，并说明它们与册名不是一一对应', () => {
  const hint = registrationSnapshotHints.publication;
  for (const word of [
    'SERVICE_PRODUCT',
    'CUSTOMER_CONTRACT',
    'SUPPLIER_AGREEMENT',
    'ACCEPTANCE_RULE_PACKAGE',
    'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
    'PRICE_RULE',
    'SETTLEMENT_POLICY',
    'CREDIT_POLICY',
    'AUTHORIZATION_RULE',
    'CUSTOMER_SERVICE_RULE',
  ]) {
    ok(hint.includes(word), `提示句缺对象类别 ${word}`);
  }
  ok(hint.includes('不是一一对应'));
  // 此前的理由（翻译属渠道接入契约、随 PAR-INT-01 提供）已被 ADR-0101 收窄为只适用客户渠道，
  // 操作者面不得再这样说。
  ok(!hint.includes('PAR-INT-01'));
});

// 票 admin-write-faces/06（ADR-0115）：接受前财务控制策略版本从此有册可看。钉三件：chip 词表与列集都有它；
// 「谁喂它」那一句把两本近名的册互相点名（策略册 ← PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY 版本，声明册 ←
// 挂 CUSTOMER_CONTRACT 版本的声明），且票 03 那句「今天没有册可看」从提示句与声明册那一句里都退场了。
test('接受前财务控制策略册：chip 词表、列集与「谁喂它」都有它，「没有册可看」退场', () => {
  ok(commercialPolicyKinds.includes('PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY'));
  equal(policyKindLabels.PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY, '接受前财务控制策略');
  deepEqual(
    kindColumns.PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY.map((column) => column.header),
    [
      '策略',
      '适用范围',
      '状态',
      '正文',
      '共同通过条件',
      '控制项',
      '有效期',
      '发布时间',
    ],
  );
  ok(policyKindSources.PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY.includes('接受前财务控制」册'));
  ok(policyKindSources.PRE_ACCEPTANCE_CONTROL.includes('接受前财务控制策略」册'));
  ok(!policyKindSources.PRE_ACCEPTANCE_CONTROL.includes('没有册可看'));
  ok(!registrationSnapshotHints.publication.includes('没有册可看'));
  ok(registrationSnapshotHints.publication.includes('接受前财务控制策略册'));
});

// 输入照后端 query_commercial_catalogue_test.go 里
// TestPoliciesEndpointTranscribesControlPolicyContentOnlyWhenRegistered 钉住的两行：只有壳、带两项组合正文。
const controlPolicies: CommercialPolicyListResponseBody = {
  outcome: 'COMMERCIAL_POLICIES_LISTED',
  page: firstPage,
  kind: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
  policies: [
    {
      objectId: 'fcp-bare',
      version: 'v1',
      scope: 'scope-1',
      status: 'EFFECTIVE',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      publishedAt: '2026-01-01T00:00:00Z',
      contentRegistered: false,
    },
    {
      objectId: 'fcp-full',
      version: 'v2',
      scope: 'scope-1',
      status: 'EFFECTIVE',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      effectiveEndsAt: '2026-01-01T01:00:00Z',
      publishedAt: '2026-01-01T00:00:00Z',
      contentRegistered: true,
      content: {
        jointPassCondition: 'ALL_CONTROLS_PASS',
        registeredAt: '2026-01-01T00:01:00Z',
        controls: [
          { control: 'PREPAID_FREEZE', chargeScope: 'charge-scope-a', order: 1, onFailure: 'REJECT', responsibility: 'customer-1' },
          { control: 'CREDIT_CHECK', chargeScope: 'charge-scope-a', order: 2, onFailure: 'AUTHORIZED_DISPOSITION', responsibility: 'operator-legal-1' },
        ],
      },
    },
  ],
};

test('只有壳的策略版本照列为「未登记」，不从目录上消失', () => {
  const [bare] = rowsOf(controlPolicies);

  equal(bare.key, 'control-policy:fcp-bare@v1');
  equal(bare.values.identity, 'fcp-bare@v1');
  equal(bare.values.status, '已生效');
  equal(bare.values.contentRegistered, '未登记');
  equal(bare.values.jointPassCondition, '—');
  equal(bare.values.controls, '未登记正文');
  equal(bare.values.effective, '2026-01-01 起，长期有效');
});

test('登了正文的策略按判断顺序逐项列出控制项，共同通过条件配中文', () => {
  const [, full] = rowsOf(controlPolicies);

  equal(full.values.contentRegistered, '已登记(2026-01-01 00:01:00 UTC)');
  equal(full.values.jointPassCondition, '全部控制通过');
  equal(
    full.values.controls,
    '1. 预付冻结（费用范围 charge-scope-a），不通过就拒绝，customer-1负责；2. 信用校验（费用范围 charge-scope-a），不通过就进入授权处置，operator-legal-1负责',
  );
  equal(full.values.effective, '2026-01-01 至 2026-01-01 01:00:00 前');
});

test('布尔说已登记而正文节缺了是响应不合契约，如实点名而不是显示成空', () => {
  const [odd] = rowsOf({
    ...controlPolicies,
    policies: [{ ...controlPolicies.policies[0], objectId: 'fcp-odd', contentRegistered: true }],
  } as CommercialPolicyListResponseBody);

  equal(odd.values.contentRegistered, '数据异常：缺正文');
  equal(odd.values.controls, '数据异常：缺正文');
});

// 票 admin-write-faces/21（后端第八册 0023，ADR-0104）：客户服务规则版本从此有册可看。钉三件：chip 词表与列集
// 都有它；「谁喂它」那一句点名了发布口对象类别 CUSTOMER_SERVICE_RULE 与正文通道；发布签的提示句把第十类对象
// 类别词与它落在哪一册都说出来。
test('客户服务规则册：chip 词表、列集与「谁喂它」都有它，发布签提示句点名第十类', () => {
  ok(commercialPolicyKinds.includes('CUSTOMER_SERVICE_RULE'));
  equal(policyKindLabels.CUSTOMER_SERVICE_RULE, '客户服务规则');
  deepEqual(
    kindColumns.CUSTOMER_SERVICE_RULE.map((column) => column.header),
    [
      '规则',
      '适用范围',
      '状态',
      '正文',
      '适用对象',
      '责任方',
      '规则范围',
      '索赔期限',
      '最低材料',
      '赔付规则',
      '有效期',
      '发布时间',
    ],
  );
  ok(registrationSnapshotHints.publication.includes('CUSTOMER_SERVICE_RULE'));
  ok(registrationSnapshotHints.publication.includes('客户服务规则册'));
});

// 输入照后端 query_commercial_catalogue_test.go 里
// TestPoliciesEndpointTranscribesCustomerServiceRuleContentOnlyWhenRegistered 钉住的几种形状各取一行：只有壳、按合同
// 适用且两张子表都有内容、按产品适用且期限表为空（夹具取形不照抄取值，那边加减行本文件不跟）。适用对象恰一键在场；
// 无行的子表是空数组不是缺键。
const customerServiceRules: CommercialPolicyListResponseBody = {
  outcome: 'COMMERCIAL_POLICIES_LISTED',
  page: firstPage,
  kind: 'CUSTOMER_SERVICE_RULE',
  policies: [
    {
      objectId: 'csr-bare',
      version: 'v1',
      scope: 'scope-1',
      status: 'EFFECTIVE',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      publishedAt: '2026-01-01T00:00:00Z',
      contentRegistered: false,
    },
    {
      objectId: 'csr-full',
      version: 'v2',
      scope: 'scope-1',
      status: 'EFFECTIVE',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      effectiveEndsAt: '2026-01-01T01:00:00Z',
      publishedAt: '2026-01-01T00:00:00Z',
      contentRegistered: true,
      content: {
        customerContract: 'contract-1',
        responsibleParty: 'operator-1',
        scope: 'scope-1',
        registeredAt: '2026-01-01T00:01:00Z',
        claimDeadlines: [
          { kind: 'FIRST_CLAIM', startEvent: 'event-delivered', durationDays: 30, calendar: 'calendar-cn' },
          { kind: 'MATERIAL_SUPPLEMENT', startEvent: 'event-claim-filed', durationDays: 7, calendar: 'calendar-cn' },
        ],
        minimumMaterials: [{ claimKind: 'claim-loss', materials: ['material-invoice', 'material-photo'] }],
        claimCompensations: [],
      },
    },
    {
      objectId: 'csr-product',
      version: 'v1',
      scope: 'scope-1',
      status: 'EFFECTIVE',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      publishedAt: '2026-01-01T00:00:00Z',
      contentRegistered: true,
      content: {
        serviceProduct: 'product-1',
        responsibleParty: 'operator-1',
        scope: 'scope-1',
        registeredAt: '2026-01-01T00:00:00Z',
        claimDeadlines: [],
        minimumMaterials: [{ claimKind: 'claim-damage', materials: ['material-photo'] }],
        claimCompensations: [{ claimKind: 'LOSS', basis: 'PROVEN_VALUE', ratioBasisPoints: 5000, freightRefundBasisPoints: 0 }],
      },
    },
  ],
};

test('只有壳的客户服务规则版本照列为「未登记」，不从目录上消失', () => {
  const [bare] = rowsOf(customerServiceRules);

  equal(bare.key, 'service-rule:csr-bare@v1');
  equal(bare.values.identity, 'csr-bare@v1');
  equal(bare.values.status, '已生效');
  equal(bare.values.contentRegistered, '未登记');
  equal(bare.values.appliesTo, '—');
  equal(bare.values.responsibleParty, '—');
  equal(bare.values.ruleScope, '—');
  equal(bare.values.claimDeadlines, '未登记正文');
  equal(bare.values.minimumMaterials, '未登记正文');
  equal(bare.values.effective, '2026-01-01 起，长期有效');
});

test('登了正文的客户服务规则按后端顺序逐项列出期限与材料，适用对象显哪个就是哪个', () => {
  const [, full, product] = rowsOf(customerServiceRules);

  equal(full.values.contentRegistered, '已登记(2026-01-01 00:01:00 UTC)');
  equal(full.values.appliesTo, '客户合同:contract-1');
  equal(full.values.responsibleParty, 'operator-1');
  equal(full.values.ruleScope, 'scope-1');
  // 早先手写的起算事件与日历照原样显，并点明系统算不出截止日：要给这条规则发新版的人得看得见。
  equal(
    full.values.claimDeadlines,
    '客户首次索赔期限：event-delivered 后 30 天，日历 calendar-cn（系统算不出截止日） | 资料补充期限：event-claim-filed 后 7 天，日历 calendar-cn（系统算不出截止日）',
  );
  equal(full.values.minimumMaterials, 'claim-loss：material-invoice、material-photo');
  equal(full.values.effective, '2026-01-01 至 2026-01-01 01:00:00 前');

  equal(product.values.appliesTo, '服务产品:product-1');
  // 空数组是正文说出的真话，不是坏数据，也不是「未登记正文」；挂产品的那一版无行，索赔那一维答未登记（ADR-0176 决定二）。
  equal(product.values.claimDeadlines, '未登记');
  equal(product.values.minimumMaterials, 'claim-damage：material-photo');
  equal(product.values.claimCompensations, '丢失：按凭据证明的货值赔 50%；不退运费');
});

// ADR-0176 决定二：挂客户合同的那一版无行即继承同范围产品版那一行——与挂产品的那一版同一个空数组，读法相反。
test('挂合同的客户服务规则版本子表为空读作继承产品版，不读作未登记', () => {
  const [, full] = customerServiceRules.policies;
  const [contractTier] = rowsOf({
    ...customerServiceRules,
    policies: [{ ...full, objectId: 'csr-contract-tier', content: { ...full.content!, minimumMaterials: [] } }],
  } as CommercialPolicyListResponseBody);

  equal(contractTier.values.appliesTo, '客户合同:contract-1');
  equal(contractTier.values.minimumMaterials, '沿用产品上的规定');
  equal(contractTier.values.claimCompensations, '沿用产品上的规定');
});

test('客户服务规则布尔说已登记而正文节缺了是响应不合契约，如实点名而不是显示成空', () => {
  const [odd] = rowsOf({
    ...customerServiceRules,
    policies: [{ ...customerServiceRules.policies[0], objectId: 'csr-odd', contentRegistered: true }],
  } as CommercialPolicyListResponseBody);

  equal(odd.values.contentRegistered, '数据异常：缺正文');
  equal(odd.values.appliesTo, '数据异常：缺正文');
  equal(odd.values.claimDeadlines, '数据异常：缺正文');
  equal(odd.values.minimumMaterials, '数据异常：缺正文');
});

test('客户服务规则正文两键皆无或皆有的适用对象是响应不合契约，如实点名', () => {
  const full = customerServiceRules.policies[1];
  if (!('content' in full) || !full.content || !('customerContract' in full.content)) throw new Error('夹具变形');
  const [neither, both] = rowsOf({
    ...customerServiceRules,
    policies: [
      { ...full, objectId: 'csr-neither', content: { ...full.content, customerContract: undefined } },
      { ...full, objectId: 'csr-both', content: { ...full.content, serviceProduct: 'product-1' } },
    ],
  } as CommercialPolicyListResponseBody);

  equal(neither.values.appliesTo, '数据异常：缺适用对象');
  equal(both.values.appliesTo, '数据异常：适用对象同时填了两项');
});

test('零金额额度上列为金额 0，不是「未声明」也不是缺席', () => {
  const [zero] = rowsOf(creditPolicies);

  equal(zero.key, 'credit:credit-zero@v1');
  equal(zero.values.identity, 'credit-zero@v1');
  equal(zero.values.legalEntity, 'legal-1');
  equal(zero.values.authorityLevel, 'level-commercial');
  equal(zero.values.chargeType, 'charge-freight');
  equal(zero.values.limit, '金额 0（最小货币单位）');
  equal(zero.values.effective, '2026-01-01 起，长期有效');
});

// ADR-0129：比例与它相对的基数同显一格；存量比例行没有基数如实示「基数未声明」，词表没收录的码原样示出。
test('比例额度按基点换算成百分比、带上基数，并带上结束时点', () => {
  const [, ratio] = rowsOf(creditPolicies);

  equal(ratio.values.limit, '比例 15% · 基数 入账余额');
  equal(ratio.values.effective, '2026-01-01 至 2026-01-01 01:00:00 前');
  equal(ratio.values.registeredAt, '2026-01-01 00:00:00 UTC');

  const [, legacy] = rowsOf({
    ...creditPolicies,
    policies: [creditPolicies.policies[0], { ...creditPolicies.policies[1], ratioBase: undefined }],
  });
  equal(legacy.values.limit, '比例 15% · 基数未声明');

  const [, unknown] = rowsOf({
    ...creditPolicies,
    policies: [creditPolicies.policies[0], { ...creditPolicies.policies[1], ratioBase: 'NEW_BASE' }],
  });
  equal(unknown.values.limit, '比例 15% · 基数 NEW_BASE');
});

test('额度两键都缺是响应不合契约，如实点名而不是显示成零或空', () => {
  const [row] = rowsOf({
    ...creditPolicies,
    policies: [{ ...creditPolicies.policies[0], limitMinor: undefined }],
  });

  equal(row.values.limit, '数据异常：缺额度');
});

// 输入照后端 query_commercial_catalogue_test.go 里价格政策册各行的形状（票 admin-write-faces/14「结果在同册立刻可见（含口径列）」），
// 每种形状取一行：带汇率的销售口径、不涉外币且税务不适用的采购口径、只有正文没有口径的行。可缺的键缺席即「没有」，不是空串。
const pricePolicies: CommercialPolicyListResponseBody = {
  outcome: 'COMMERCIAL_POLICIES_LISTED',
  page: firstPage,
  kind: 'PRICE_POLICY',
  policies: [
    {
      objectId: 'price-fx',
      version: 'v1',
      direction: 'SELL',
      planRef: 'PLAN-CN-SG-SELL@v1',
      planDirection: 'BUY',
      bindingConversion: 'FROZEN_BUY_EVALUATION',
      policyScope: 'pricing-scope-1',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      registeredAt: '2026-01-01T00:00:00Z',
      caliberDeclared: true,
      caliber: {
        taxDisposition: 'TAX_EXCLUSIVE',
        taxClassification: 'vat-standard',
        historicalVolumetricFactor: '5000',
        fx: { quoteType: 'boc-cash-selling', asOfSemantics: 'AT_ORDER_DATE', asOfPolicyVersion: 'asof-policy/v3' },
        registeredAt: '2026-01-01T00:00:00Z',
      },
    },
    {
      objectId: 'price-plain',
      version: 'v1',
      direction: 'BUY',
      planRef: 'PLAN-CN-SG-COST@v1',
      planDirection: 'BUY',
      bindingConversion: 'NONE',
      policyScope: 'pricing-scope-1',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      registeredAt: '2026-01-01T00:00:00Z',
      caliberDeclared: true,
      caliber: { taxDisposition: 'TAX_NOT_APPLICABLE', registeredAt: '2026-01-01T00:00:00Z' },
    },
    {
      objectId: 'price-bare',
      version: 'v1',
      direction: 'SELL',
      planRef: 'PLAN-CN-SG-SELL@v1',
      planDirection: 'SELL',
      bindingConversion: 'NONE',
      policyScope: 'pricing-scope-1',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      registeredAt: '2026-01-01T00:00:00Z',
      caliberDeclared: false,
    },
  ],
};

// 体积系数是价卡内容（ADR-0260 决定二），口径列只有税务与汇率两段；0041 之前销售行登下的系数以 historicalVolumetricFactor
// 透出，页面如实列出并标「不参与计价」，不抹掉也不显成现行口径的一段。
test('商业价格政策册多一列口径：两段各显自己的真话，历史体积系数标不参与计价，没口径的行列为「未登记」而不是空', () => {
  deepEqual(
    kindColumns.PRICE_POLICY.map((column) => column.header),
    ['政策', '状态', '方向', '价格表', '价格表方向', '绑定转换', '适用范围', '计价口径', '有效期', '登记时间'],
  );
  const [withFx, plain, bare] = rowsOf(pricePolicies);
  equal(withFx.key, 'price:price-fx@v1');
  equal(withFx.values.direction, '售价');
  equal(withFx.values.planDirection, '成本');
  equal(
    withFx.values.caliber,
    '未税@vat-standard；汇率：用牌价 boc-cash-selling，按「AT_ORDER_DATE」的时点取（规则版本 asof-policy/v3）；历史体积系数 5000（不参与计价）',
  );
  equal(plain.values.caliber, '税务不适用；汇率：未声明');
  equal(bare.values.caliber, '未登记');
  equal(pricePolicyCaliberCell({ ...pricePolicies.policies[0], caliber: undefined }), '数据异常：缺计价口径');
});

test('授权规则的行写出给哪份价格政策的价卡授权，授予里的公司、等级与范围用名称', () => {
  const names = {
    ...emptyNameDirectory,
    legalEntities: new Map([['SYN-LE-01', '合成公司甲']]),
    scopes: new Map([['SYN-SCOPE', '跨境小包']]),
  };
  const shell = {
    version: 'v1',
    scope: 'SYN-SCOPE',
    status: 'EFFECTIVE',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    publishedAt: '2026-01-01T00:00:00Z',
    cancellationAuthorityDeclared: false,
    cancellationAuthorities: [],
  };
  const [pricing, granting] = rowsOf(
    {
      outcome: 'COMMERCIAL_POLICIES_LISTED',
      page: firstPage,
      kind: 'AUTHORIZATION_RULE',
      policies: [
        { ...shell, objectId: 'authz-pricing', pricePolicy: 'SYN-PRICE-01' },
        {
          ...shell,
          objectId: 'authz-granting',
          authorityGrant: {
            action: 'ACTIVE_REJECTION',
            legalEntity: 'SYN-LE-01',
            level: 'OPERATION_DECISION_HOLDER',
            scope: 'SYN-SCOPE',
            effectiveStartsAt: '2026-01-01T00:00:00Z',
          },
        },
      ],
    },
    names,
  );
  equal(pricing.values.pricePolicy, 'SYN-PRICE-01');
  deepEqual(pricing.refs, { pricePolicy: { kind: 'price-policy', id: 'SYN-PRICE-01' } });
  equal(pricing.values.scope, '跨境小包（SYN-SCOPE）');
  equal(granting.values.pricePolicy, '不授权');
  equal(granting.refs, undefined);
  ok(granting.values.grant.startsWith('主动拒绝 · 合成公司甲 / 运营决定 · 跨境小包（SYN-SCOPE）'), granting.values.grant);
});

test('客户服务规则的责任方按认得它的那本册链过去，都不认得就只显标识', () => {
  const full = (names: typeof emptyNameDirectory) => rowsOf(customerServiceRules, names).find((row) => row.key.includes('csr-full'));
  equal(full(emptyNameDirectory)?.refs?.responsibleParty, undefined);
  deepEqual(full({ ...emptyNameDirectory, parties: new Map([['operator-1', '合成单位乙']]) })?.refs?.responsibleParty, {
    kind: 'party',
    id: 'operator-1',
  });
  deepEqual(full({ ...emptyNameDirectory, legalEntities: new Map([['operator-1', '合成公司甲']]) })?.refs?.responsibleParty, {
    kind: 'legal-entity',
    id: 'operator-1',
  });
});

// 抽出行转写时顺带钉住取消授权的三态：这三句是页面替目录说的话，抽出来之后不能变。
test('取消授权按请求方三态作答：未声明 / 允许 / 不许取消', () => {
  const declared = {
    objectId: 'authz-1',
    version: 'v1',
    scope: 'SYN-SCOPE',
    status: 'EFFECTIVE',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    publishedAt: '2026-01-01T00:00:00Z',
    cancellationAuthorityDeclared: true,
    cancellationAuthorities: [{ party: 'CUSTOMER', ruleReference: 'rule-c1' }],
  };

  equal(cancellationCell(declared, 'CUSTOMER'), '允许:rule-c1');
  equal(cancellationCell(declared, 'OPERATIONS'), '不许取消');
  equal(
    cancellationCell({ ...declared, cancellationAuthorityDeclared: false, cancellationAuthorities: [] }, 'CUSTOMER'),
    '未声明',
  );
});

// 票 party-commercial-uiux/07：引用格交原值给页面画链接；适用对象恰一项才有引用，异常与未登记的行不挑一项去链。
test('客户服务规则的适用对象按挂在哪一类交引用原值，未登记的行没有引用', () => {
  const rows = rowsOf(customerServiceRules);
  const byId = (prefix: string) => rows.find((row) => row.key.includes(prefix));
  deepEqual(byId('csr-full')?.refs, { appliesTo: { kind: 'contract', id: 'contract-1' } });
  deepEqual(byId('csr-product')?.refs, { appliesTo: { kind: 'service-product', id: 'product-1' } });
  deepEqual(byId('csr-bare')?.refs, {});
});

test('信用政策的责任法人交引用原值', () => {
  for (const row of rowsOf(creditPolicies)) {
    equal(row.refs?.legalEntity?.kind, 'legal-entity');
    equal(row.refs?.legalEntity?.id, row.values.legalEntity);
  }
});

// Covers: ADR-0335 决定七——结算政策册的币种列经基础数据目录译成“人民币（CNY）”，查不到原样显示；译的只是显示，
// 行里的原始记录不动，搜索仍按码命中（括号里有码）。
test('结算政策的币种列译名，目录读不回或码在目录之外时原样显示', () => {
  const body: CommercialPolicyListResponseBody = {
    outcome: 'COMMERCIAL_POLICIES_LISTED',
    page: firstPage,
    kind: 'SETTLEMENT_POLICY',
    policies: [
      {
        objectId: 'settle-1',
        version: 'v1',
        method: 'PREPAID',
        legalEntity: 'legal-1',
        counterparty: 'party-1',
        contractLabel: 'label-1',
        chargeScope: 'scope-1',
        currency: 'CNY',
        effectiveStartsAt: '2026-01-01T00:00:00Z',
        registeredAt: '2026-01-01T00:00:00Z',
      },
      {
        objectId: 'settle-2',
        version: 'v1',
        method: 'PREPAID',
        legalEntity: 'legal-1',
        counterparty: 'party-1',
        contractLabel: 'label-2',
        chargeScope: 'scope-1',
        currency: 'ZZZ',
        effectiveStartsAt: '2026-01-01T00:00:00Z',
        registeredAt: '2026-01-01T00:00:00Z',
      },
    ],
  };
  equal(rowsOf(body)[0].values.currency, 'CNY');
  setCurrentRefdataNames({ countries: new Map(), currencies: new Map([['CNY', '人民币']]) });
  try {
    const rows = rowsOf(body);
    equal(rows[0].values.currency, '人民币（CNY）');
    equal(rows[1].values.currency, 'ZZZ');
    const source = rows[0].source;
    ok(source !== undefined && source.kind === 'SETTLEMENT_POLICY' && source.record.currency === 'CNY');
  } finally {
    setCurrentRefdataNames(emptyRefdataNames);
  }
});

test('读面带状态就有状态列、能按状态筛，让位的旧版写到哪天为止；不带时不摆那一列，也不拿它去问', () => {
  const row = { objectId: 'SYN-ST1', version: 'v1', method: 'TERMS', legalEntity: 'SYN-LE', counterparty: 'SYN-P', contractLabel: 'SYN-CC/v1', chargeScope: '运费', currency: 'CNY', effectiveStartsAt: '2026-01-01T00:00:00Z', registeredAt: '2026-01-01T00:00:00Z' };
  const body = (policies: SettlementPolicyRecord[]) => ({ outcome: 'COMMERCIAL_POLICIES_LISTED', page: firstPage, kind: 'SETTLEMENT_POLICY', policies }) satisfies CommercialPolicyListResponseBody;
  const bare = body([row]);
  const told = body([{ ...row, scope: 'SYN-SCOPE', status: 'EFFECTIVE', selectionEndsAt: '2026-06-01T00:00:00Z', successorVersion: 'v2' }]);
  deepEqual([bare, told, body([])].map((b) => policyKindHasVersionStatus('SETTLEMENT_POLICY', b)), [false, true, false]);
  equal(policyKindHasVersionStatus('CUSTOMER_SERVICE_RULE'), true);
  deepEqual([false, true].map((has) => policyColumns('SETTLEMENT_POLICY', has).some((column) => column.id === 'status')), [false, true]);
  equal('status' in rowsOf(bare)[0].values, false);
  const [cut] = rowsOf(told);
  deepEqual([cut.values.status, cut.version?.status], ['已生效', 'EFFECTIVE']);
  equal(cut.values.effective, '2026-01-01 至 2026-05-31（含），后继截止');
  deepEqual([false, true].map((has) => policyListConditions('SETTLEMENT_POLICY', '', 'in-use', has).filters?.status?.length ?? 0), [0, 1]);
});

test('接单规则包不绑合同的那一行：合同格写本产品默认，不画合同链接', () => {
  const packages: CommercialPolicyListResponseBody = {
    outcome: 'COMMERCIAL_POLICIES_LISTED',
    page: firstPage,
    kind: 'ACCEPTANCE_RULE_PACKAGE',
    policies: [
      {
        objectId: 'SYN-RULEPKG-DEFAULT',
        version: 'v1',
        serviceProduct: 'SYN-PROD-01',
        contract: '',
        legalEntity: 'SYN-LE-01',
        scope: 'SYN-SCOPE-01',
        effectiveStartsAt: '2026-01-01T00:00:00Z',
        declaredAt: '2026-01-01T00:00:00Z',
        rules: [],
        intakeQualificationDeclared: false,
        allowedIntakeSources: [],
        intakeQualificationRefs: [],
        finalRulesDeclared: false,
        finalRules: [],
      },
    ],
  };
  const [row] = rowsOf(packages);
  equal(row.values.contract, '本产品默认');
  equal(row.refs?.contract, undefined);
  ok(row.refs?.serviceProduct !== undefined);
});
